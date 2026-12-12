'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('./vscode');
const { JetVCSProvider } = require('../dist/lib/provider');
const { fixture } = require('./fixture');
const { reviewPatch } = require('../dist/lib/commitReview');

function workspace(t) {
    const f = fixture();
    t.after(f.cleanup);
    const provider = new JetVCSProvider({});
    provider.roots = [f.root];
    const messages = [], errors = [], prompts = [];
    const file = name => path.join(f.root, name);
    const dirty = name => vscode.workspace.textDocuments.push({ isDirty: true, uri: { scheme: 'file', fsPath: file(name) } });
    vscode.ProgressLocation = { Window: 10 };
    vscode.workspace = { textDocuments: [] };
    vscode.window = {
        withProgress: (_options, task) => task(),
        showErrorMessage: msg => errors.push(msg),
        showWarningMessage: (msg, _options, ok) => { prompts.push(msg); return ok; }
    };
    const send = (m, view = 'side') => provider.onMessage({ root: f.root, ...m },
        { viewType: 'cmykerJetVCS.' + view, webview: { postMessage: reply => messages.push(reply) } });
    const discard = entries => send({ type: 'discard', worktree: true, entries });
    return { ...f, provider, file, dirty, send, discard, messages, errors, prompts };
}

test('Commit rejects a stale preview and unlocks after each attempt', async t => {
    const { git, file, send, messages, errors, local } = workspace(t);
    const rollback = async () => ({ type: 'reviewAction', action: 'rollback', file: 'tracked',
        staged: false, token: (await reviewPatch(git, 'tracked', false)).rollbackToken });
    const request = await rollback();
    fs.appendFileSync(file('tracked'), 'new edits\n');
    await send(request, 'commit');
    assert.match(fs.readFileSync(file('tracked'), 'utf8'), /new edits/);
    assert.match(errors[0], /changed/);
    await send(await rollback(), 'commit');
    assert.equal(fs.readFileSync(file('tracked'), 'utf8'), 'staged\n');
    assert.equal(local('show', ':tracked'), 'staged');
    assert.deepEqual(messages.map(m => m.type), ['reviewDone', 'reviewDone']);
});

test('bulk sidebar discard removes selected untracked files and restores the staged version', async t => {
    const { git, file, discard, local, errors, prompts } = workspace(t);
    const index = local('ls-files', '--stage');
    fs.writeFileSync(file('[a]'), 'only this');
    fs.writeFileSync(file('a'), 'keep');
    const entries = (await git.status()).filter(e => e.path !== 'a');
    await discard(entries);
    assert.deepEqual(errors, []);
    assert.match(prompts[0], /untracked/i);
    assert.equal(local('ls-files', '--stage'), index);
    assert.equal(fs.readFileSync(file('tracked'), 'utf8'), 'staged\n');
    assert.equal(fs.existsSync(file('untracked')), false);
    assert.equal(fs.existsSync(file('[a]')), false);
    assert.equal(fs.readFileSync(file('a'), 'utf8'), 'keep');
});

test('sidebar discard rejects stale index metadata, forged kinds and directories before confirmation', async t => {
    const { git, file, discard, local, prompts, errors } = workspace(t);
    const entries = await git.status();
    const tracked = entries.find(e => e.path === 'tracked');
    await discard([{ ...tracked, untracked: true }]);
    local('add', 'tracked');
    fs.appendFileSync(file('tracked'), 'changed again\n');
    await discard(entries);
    assert.match(fs.readFileSync(file('tracked'), 'utf8'), /changed again/);
    fs.unlinkSync(file('tracked'));
    fs.mkdirSync(file('tracked'));
    fs.writeFileSync(file('tracked/hidden'), 'keep');
    await discard((await git.status()).filter(e => e.path === 'tracked'));
    assert.equal(fs.readFileSync(file('tracked/hidden'), 'utf8'), 'keep');
    assert.equal(fs.existsSync(file('untracked')), true);
    assert.equal(errors.length, 3);
    assert.deepEqual(prompts, []);
});

