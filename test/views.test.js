'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('./fixture');
const vscode = require('./vscode');
const { JetVCSProvider } = require('../dist/lib/provider');

function host(t, folders = []) {
    const commands = [], errors = [], warnings = [], state = new Map();
    Object.assign(vscode, {
        Uri: { joinPath: path.join, from: parts => parts },
        ProgressLocation: { Window: 10 },
        workspace: { workspaceFolders: folders.map(fsPath => ({ uri: { fsPath } })) },
        commands: { executeCommand: (...args) => commands.push(args) },
        window: {
            withProgress: (_options, task) => task(),
            showErrorMessage: message => errors.push(message),
            showWarningMessage: message => warnings.push(message)
        }
    });
    const provider = new JetVCSProvider({ extensionUri: __dirname, workspaceState: {
        get: (key, fallback) => state.get(key) ?? fallback,
        update: (key, value) => state.set(key, value)
    } });
    t.after(() => assert.deepEqual(errors, []));
    function view(name, visible = true) {
        const messages = [];
        const panel = {
            viewType: 'cmykerJetVCS.' + name, visible, messages,
            onDidDispose: cb => { panel.dispose = cb; },
            onDidChangeVisibility: cb => { panel.visibilityChanged = cb; },
            webview: {
                cspSource: 'test', asWebviewUri: uri => uri,
                postMessage: m => messages.push(structuredClone(m)),
                onDidReceiveMessage: cb => {
                    panel.send = (type, fields) => cb({ type, root: provider.git?.root, ...fields });
                }
            },
            latest: type => messages.findLast(m => m.type === type),
            get state() { return this.latest('state')?.state; }
        };
        provider.resolveWebviewView(panel);
        return panel;
    }
    return { provider, view, commands, warnings };
}

function repo(t) {
    const f = fixture();
    t.after(f.cleanup);
    return f;
}

for (const kind of ['file', 'selection']) {
    test(kind + ' history keeps the editor repository across refreshes outside workspace roots', async t => {
        const f = repo(t);
        const nested = kind === 'file';
        const upstream = path.join(f.dir, 'upstream');
        const text = 'new text\n';
        fs.writeFileSync(path.join(upstream, 'tracked'), text);
        f.upstream('commit', '-am', 'Only in editor repository');
        const tip = f.upstream('rev-parse', 'HEAD');
        const editorRepo = nested ? path.join(f.root, 'nested') : upstream;
        if (nested) f.local('clone', '-q', upstream, editorRepo);
        const editorRoot = f.local('-C', editorRepo, 'rev-parse', '--show-toplevel');
        const editorPath = !nested && process.platform !== 'win32' ? path.join(f.dir, 'editor') : editorRoot;
        if (editorPath !== editorRoot) fs.symlinkSync(editorRoot, editorPath, 'dir');
        const { provider, view } = host(t, nested ? [f.root] : []);
        const log = view('log');
        vscode.window.activeTextEditor = {
            document: { uri: { scheme: 'file', fsPath: path.join(editorPath, 'tracked') }, getText: () => text },
            selection: { start: { line: 0 }, end: { line: 0, character: 3 } }
        };
        await provider.historyForEditor(kind);
        assert.equal(log.latest('error'), undefined);
        assert.equal(log.state?.focus, tip);
        await log.send('refresh');
        assert.equal(log.state.repos[log.state.repo].root, editorRoot);
        assert.deepEqual(log.state.commits.map(c => c.hash), [tip, f.original]);

        if (nested) {
            await log.send('selectRepo', { targetRoot: f.local('rev-parse', '--show-toplevel') });
            assert.deepEqual(log.state.commits.map(c => c.hash), [f.original]);
            assert.equal(log.state.repos.length, 1);
        } else {
            vscode.workspace.workspaceFolders = [{ uri: { fsPath: f.root } }];
            fs.renameSync(upstream, path.join(f.dir, 'moved'));
            await log.send('refresh');
            assert.equal(log.latest('error'), undefined);
            assert.deepEqual(log.state.commits.map(c => c.hash), [f.original]);
        }
    });
}

