'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fixture } = require('./fixture');
const packageJSON = require('../package.json');

const vscode = require('./vscode');
const extension = require('../dist/lib/extension');

class Uri {
    static file(fsPath) { return Uri.from({ fsPath, scheme: 'file' }); }
    static from(parts) { return Object.assign(new Uri(), parts); }
}

function workspace(t, folders = [], legacy = false) {
    const ctx = { subscriptions: [], extension: { packageJSON } };
    const commands = new Map(), views = new Map(), schemes = new Map();
    const calls = [], progress = [], errors = [], warnings = [], info = [];
    const disposable = { dispose() {} };
    const register = map => (id, value) => {
        assert.ok(!map.has(id), 'duplicate registration ' + id);
        map.set(id, value);
        return { dispose: () => map.delete(id) };
    };
    const executeCommand = async (id, ...args) => {
        calls.push([id, ...args]);
        return commands.get(id)?.(...args);
    };
    const watcher = { ...disposable, onDidCreate() {}, onDidChange() {}, onDidDelete() {} };
    const provider = () => views.get('cmykerJetVCS.log');
    Object.assign(vscode, {
        Uri, EventEmitter: class {}, ProgressLocation: { Window: 10 },
        extensions: { getExtension: id => legacy && id === 'cmyker.jetgit' },
        commands: { registerCommand: register(commands), executeCommand },
        window: {
            registerWebviewViewProvider: register(views),
            onDidChangeWindowState: () => disposable,
            onDidChangeActiveTextEditor: () => disposable,
            showErrorMessage: message => { errors.push(message); },
            showWarningMessage: message => { warnings.push(message); },
            showInformationMessage: message => { info.push(message); },
            withProgress: (options, task) => {
                progress.push({ ...options, busy: provider().busy });
                return task();
            }
        },
        workspace: {
            workspaceFolders: folders.map(dir => ({ uri: Uri.file(dir) })),
            registerFileSystemProvider: register(schemes),
            onDidChangeWorkspaceFolders: () => disposable,
            onDidSaveTextDocument: () => disposable,
            createFileSystemWatcher: () => watcher,
            getConfiguration: () => ({ inspect() {}, get: (_key, value) => value })
        }
    });
    extension.activate(ctx);
    t.after(() => {
        for (const sub of ctx.subscriptions) sub.dispose();
        assert.equal(commands.size + views.size + schemes.size, 0);
    });
    const run = (name, ...args) => executeCommand('cmykerJetVCS.' + name, ...args);
    return { views, commands, schemes, calls, run, errors, warnings, info, progress, provider: provider() };
}

function repo(t) {
    const f = fixture();
    t.after(f.cleanup);
    return f;
}

test('activation registers the declared views, commands, and backward-compatible aliases', async t => {
    const host = workspace(t);
    const views = Object.values(packageJSON.contributes.views).flat().map(v => v.id);
    assert.deepEqual([...host.views.keys()].sort(), views.sort());
    assert.equal(new Set(host.views.values()).size, 1);
    assert.equal(host.schemes.get('cmyker-jetvcs'), host.schemes.get('cmyker-jetgit'));
    for (const { command } of packageJSON.contributes.commands) {
        assert.ok(host.commands.has(command));
        assert.ok(host.commands.has(command.replace('cmykerJetVCS.', 'cmykerJetGit.')));
    }
    await host.commands.get('cmykerJetGit.focus')();
    assert.deepEqual(host.calls.at(-1), ['cmykerJetVCS.log.focus']);
    await host.run('openCommit');
    assert.deepEqual(host.calls.at(-1), ['cmykerJetVCS.commit.focus']);
    const uri = Uri.file('example.txt');
    await host.run('revealInFinder', uri);
    assert.deepEqual(host.calls.at(-1), ['revealFileInOS', uri]);
});

test('activation leaves legacy commands and file systems to a co-installed predecessor', t => {
    const host = workspace(t, [], true);
    assert.deepEqual([...host.schemes.keys()], ['cmyker-jetvcs']);
    assert.ok([...host.commands.keys()].every(id => id.startsWith('cmykerJetVCS.')));
});