for (const change of ['worktree', 'dirty editor', 'index', 'directory', 'repository']) {
    test('discard rechecks the whole group after confirmation changes the ' + change, async t => {
        const { git, file, discard, dirty, local, provider } = workspace(t);
        const entries = await git.status();
        let confirmed = false;
        vscode.window.showWarningMessage = (_msg, _options, ok) => {
            confirmed = true;
            if (change === 'worktree') fs.appendFileSync(file('untracked'), 'extra');
            if (change === 'dirty editor') dirty('untracked');
            if (change === 'index') local('reset', '-q', 'HEAD', '--', 'tracked');
            if (change === 'repository') provider.roots = [];
            if (change === 'directory') {
                fs.unlinkSync(file('untracked'));
                fs.mkdirSync(file('untracked'));
                fs.writeFileSync(file('untracked/keep'), 'safe');
            }
            return ok;
        };
        await discard(entries);
        assert.equal(confirmed, true);
        assert.equal(fs.readFileSync(file('tracked'), 'utf8'), 'staged\nunstaged\n');
        assert.equal(fs.existsSync(file('untracked')), true);
        if (change === 'directory') assert.equal(fs.readFileSync(file('untracked/keep'), 'utf8'), 'safe');
        assert.equal(provider.busy, false);
    });
}

test('discard skips confirmation for dirty documents and honors cancellation', async t => {
    const { git, discard, dirty, prompts, errors, editorState } = workspace(t);
    const before = editorState();
    dirty('tracked');
    await discard(await git.status());
    assert.match(errors[0], /unsaved/);
    assert.equal(prompts.length, 0);
    vscode.workspace.textDocuments = [];
    vscode.window.showWarningMessage = () => undefined;
    await discard(await git.status());
    assert.deepEqual(editorState(), before);
});

test('sidebar stages and unstages full entries and refuses stale entries', async t => {
    const { git, send, local, errors } = workspace(t);
    const entries = await git.status();
    await send({ type: 'stage', entries });
    assert.equal(local('show', ':tracked'), 'staged\nunstaged');
    assert.equal(local('ls-files', 'untracked'), 'untracked');
    await send({ type: 'unstage', entries });
    assert.match(errors[0], /moved/);
    assert.equal(local('show', ':tracked'), 'staged\nunstaged');
    await send({ type: 'unstage', entries: await git.status() });
    assert.equal(local('diff', '--cached'), '');
});

test('both views reject missing and stale roots and overlapping operations', async t => {
    const { git, send, provider, editorState } = workspace(t);
    provider.roots.push('/other');
    const entries = await git.status();
    const before = editorState();
    const stage = { type: 'stage', paths: ['tracked'], entries };
    const review = { type: 'reviewAction', action: 'inclusion', entries, include: true };
    for (const root of [undefined, '/different']) {
        await send({ ...stage, root });
        await send({ ...review, root }, 'commit');
    }
    await provider.guard(git, 'outer operation', async () => {
        await send(stage);
        await send(review, 'commit');
        await send({ type: 'selectRepo', targetRoot: '/other' });
        assert.equal(provider.busy, true);
        assert.equal(provider.repoIdx, 0);
    });
    assert.deepEqual(editorState(), before);
});

test('workspace folder reordering preserves the selected repository by path', async t => {
    const { provider, root } = workspace(t);
    const other = fixture();
    t.after(other.cleanup);
    const folders = [root, other.root].map(fsPath => ({ uri: { fsPath } }));
    vscode.workspace.workspaceFolders = folders;
    await provider.discoverRepos();
    provider.repoIdx = 1;
    const target = provider.git.root;
    folders.reverse();
    await provider.discoverRepos();
    assert.equal(provider.git.root, target);
    folders.shift();
    await provider.discoverRepos();
    assert.equal(provider.repoIdx, 0);
    assert.notEqual(provider.git.root, target);
});

function conflicted(t) {
    const f = workspace(t);
    f.local('commit', '-am', 'ours');
    f.local('switch', 'main');
    fs.writeFileSync(f.file('tracked'), 'theirs\n');
    f.local('commit', '-am', 'theirs');
    f.local('switch', 'feature');
    assert.throws(() => f.local('merge', '--no-edit', 'main'));
    return f;
}

test('conflicts require explicit resolution, a saved document and a current conflict', async t => {
    const { git, send, dirty, local, file, errors } = conflicted(t);
    const entry = (await git.status()).find(e => e.conflicted);
    assert.ok(entry);
    await send({ type: 'stage', paths: [entry.path], entries: [entry] });
    dirty('tracked');
    await send({ type: 'resolve', action: 'theirs', paths: ['tracked'] });
    await send({ type: 'markResolved', entry });
    assert.equal((await git.conflicts()).length, 1);
    assert.match(fs.readFileSync(file('tracked'), 'utf8'), /<<<<<<< /);
    assert.match(errors.at(-1), /unsaved/);
    vscode.workspace.textDocuments = [];
    fs.writeFileSync(file('tracked'), 'resolved\n');
    await send({ type: 'markResolved', entry });
    assert.equal((await git.conflicts()).length, 0);
    fs.writeFileSync(file('tracked'), 'later edits\n');
    await send({ type: 'markResolved', entry });
    assert.equal(local('show', ':tracked'), 'resolved');
});

