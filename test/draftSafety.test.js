'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./fixture');
const vscode = require('./vscode');
const { JetVCSProvider } = require('../dist/lib/provider');

async function workspace(t) {
    const f = fixture();
    t.after(f.cleanup);
    const root = f.local('rev-parse', '--show-toplevel');
    const head = await f.git.currentBranch();
    const warnings = [];
    Object.assign(vscode, {
        workspace: { workspaceFolders: [{ uri: { fsPath: root } }] },
        ProgressLocation: { Window: 10 },
        window: {
            withProgress: (_options, task) => task(),
            showInformationMessage: async () => undefined,
            showWarningMessage: msg => warnings.push(msg),
            showErrorMessage: msg => assert.fail(msg)
        },
        LanguageModelChatMessage: { User: text => ({ text }) },
        CancellationTokenSource: class { token = {}; }
    });
    const provider = new JetVCSProvider({ workspaceState: { get: (_key, value) => value } });
    provider.roots = [root];
    function view(name) {
        const messages = [];
        const panel = { visible: true, viewType: 'cmykerJetVCS.' + name,
            webview: { postMessage: m => { messages.push(m); return true; } } };
        provider.views.add(panel);
        return {
            panel, messages,
            send: (type, options = {}) => provider.onMessage({ type, root, head, revision: 3, ...options }, panel),
            received: type => messages.filter(m => m.type === type)
        };
    }
    const model = duringRequest => {
        vscode.lm = { selectChatModels: async () => [{ sendRequest: async () => {
            await duringRequest();
            return { text: ['Generated subject'] };
        } }] };
    };
    return { ...f, provider, view, model, warnings, root, head };
}

for (const change of ['repository', 'branch', 'commit', 'closed view']) {
    test('generation drops a late result after a change of ' + change, async t => {
        const { provider, view, model, local, upstream, warnings } = await workspace(t);
        const side = view('side'), other = view('commit');
        let requested = false;
        model(() => {
            requested = true;
            if (change === 'repository') provider.roots = [upstream('rev-parse', '--show-toplevel')];
            if (change === 'branch') local('switch', 'main');
            if (change === 'commit') local('commit', '-m', 'Moved HEAD');
            if (change === 'closed view') provider.views.delete(side.panel);
        });
        await side.send('generate');
        assert.ok(requested);
        assert.deepEqual(warnings, []);
        assert.deepEqual(side.received('setMessage'), []);
        assert.deepEqual(other.messages, []);
        if (change !== 'closed view') assert.deepEqual(side.received('generating').map(m => m.on), [true, false]);
    });
}

for (const action of ['generate', 'commit']) {
    test(action + ' can replace only the requesting view’s unchanged draft', async t => {
        const { root, head, view, model, warnings, local } = await workspace(t);
        const side = view('side'), other = view('commit');
        model(() => {});
        await side.send(action, { message: 'Submitted draft', amend: false, push: false });
        assert.deepEqual(warnings, []);
        if (action === 'commit') assert.equal(local('log', '-1', '--format=%s'), 'Submitted draft');
        assert.deepEqual(other.received('setMessage'), []);
        assert.deepEqual(other.received('generating'), []);
        const [result] = side.received('setMessage');
        assert.equal(result.message, action === 'commit' ? '' : 'Generated subject');
        assert.equal(result.root, root);
        assert.equal(result.revision, 3);
        const { matchesDraft } = require('../dist/media/draft');
        const state = { repos: [{ root }], repo: 0, current: head };
        assert.ok(matchesDraft(state, 3, result));
        assert.ok(!matchesDraft(state, 4, result));
        assert.ok(!matchesDraft({ ...state, repos: [{ root: 'different' }] }, 3, result));
        assert.ok(!matchesDraft({ ...state, current: { ...head, hash: 'changed' } }, 3, result));
        assert.ok(!matchesDraft({ ...state, current: { ...head, name: 'another' } }, 3, result));
    });
}

test('palette generation waits for the dedicated view and requests its current draft', async t => {
    const { provider, view, model, root } = await workspace(t);
    const commit = view('commit');
    let requests = 0;
    model(() => { requests++; });
    await provider.generate();
    assert.equal(requests, 0);
    await commit.send('ready');
    assert.deepEqual(commit.received('requestGeneration'), [{ type: 'requestGeneration', root }]);
    assert.ok(commit.messages.findIndex(m => m.type === 'state') < commit.messages.findIndex(m => m.type === 'requestGeneration'));
    await commit.send('generate');
    assert.equal(requests, 1);
    assert.equal(commit.received('setMessage')[0].message, 'Generated subject');
    await provider.generate();
    assert.equal(commit.received('requestGeneration').length, 2);
});

test('generation ignores a stale request before calling the model and unlocks after failure', async t => {
    const { view, model, warnings, local, head } = await workspace(t);
    const commit = view('commit');
    let requests = 0;
    model(() => { requests++; });
    await commit.send('generate', { head: { ...head, hash: 'outdated' } });
    assert.equal(requests, 0);
    local('restore', '--staged', '--worktree', 'tracked');
    local('clean', '-f', '--', 'untracked');
    await commit.send('generate');
    assert.match(warnings.at(-1), /No changes/);
    assert.equal(commit.received('generating').at(-1).on, false);
    assert.deepEqual(commit.received('setMessage'), []);
});
