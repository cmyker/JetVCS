'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vscode = require('./vscode');
const { fixture } = require('./fixture');
const { JetVCSProvider } = require('../dist/lib/provider');

function history(t) {
    const f = fixture();
    t.after(f.cleanup);
    const provider = new JetVCSProvider({});
    provider.roots = [f.root];
    f.local('commit', '-am', 'Local change');
    const tip = f.local('rev-parse', 'HEAD');
    const prompts = [];
    const dialogs = {
        confirm: button => button,
        mode: 'soft',
        reply: () => ({ message: 'New message' })
    };
    vscode.workspace = { textDocuments: [] };
    vscode.window = {
        showQuickPick: items => items.find(i => i.m === dialogs.mode),
        showWarningMessage: (message, _, button) => {
            prompts.push(message);
            return dialogs.confirm(button);
        }
    };
    const view = { visible: true, webview: { postMessage: async message => {
        if (message.type === 'modal') {
            const value = dialogs.reply(message.data);
            await provider.onMessage({ type: 'modalResult', id: message.id, value }, view);
        }
        return true;
    } } };
    provider.views.add(view);
    const run = (action, hashes = [tip]) => provider.commitAction(f.git, action, hashes);
    return { ...f, provider, run, prompts, dialogs, tip };
}

test('Undo cannot remove a newer commit made during confirmation', async t => {
    const { run, dialogs, local, tip } = history(t);
    dialogs.confirm = button => {
        local('commit', '--allow-empty', '-m', 'Concurrent change');
        return button;
    };
    await assert.rejects(run('undo'), /changed/i);
    assert.equal(local('rev-parse', 'HEAD^'), tip);
    assert.equal(local('log', '-1', '--format=%s'), 'Concurrent change');
});

test('Reset detects a branch switch in the picker and a closed root in the final prompt', async t => {
    const { run, provider, dialogs, local, tip, original, editorState } = history(t);
    vscode.window.showQuickPick = items => {
        local('switch', '-c', 'other');
        return items.find(i => i.m === 'soft');
    };
    await assert.rejects(run('reset', [original]), /changed/i);
    assert.equal(local('rev-parse', 'other'), tip);
    const before = editorState();
    vscode.window.showQuickPick = items => items.find(i => i.m === 'hard');
    dialogs.confirm = button => { provider.roots = []; return button; };
    await assert.rejects(run('reset', [original]), /changed/i);
    assert.deepEqual(editorState(), before);
});

test('editing the last message checks HEAD again after the pushed-commit warning', async t => {
    const { run, dialogs, local, tip } = history(t);
    local('branch', '--set-upstream-to=team/release');
    local('update-ref', 'refs/remotes/team/release', tip);
    dialogs.confirm = button => { local('switch', '-c', 'other'); return button; };
    await assert.rejects(run('editMessage'), /changed/i);
    assert.equal(local('rev-parse', 'other'), tip);
});

for (const action of ['editMessage', 'drop', 'squashInto', 'squash', 'rebaseFrom']) {
    test(action + ' rejects a different branch at the same commit while its dialog is open', async t => {
        const { run, dialogs, local, tip, original } = history(t);
        const switchBranch = () => local('switch', '-c', 'other');
        if (action === 'drop') dialogs.confirm = button => { switchBranch(); return button; };
        dialogs.reply = ({ entries }) => {
            switchBranch();
            return entries ? { entries: entries.map(e => ({ ...e, message: 'New message' })) } : { message: 'New message' };
        };
        await assert.rejects(run(action, action === 'squash' ? [tip, original] : [tip]), /changed/i);
        assert.equal(local('symbolic-ref', 'HEAD'), 'refs/heads/other');
        assert.equal(local('rev-parse', 'other'), tip);
        assert.equal(local('rev-parse', 'feature'), tip);
        assert.equal(local('diff', '--cached'), '');
    });
}