test('accepting a saved side ignores invalid or incomplete conflict selections', async t => {
    const { git, send, local } = conflicted(t);
    await send({ type: 'resolve', action: 'theirs', paths: ['tracked', 'missing'] });
    assert.equal((await git.conflicts()).length, 1);
    await send({ type: 'resolve', action: 'theirs', paths: ['tracked'] });
    assert.equal(local('show', ':tracked'), 'theirs');
});

test('multi-revert undoes dependent commits in the newest-first order from the log', async t => {
    const { file, local, send, errors } = workspace(t);
    local('commit', '-am', 'first');
    const older = local('rev-parse', 'HEAD');
    fs.writeFileSync(file('tracked'), 'second\n');
    local('commit', '-am', 'second');
    const newer = local('rev-parse', 'HEAD');
    await send({ type: 'commitAction', action: 'revert', hashes: [newer, older] }, 'log');
    assert.deepEqual(errors, []);
    assert.equal(local('show', 'HEAD:tracked'), 'original');
    assert.equal(local('rev-list', '--count', 'HEAD'), '5');
});

test('rollback stops when an editor becomes dirty during confirmation', async t => {
    const { git, send, dirty, errors, editorState } = workspace(t);
    const before = editorState();
    const { rollbackToken } = await reviewPatch(git, 'tracked', false);
    vscode.window.showWarningMessage = (_msg, _options, ok) => {
        dirty('tracked');
        return ok;
    };
    await send({ type: 'reviewAction', action: 'rollback', file: 'tracked',
        staged: false, token: rollbackToken }, 'commit');
    assert.match(errors[0], /unsaved/);
    assert.deepEqual(editorState(), before);
});

test('the repository selector uses the requested path even when workspace folders move', async t => {
    const { provider, send, root } = workspace(t);
    const other = fixture();
    t.after(other.cleanup);
    provider.roots = [other.root, root];
    provider.repoIdx = 1;
    await send({ type: 'selectRepo', targetRoot: '/removed' });
    assert.equal(provider.git.root, root);
    await send({ type: 'selectRepo', targetRoot: other.root });
    assert.equal(provider.git.root, other.root);
});

test('checkout of a vanished branch cannot restore the namesake file from the index', async t => {
    const { git, local, send, editorState, errors } = workspace(t);
    local('branch', 'tracked');
    const branch = (await git.branches()).find(b => b.name === 'tracked');
    local('branch', '-d', 'tracked');
    const before = editorState();
    await send({ type: 'branchAction', action: 'checkout', branch, full: branch.full }, 'log');
    assert.deepEqual(editorState(), before);
    assert.match(errors[0], /branch/i);
});

test('checkout selects the local branch even when a tag has the same name', async t => {
    const { git, local, send, errors } = workspace(t);
    local('tag', 'main');
    const branch = (await git.branches()).find(b => b.full === 'refs/heads/main');
    await send({ type: 'branchAction', action: 'checkout', branch, full: branch.full }, 'log');
    assert.deepEqual(errors, []);
    assert.equal(local('symbolic-ref', 'HEAD'), 'refs/heads/main');
});

test('remote checkout creates a tracking branch and reuses it on subsequent checkouts', async t => {
    const { git, local, send, errors } = workspace(t);
    const branch = (await git.branches()).find(b => b.full === 'refs/remotes/team/release');
    for (let i = 0; i < 2; i++) {
        await send({ type: 'branchAction', action: 'checkout', branch, full: branch.full }, 'log');
        assert.deepEqual(errors, []);
        assert.equal(local('symbolic-ref', 'HEAD'), 'refs/heads/release');
        assert.equal(await git.upstream(), 'team/release');
        local('switch', 'feature');
    }
});

test('a pinned merge keeps the branch name in the default merge message', async t => {
    const { git, provider, local, tip } = workspace(t);
    local('restore', '--staged', '--worktree', 'tracked');
    local('fetch', 'team');
    local('branch', '-f', 'main', tip);
    provider.askModal = async () => ({ branch: 'main', mode: 'no-ff' });
    await provider.mergeDialog(git, 'main');
    assert.match(local('log', '-1', '--format=%s'), /\bmain\b/);
    assert.equal(local('rev-parse', 'HEAD^2'), tip);
});

test('merge refuses a source that advanced while the dialog was open', async t => {
    const { git, provider, editorState, local, tip } = workspace(t);
    local('fetch', 'team');
    const before = editorState();
    provider.askModal = async () => {
        local('branch', '-f', 'main', tip);
        return { branch: 'main', mode: 'ff-only' };
    };
    await assert.rejects(provider.mergeDialog(git, 'main'), /changed/);
    assert.deepEqual(editorState(), before);
});