test('filtered logs preserve HEAD membership and pushed state across hidden ancestors', async t => {
    const f = repo(t);
    const { view } = host(t, [f.root]);
    const log = view('log');
    f.local('branch', '--set-upstream-to=team/release');
    f.local('commit', '-m', 'Invisible tip');
    const side = f.local('commit-tree', f.local('write-tree'), '-p', f.original, '-m', 'Initial side');
    f.local('branch', 'other', side);

    await log.send('setFilter', { filter: { search: 'Initial' } });
    const row = hash => log.state.commits.find(c => c.hash === hash);
    assert.equal(row(f.original).inHead, true);
    assert.equal(row(f.original).pushed, true);
    assert.equal(row(side).inHead, false);
    assert.equal(row(side).pushed, false);
    await log.send('setFilter', { filter: { search: '', branch: 'refs/heads/other' } });
    assert.equal(row(f.original).inHead, true);
    assert.equal(row(side).inHead, false);

    // Hide more commits than one rev-list batch between two matching side
    // commits. An incomplete result must not classify the older one as merged.
    const history = Array.from({ length: 1030 }, (_, i) => {
        const subject = i === 1029 ? 'Initial descendant' : 'Hidden';
        return 'commit refs/heads/long\ncommitter Test <test@example.invalid> ' + (2000000000 + i) +
            ' +0000\ndata ' + subject.length + '\n' + subject + '\n' + (i ? '' : 'from ' + side + '\n') + '\n';
    });
    await f.git.run(['fast-import', '--quiet'], { input: history.join('') });
    await log.send('setFilter', { filter: { search: 'Initial', branch: null } });
    assert.equal(log.state.commits.length, 3);
    assert.equal(row(side).inHead, false);
    assert.equal(row(f.original).inHead, true);
});

test('Commit refreshes coalesce, keep hidden badges current and clear on workspace removal', async t => {
    const f = repo(t);
    const { provider, view } = host(t, [f.root]);
    const commit = view('commit', false), log = view('log', false);
    await provider.refresh();
    assert.equal(commit.badge.value, 2);
    assert.equal(log.badge, undefined);
    assert.equal(commit.messages.length, 0);
    commit.visible = true;
    await Promise.all([commit.send('ready'), provider.refresh(), provider.refresh()]);
    assert.equal(commit.messages.filter(m => m.type === 'state').length, 2);
    assert.equal(commit.state.current.name, 'feature');
    assert.equal(commit.state.commits, undefined);
    assert.deepEqual(commit.state.status.map(e => [e.path, e.staged, e.changed]),
        [['tracked', true, true], ['untracked', false, true]]);
    assert.equal(log.messages.length, 0);

    vscode.workspace.workspaceFolders = [];
    await commit.send('refresh');
    assert.equal(commit.badge, undefined);
    assert.deepEqual(commit.state, { noRepo: true });
    commit.dispose();
    assert.equal(provider.commitView, undefined);
    assert.ok(!provider.views.has(commit));
});

test('bad filters, empty results and jumping to a hash recover in the same log', async t => {
    const f = repo(t);
    const log = host(t, [f.root]).view('log');
    await log.send('setFilter', { filter: { regex: true, search: '[' } });
    assert.match(log.state.filterError, /regular expression/i);
    assert.deepEqual(log.state.commits, []);
    await log.send('setFilter', { filter: { regex: false, search: 'unmatched' } });
    assert.equal(log.state.filterError, undefined);
    assert.deepEqual(log.state.commits, []);
    await log.send('setFilter', { filter: { search: f.original.slice(0, 9) } });
    assert.equal(log.state.focus, f.original);
    assert.equal(log.state.filtered, false);
    assert.equal(log.state.commits[0].hash, f.original);
    await log.send('setFilter', { filter: { search: '', hashes: [] } });
    assert.deepEqual(log.state.commits, []);
    await log.send('clearHistory');
    assert.equal(log.state.commits.length, 1);
});

test('branch comparison follows updated refs and reports a removed branch', async t => {
    const f = repo(t);
    const { provider, view } = host(t, [f.root]);
    const log = view('log');
    await provider.discoverRepos();
    f.local('commit', '-m', 'Feature work');
    const refs = ['refs/heads/feature', 'refs/heads/main'];
    await log.send('compareBranches', { refs });
    assert.deepEqual(log.state.filter.comparison.refs, [...refs].reverse());
    assert.deepEqual(log.state.commits.map(c => c.subject), ['Feature work']);
    f.local('commit', '--allow-empty', '-m', 'Follow-up');
    await log.send('refresh');
    assert.deepEqual(log.state.filter.comparison.counts, [0, 2]);
    assert.deepEqual(log.state.commits.map(c => c.subject), ['Follow-up', 'Feature work']);
    await log.send('compareBranches', { refs, keepDirection: true });
    assert.deepEqual(log.state.commits, []);
    f.local('branch', '-d', 'main');
    await log.send('refresh');
    assert.equal(log.state.missingBranch, true);
    assert.deepEqual(log.state.commits, []);
    await log.send('setFilter', { filter: { branch: 'HEAD' } });
    assert.equal(log.state.filter.comparison, undefined);
    assert.equal(log.state.commits.length, 3);
});