test('palette fetch, pull, push and merge operate only in the selected workspace repository', async t => {
    const first = repo(t), selected = repo(t);
    const host = workspace(t, [first.root, selected.root]);
    const before = first.editorState();
    await host.provider.discoverRepos();
    await host.provider.onMessage({ type: 'selectRepo', index: 1 }, { viewType: 'cmykerJetVCS.log' });

    await host.run('fetch');
    assert.equal(selected.local('rev-parse', 'team/release'), selected.tip);
    selected.local('branch', '--set-upstream-to=team/release');
    await host.run('pull');
    assert.equal(selected.local('rev-parse', 'HEAD'), selected.tip);
    selected.local('branch', '--unset-upstream');
    await host.run('push');
    assert.equal(selected.upstream('rev-parse', 'refs/heads/feature'), selected.tip);

    selected.local('branch', '-m', 'selected-feature');
    let current;
    const view = { viewType: 'cmykerJetVCS.log', visible: true, webview: { postMessage(message) {
        if (message.kind === 'merge') {
            current = message.data.current;
            assert.ok(message.data.names.includes('main'));
            host.provider.onMessage({ type: 'modalResult', id: message.id }, view);
        }
    } } };
    host.provider.views.add(view);
    await host.run('merge');
    assert.equal(current, 'selected-feature');
    assert.deepEqual(first.editorState(), before);
    assert.deepEqual(host.errors, []);
    assert.equal(host.progress.length, 4);
    assert.ok(host.progress.every(op => op.busy));
    assert.equal(host.provider.busy, false);
});

test('palette commands discover a repository before a view opens, skipping non-Git folders', async t => {
    const f = repo(t);
    const host = workspace(t, [f.dir, f.root]);
    await host.run('fetch');
    assert.equal(f.local('rev-parse', 'team/release'), f.tip);
    assert.deepEqual(host.errors, []);
    assert.equal(host.progress[0].busy, true);
    // The local feature branch deliberately has no upstream.
    await host.run('pull');
    assert.equal(host.errors.length, 1);
    assert.equal(host.provider.busy, false);
});

test('losing a selected workspace root does not redirect an operation to another repository', async t => {
    const first = repo(t), selected = repo(t);
    const host = workspace(t, [first.root, selected.root]);
    await host.provider.discoverRepos();
    host.provider.repoIdx = 1;
    vscode.workspace.workspaceFolders.pop();
    const before = first.editorState();
    await host.run('fetch');
    assert.deepEqual(first.editorState(), before);
    assert.equal(host.progress.length, 0);
    assert.match([...host.errors, ...host.warnings].join(' '), /repository/i);
});

test('commands report missing repositories and provide a safe conflict fallback', async t => {
    const host = workspace(t);
    await host.run('pull');
    assert.match(host.errors[0], /no git repository/i);
    assert.equal(host.progress.length, 0);
    await host.run('share');
    assert.match(host.errors[1], /open a folder/i);
    await host.run('resolveConflicts');
    assert.match(host.warnings[0], /no git repository/i);
    await assert.rejects(host.run('openDiffEditor', 'deadbeef', 'tracked'), /No Git repository/);
    await assert.rejects(host.run('openDiffEditor', '--help', 'tracked'), /commit hash/);
});

test('revision commands open real diffs, reject unchanged files and respect SCM roots', async t => {
    const f = repo(t);
    const host = workspace(t, [f.root]);
    await host.run('openDiffEditor', f.original.slice(0, 10), 'tracked');
    const [name, before, after] = host.calls.at(-1);
    assert.equal(name, 'vscode.diff');
    assert.equal(JSON.parse(before.query).ref, 'EMPTY');
    assert.equal(JSON.parse(after.query).ref, f.original);
    assert.equal(after.path, '/tracked');
    await assert.rejects(host.run('openDiffEditor', f.original, 'untracked'), /did not change/);
    await host.run('openMergeEditor', { resourceUri: Uri.file(path.join(f.root, 'tracked')) });
    assert.match(host.info[0], /No unresolved conflicts in workspace/);
    await host.run('resolveConflicts', { rootUri: Uri.file(f.dir) });
    assert.match(host.warnings[0], /could not identify/);
});

test('sequence editor requires the prepared plan and copies its exact contents', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jetvcs-sequence-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const src = path.join(dir, 'new plan'), target = path.join(dir, 'todo');
    const run = (source, ...args) => spawnSync(process.execPath, [require.resolve('../dist/lib/seqeditor'), ...args],
        { env: { ...process.env, JETVCS_TODO: source } });
    fs.writeFileSync(src, 'pick deadbeef\n');
    fs.writeFileSync(target, 'original plan\n');
    assert.notEqual(run('', target).status, 0);
    assert.notEqual(run(src).status, 0);
    assert.equal(fs.readFileSync(target, 'utf8'), 'original plan\n');
    assert.equal(run(src, target).status, 0);
    assert.deepEqual(fs.readFileSync(target), fs.readFileSync(src));
});