function publishingWorkspace(t) {
    const f = workspace(t);
    const backup = path.join(f.dir, 'backup.git');
    f.local('init', '--bare', backup);
    f.local('remote', 'add', 'backup', backup);
    f.upstream('switch', '-c', 'remote-work');
    f.local('fetch', 'team');
    const next = f.local('commit-tree', 'main^{tree}', '-p', f.tip, '-m', 'For review');
    f.local('branch', '-f', 'main', next);
    const push = async (name = 'main', action = 'push') => {
        const branch = (await f.git.branches()).find(b => b.full === 'refs/heads/' + name);
        await f.send({ type: 'branchAction', action, branch, full: branch.full }, 'log');
    };
    const backupRefs = () => f.local('--git-dir=' + backup, 'for-each-ref', '--format=%(refname)');
    return { ...f, next, push, backupRefs };
}

for (const override of [false, true]) {
    test('branch push preserves upstream and targets ' + (override ? 'pushRemote' : 'the configured remote branch'), async t => {
        const { local, upstream, push, backupRefs, prompts, errors, next, tip } = publishingWorkspace(t);
        if (override) local('config', 'branch.main.pushRemote', 'backup');
        await push();
        assert.deepEqual(errors, []);
        assert.equal(backupRefs(), override ? 'refs/heads/main' : '');
        assert.equal(upstream('rev-parse', 'release'), override ? tip : next);
        assert.equal(local('rev-parse', '--symbolic-full-name', 'main@{upstream}'), 'refs/remotes/team/release');
        assert.match(prompts[0], override ? /backup\/main/ : /team\/release/);
    });
}

test('cancelling the branch or tag remote picker publishes nothing', async t => {
    const { local, push, send, upstream, backupRefs, errors } = publishingWorkspace(t);
    const before = upstream('show-ref');
    vscode.window.showQuickPick = async () => undefined;
    local('tag', 'test-tag');
    await push('feature');
    await send({ type: 'tagAction', action: 'push', name: 'test-tag' }, 'log');
    assert.deepEqual(errors, []);
    assert.equal(backupRefs(), '');
    assert.equal(upstream('show-ref'), before);
    assert.equal(local('for-each-ref', '--format=%(upstream)', 'refs/heads/feature'), '');
});

test('push refuses a branch that moved while the destination was being confirmed', async t => {
    const { local, push, upstream, backupRefs, errors, tip } = publishingWorkspace(t);
    vscode.window.showWarningMessage = (_msg, _options, ok) => {
        local('branch', '-f', 'main', tip);
        return ok;
    };
    await push();
    assert.match(errors[0], /changed/);
    assert.equal(backupRefs(), '');
    assert.equal(upstream('rev-parse', 'release'), tip);
});

test('Push up to Commit chooses a destination for an untracked branch with multiple remotes', async t => {
    const { provider, git, upstream, backupRefs, original } = publishingWorkspace(t);
    vscode.window.showQuickPick = async () => 'team';
    vscode.window.showInputBox = async () => 'review';
    await provider.commitAction(git, 'pushUpTo', [original]);
    assert.equal(backupRefs(), '');
    assert.equal(upstream('rev-parse', 'refs/heads/review'), original);
});

test('tag checkout refuses a missing tag even if a branch still matches its name', async t => {
    const { local, send, errors } = workspace(t);
    await send({ type: 'tagAction', action: 'checkout', name: 'main' }, 'log');
    assert.match(errors[0], /tag|reference/i);
    assert.equal(local('symbolic-ref', 'HEAD'), 'refs/heads/feature');
});

test('force delete preserves commits added while its confirmation was open', async t => {
    const { local, git, send, errors } = workspace(t);
    const commit = parent => local('commit-tree', 'main^{tree}', '-p', parent, '-m', 'Local work');
    const first = commit('main'), second = commit(first);
    local('branch', 'topic', first);
    const branch = (await git.branches()).find(b => b.name === 'topic');
    vscode.window.showWarningMessage = (_msg, _options, ok) => {
        local('branch', '-f', 'topic', second);
        return ok;
    };
    await send({ type: 'branchAction', action: 'delete', branch, full: branch.full }, 'log');
    assert.match(errors[0], /changed/);
    assert.equal(local('rev-parse', 'refs/heads/topic'), second);
});