test('file comparisons pin revisions to their requesting view and ignore stale actions', async t => {
    const f = repo(t);
    const { provider, view, commands } = host(t, [f.root]);
    const log = view('log'), side = view('side');
    await provider.discoverRepos();
    const tip = f.local('commit-tree', f.local('write-tree'), '-p', f.original, '-m', 'Edit tracked');
    f.local('branch', 'review', tip);
    const before = f.editorState();
    const refs = ['refs/heads/main', 'refs/heads/review'];
    const open = { id: 1, index: 0 };
    await log.send('branchFilesDiff', { refs, mode: 'changes', id: 1 });
    assert.deepEqual(log.latest('branchFiles').files, [{ status: 'M', path: 'tracked' }]);
    assert.equal(side.messages.length, 0);
    f.local('branch', '-f', 'review', f.original);
    await side.send('openBranchDiffFile', open);
    await log.send('openBranchDiffFile', { ...open, index: -1 });
    await log.send('openBranchDiffFile', open);
    const [command, left, right, title, options] = commands[0];
    assert.equal(command, 'vscode.diff');
    assert.equal(JSON.parse(left.query).ref, f.original);
    assert.equal(JSON.parse(right.query).ref, tip);
    assert.match(title, /common ancestor/);
    assert.equal(options.preserveFocus, true);
    await log.send('closeBranchFiles', { id: 1 });
    await log.send('openBranchDiffFile', open);
    assert.equal(commands.length, 1);
    await log.send('branchFilesDiff', { refs: [refs[0], 'refs/heads/gone'], id: 2 });
    assert.equal(log.latest('branchFiles').id, 2);
    assert.match(log.latest('branchFiles').error, /no longer exists/);
    assert.deepEqual(f.editorState(), before);
});

test('favorites are scoped by repository and stale requests cannot affect a new selection', async t => {
    const f = repo(t);
    const { provider, view } = host(t, [f.root, path.join(f.dir, 'upstream')]);
    const log = view('log');
    await provider.discoverRepos();
    const [first, second] = provider.roots;
    const favorite = { ref: 'refs/heads/main', add: true };
    await log.send('favorite', favorite);
    assert.deepEqual(log.state.favorites, [favorite.ref]);
    await log.send('selectRepo', { targetRoot: second });
    assert.deepEqual(log.state.favorites, []);
    await log.send('favorite', { ...favorite, root: first });
    assert.deepEqual(log.state.favorites, []);
    await log.send('selectRepo', { targetRoot: first });
    assert.deepEqual(log.state.favorites, [favorite.ref]);
    await log.send('favorite', { ...favorite, add: false });
    assert.deepEqual(log.state.favorites, []);
});

test('progress restores the previous operation after a failure and clears when done', async t => {
    const { provider, view } = host(t);
    const log = view('log'), side = view('side', false);
    const label = panel => panel.latest('syncing').progress?.label;
    await provider.syncing('pull', async report => {
        report('Updating main…');
        assert.equal(label(log), 'Updating main…');
        assert.equal(side.messages.length, 0);
        side.visible = true;
        side.visibilityChanged();
        await provider.refreshing;
        assert.equal(label(side), 'Updating main…');
        await assert.rejects(provider.syncing('push', async () => {
            assert.equal(label(log), 'Pushing…');
            throw new Error('Rejected');
        }), /Rejected/);
        assert.equal(label(side), 'Updating main…');
    });
    assert.equal(log.latest('syncing').progress, null);
    assert.equal(side.latest('syncing').progress, null);
});

test('stash delegates only to the matching repository in the built-in Git extension', async t => {
    const f = repo(t);
    const { provider, view, commands, warnings } = host(t, [f.root]);
    const commit = view('commit');
    await provider.discoverRepos();
    const repositories = [{ rootUri: { fsPath: f.dir } }];
    vscode.extensions = { getExtension: id => id === 'vscode.git' && {
        activate: async () => ({ enabled: true, getAPI: () => ({ repositories }) })
    } };
    await commit.send('stash', { action: 'all' });
    assert.match(warnings[0], /selected repository/);
    const rootUri = { fsPath: f.root };
    repositories.push({ rootUri, async status() {} });
    await commit.send('stash', { action: 'all' });
    await commit.send('stash', { action: 'unknown' });
    assert.deepEqual(commands, [['git.stashIncludeUntracked', rootUri]]);
});

test('a cold dialog waits for a visible view and cannot outlive that view', async t => {
    const { provider, view, commands } = host(t);
    const hidden = view('side', false);
    const log = view('log');
    const pending = provider.askModal('text', { title: 'Review message' });
    assert.equal(log.latest('modal'), undefined);
    await log.send('ready');
    const modal = log.latest('modal');
    assert.equal(modal.kind, 'text');
    assert.equal(hidden.latest('modal'), undefined);
    await hidden.send('modalResult', { id: modal.id, value: 'wrong view' });
    assert.equal(provider.pending.size, 1);
    log.dispose();
    assert.equal(await pending, undefined);
    assert.equal(provider.pending.size, 0);
    await assert.rejects(provider.askModal('text', {}), /view/);
    assert.deepEqual(commands.at(-1), ['cmykerJetVCS.log.focus']);
});