for (const action of ['fixup', 'squashInto']) {
    test(action + ' warns before rewriting a published parent of an unpublished child', async t => {
        const { run, local, dialogs, prompts, editorState } = history(t);
        local('branch', '--set-upstream-to=team/release');
        const before = editorState();
        dialogs.confirm = () => undefined;
        await assert.rejects(run(action), { cancelled: true });
        assert.match(prompts[0], /already pushed/i);
        assert.deepEqual(editorState(), before);
    });
}

test('a published parent is detected even if a new branch has no upstream', async t => {
    const { run, git, dialogs, prompts, editorState } = history(t);
    assert.equal(await git.upstream(), '');
    const before = editorState();
    dialogs.confirm = () => undefined;
    await assert.rejects(run('fixup'), { cancelled: true });
    assert.match(prompts[0], /already pushed/i);
    assert.deepEqual(editorState(), before);
});

test('Fixup of unpublished commits is cancellable and only proceeds after confirmation', async t => {
    const { run, local, dialogs, prompts, editorState } = history(t);
    local('branch', '-dr', 'team/release');
    const before = editorState();
    dialogs.confirm = () => undefined;
    await assert.rejects(run('fixup'), { cancelled: true });
    assert.deepEqual(editorState(), before);
    assert.match(prompts[0], /fixup/i);
    dialogs.confirm = button => button;
    await run('fixup');
    assert.equal(local('rev-list', '--count', 'HEAD'), '1');
    assert.equal(local('log', '-1', '--format=%s'), 'Initial commit');
    assert.equal(local('show', 'HEAD:tracked'), 'staged\nunstaged');
});

test('valid message edits leave staged changes intact, and Undo preserves the index', async t => {
    const { run, local, original } = history(t);
    local('add', 'untracked');
    const index = local('ls-files', '--stage');
    await run('editMessage');
    assert.equal(local('log', '-1', '--format=%s'), 'New message');
    assert.equal(local('ls-files', '--stage'), index);
    await run('undo', [local('rev-parse', 'HEAD')]);
    assert.equal(local('rev-parse', 'HEAD'), original);
    assert.equal(local('ls-files', '--stage'), index);
});

test('cancelling Reset leaves the branch alone, then a soft reset preserves the index', async t => {
    const { run, dialogs, local, tip, original } = history(t);
    const index = local('ls-files', '--stage');
    dialogs.mode = undefined;
    await run('reset', [original]);
    assert.equal(local('rev-parse', 'HEAD'), tip);
    dialogs.mode = 'soft';
    await run('reset', [original]);
    assert.equal(local('rev-parse', 'HEAD'), original);
    assert.equal(local('ls-files', '--stage'), index);
});

for (const action of ['squashInto', 'squash', 'rebaseFrom', 'editMessage']) {
    test(action + ' can rewrite a confirmed plan on the original branch', async t => {
        const { run, dialogs, local, original, tip } = history(t);
        const tree = local('rev-parse', 'HEAD^{tree}');
        if (action === 'rebaseFrom') dialogs.reply = ({ entries }) => ({
            entries: entries.map(e => ({ ...e, message: 'New message' }))
        });
        const hashes = action === 'squash' ? [tip, original] : [action === 'editMessage' ? original : tip];
        await run(action, hashes);
        assert.equal(local('symbolic-ref', 'HEAD'), 'refs/heads/feature');
        assert.equal(local('rev-parse', 'HEAD^{tree}'), tree);
        const expected = action === 'editMessage' ? 'Local change\nNew message' :
            action === 'rebaseFrom' ? 'New message\nInitial commit' : 'New message';
        assert.equal(local('log', '--format=%s'), expected);
    });
}

test('history actions reject missing and non-object selections before prompting', async t => {
    const { run, editorState, prompts } = history(t);
    const before = editorState();
    for (const selection of [[], ['HEAD'], ['main'], ['--help'], [null]])
        await assert.rejects(run('reset', selection), /commit ID/i);
    assert.deepEqual(prompts, []);
    assert.deepEqual(editorState(), before);
});