for (const fetched of [false, true]) {
    test('force push pins the remote tip before confirmation, concurrent fetch = ' + fetched, async t => {
        const { local, upstream, push, tip, original, errors } = publishingWorkspace(t);
        local('branch', '--set-upstream-to=team/release');
        let expected = original;
        vscode.window.showWarningMessage = (_msg, _options, ok) => {
            if (fetched) {
                expected = upstream('commit-tree', 'release^{tree}', '-p', tip, '-m', 'Someone else’s change');
                upstream('update-ref', 'refs/heads/release', expected, tip);
                local('fetch', 'team');
            }
            return ok;
        };
        await push('feature', 'forcePush');
        assert.equal(upstream('rev-parse', 'refs/heads/release'), expected);
        assert.equal(errors.length, fetched ? 1 : 0);
    });
}

test('amend and push also confirms and pins the destination before a background fetch', async t => {
    const { local, upstream, git, provider, tip } = publishingWorkspace(t);
    local('branch', '--set-upstream-to=team/release');
    local('config', 'push.default', 'upstream');
    const next = upstream('commit-tree', 'release^{tree}', '-p', tip, '-m', 'Concurrent update');
    const prompts = [];
    vscode.window.showWarningMessage = (msg, _options, ok) => {
        prompts.push(msg);
        upstream('update-ref', 'refs/heads/release', next, tip);
        local('fetch', 'team');
        return ok;
    };
    await assert.rejects(provider.push(git, true), /rejected|stale info/);
    assert.match(prompts[0], /Force Push.*team\/release/);
    assert.equal(upstream('rev-parse', 'release'), next);
});

test('a checkout during push rejection cannot pull into a different branch', async t => {
    const { local, git, provider, original } = workspace(t);
    local('branch', '--set-upstream-to=team/release');
    local('config', 'push.default', 'upstream');
    vscode.workspace.getConfiguration = () => ({ get: (_key, value) => value, inspect() {} });
    vscode.window.showWarningMessage = () => {
        local('switch', 'main');
        return 'Merge';
    };
    await assert.rejects(provider.push(git, false), /changed/);
    assert.equal(local('rev-parse', 'refs/heads/main'), original);
    assert.equal(local('rev-parse', 'refs/heads/feature'), original);
});

test('Share toolbar enters the guarded GitHub flow exactly once', async t => {
    const { send, provider, errors } = workspace(t);
    let attempts = 0;
    vscode.authentication = { getSession: async () => { attempts++; throw new Error('test sign-in cancelled'); } };
    await send({ type: 'toolbar', action: 'share' });
    assert.equal(attempts, 1);
    assert.deepEqual(errors, ['test sign-in cancelled']);
    assert.equal(provider.busy, false);
});

for (const change of ['new file', 'edit', 'checkout', 'index', 'none']) {
    test('sidebar stage-all confirmation rechecks ' + change, async t => {
        const { git, local, file, send, errors, original, root } = workspace(t);
        local('restore', '--staged', '--', 'tracked');
        vscode.workspace.workspaceFolders = [{ uri: { fsPath: root } }];
        vscode.workspace.getConfiguration = () => ({ get: (_key, value) => value, inspect() {} });
        vscode.window.showInformationMessage = async () => undefined;
        vscode.window.showWarningMessage = () => {
            if (change === 'new file') fs.writeFileSync(file('unreviewed'), 'sensitive');
            if (change === 'edit') fs.appendFileSync(file('tracked'), 'later');
            if (change === 'checkout') local('switch', 'main');
            if (change === 'index') local('add', 'tracked');
            return 'Yes';
        };
        await send({ type: 'commit', head: await git.currentBranch(), message: 'confirmed' });
        if (change === 'none') {
            assert.deepEqual(errors, []);
            assert.equal(local('log', '-1', '--format=%s'), 'confirmed');
            assert.equal(local('status', '--porcelain'), '');
        } else {
            assert.equal(local('rev-parse', 'HEAD'), original);
            assert.equal(local('diff', '--cached', '--name-only'), change === 'index' ? 'tracked' : '');
            assert.match(errors[0], /changed/);
        }
    });
}

test('notification from a previous repository cannot share the newly selected one', async t => {
    const { git, local, provider, root, prompts } = workspace(t);
    local('remote', 'remove', 'team');
    vscode.workspace.workspaceFolders = [{ uri: { fsPath: root } }];
    let reply, signedIn = false;
    vscode.authentication = { getSession: async () => { signedIn = true; throw new Error('Unexpected sign-in'); } };
    vscode.window.showInformationMessage = () => ({ then: fn => { reply = fn; } });
    await provider.commit(git, 'Save tracked edit', false, false, true);
    provider.roots = [path.join(root, '..', 'upstream')];
    await reply('Share on GitHub…');
    assert.equal(signedIn, false);
    assert.match(prompts.at(-1), /changed/);
});
