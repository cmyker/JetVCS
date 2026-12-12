'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { GitHub, repoName, shareOnGitHub } = require('../dist/lib/github');

const token = 'dummy-session-token';
const login = 'developer';
const options = { owner: login, name: 'new-project', remote: 'origin', isPrivate: true };
const html = 'https://github.com/developer/new-project';
const repo = { clone_url: html + '.git', html_url: html };

// Simulate GitHub and all writes. Filesystem cases can read a disposable repository.
function services(t, overrides = {}) {
    const calls = [], progress = [], notices = [], opened = [], requests = [];
    const session = { accessToken: token, account: { label: login } };
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        requests.push({ url, ...init });
        if (overrides.respond) return overrides.respond(url, init);
        if (init.method === 'GET') return Response.json([{ login: 'team' }]);
        return Response.json(repo, { status: 201 });
    });
    const vscode = {
        authentication: { getSession: t.mock.fn(async () => session) },
        ProgressLocation: { Notification: 15 },
        window: {
            withProgress: async (o, fn) => { progress.push(o.title); return fn(); },
            showInformationMessage: async (text, choice) => {
                notices.push(text);
                return choice?.modal ? overrides.confirm?.() : overrides.open ? 'Open on GitHub' : undefined;
            }
        },
        Uri: { parse: url => new URL(url) },
        env: { openExternal: uri => opened.push(uri.href) }
    };
    const state = { name: 'main', detached: false, hash: overrides.unborn ? '' : 'a'.repeat(40) };
    const git = {
        root: overrides.root || '/projects/new project',
        remotes: async () => overrides.remotes || [],
        currentBranch: async () => ({ ...state }),
        status: async () => overrides.files || [],
        runPaths: async (args, paths) => { calls.push({ args: [...args, '--', ...paths] }); },
        run: async (args, opts) => {
            if (args[0] === '-C' && overrides.local) return overrides.local(...args);
            if (args[0] === 'check-ref-format') {
                if (args[1].includes(' ')) throw new Error('Bad ref name');
                return '';
            }
            calls.push({ args, opts });
            if (args[0] === 'commit') state.hash = 'b'.repeat(40);
            if (args[0] === 'push' && overrides.pushError) throw overrides.pushError;
            return '';
        }
    };
    const share = (ask = () => options) => shareOnGitHub(git, ask, vscode);
    return { calls, progress, notices, opened, requests, vscode, state, share };
}

test('repository suggestions remove invalid characters and avoid empty or reserved names', () => {
    assert.equal(repoName('  My project _2.0! '), 'My-project-_2.0');
    assert.equal(repoName('a---b'), 'a---b');
    for (const name of ['', '.', '..', ' 🧑‍💻 ']) assert.equal(repoName(name), 'repository');
});

test('GitHub sign-in uses VS Code authentication and exposes only valid organization choices', async t => {
    const { vscode, requests } = services(t, { respond: () => Response.json([{ login: 'team' }, {}, null, { login: 'team' }]) });
    const gh = await GitHub.signIn(vscode);
    assert.deepEqual(vscode.authentication.getSession.mock.calls[0].arguments, ['github', ['repo', 'read:org'], { createIfNone: true }]);
    assert.deepEqual(await gh.owners(), [login, 'team']);
    assert.equal(requests[0].url, 'https://api.github.com/user/orgs?per_page=100');
    assert.equal(requests[0].headers.Authorization, 'Bearer ' + token);
    assert.equal(requests[0].body, undefined);
});

test('unavailable organization list leaves the personal account available', async t => {
    services(t, { respond: () => { throw new Error('Offline'); } });
    assert.deepEqual(await new GitHub(token, login).owners(), [login]);
});

test('organization creation sends explicitly selected visibility and description', async t => {
    const { requests } = services(t, { respond: () => Response.json({
        clone_url: 'https://github.com/team/new-project.git', html_url: 'https://github.com/team/new-project'
    }) });
    const gh = new GitHub(token, login);
    await gh.createRepo({ ...options, owner: 'team', isPrivate: false, description: 'Public demo' });
    assert.equal(requests[0].url, 'https://api.github.com/orgs/team/repos');
    assert.equal(requests[0].method, 'POST');
    assert.deepEqual(JSON.parse(requests[0].body), { name: options.name, private: false, description: 'Public demo' });
});

test('API errors preserve diagnostics for strings, structured validation failures and non-JSON responses', async t => {
    const replies = [
        Response.json({ message: 'Invalid', errors: ['taken', null, { message: 'bad name' }, { code: 'not_allowed' }] }, { status: 422 }),
        Response.json({ message: 'Denied', errors: 'wrong format' }, { status: 403 }),
        new Response('unavailable', { status: 503, statusText: 'Unavailable' }),
        new Response(null, { status: 429 })
    ];
    services(t, { respond: () => replies.shift() });
    const gh = new GitHub(token, login);
    for (const reason of [/GitHub: Invalid \(taken; bad name; not_allowed\)/, /GitHub: Denied/, /GitHub: Unavailable/, /GitHub: HTTP 429/])
        await assert.rejects(gh.createRepo(options), reason);
});

test('cancelled sharing suggests an unused remote and makes no changes', async t => {
    const remotes = ['origin', 'github'];
    const { share, calls, requests, notices } = services(t, { remotes });
    assert.equal(await share(data => {
        assert.deepEqual(data, { name: 'new-project', owners: [login, 'team'], remote: 'github2', remotes });
    }), false);
    assert.deepEqual(requests.map(r => r.method), ['GET']);
    assert.deepEqual(calls, []);
    assert.deepEqual(notices, []);
});

test('invalid dialog selections, remote collisions and detached HEAD fail before creating a repository', async t => {
    const { share, requests, calls, state } = services(t, { remotes: ['old'] });
    for (const invalid of [{ remote: 'old' }, { remote: '-f' }, { remote: 'invalid ref' }, { remote: '' },
        { name: '..' }, { name: 'repo/other' }, { owner: 'unknown' }, { isPrivate: undefined }]) {
        await assert.rejects(share(() => ({ ...options, ...invalid })));
    }
    state.detached = true;
    await assert.rejects(share(), /branch/i);
    assert.ok(requests.every(r => r.method === 'GET'));
    assert.deepEqual(calls, []);
});

test('sharing an existing branch creates a private repository and exposes the token only in push environment', async t => {
    const { share, calls, requests, progress, notices, opened } = services(t, { open: true });
    assert.equal(await share(), true);
    assert.equal(requests[1].url, 'https://api.github.com/user/repos');
    assert.deepEqual(JSON.parse(requests[1].body), { name: options.name, private: true });
    assert.deepEqual(calls.map(c => c.args), [['remote', 'add', 'origin', repo.clone_url], ['push', '-u', 'origin', 'HEAD']]);
    assert.equal(calls[0].opts, undefined);
    const env = calls[1].opts.env;
    assert.equal(env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
    assert.equal(env.GIT_CONFIG_VALUE_0, 'AUTHORIZATION: basic ' + Buffer.from('x-access-token:' + token).toString('base64'));
    assert.ok(!JSON.stringify([progress, notices, opened, calls.map(c => c.args)]).includes(token));
    assert.deepEqual(opened, [html]);
    assert.equal(progress.length, 2);
});

test('invalid API success replies cannot redirect a push or open an unrelated URL', async t => {
    const replies = [{}, { ...repo, clone_url: 'file:///local' }, { ...repo, html_url: 'https://example.invalid' },
        { ...repo, clone_url: 'https://github.com/unrelated/repo.git' }];
    const { share, calls, opened } = services(t, { open: true,
        respond: (_, init) => Response.json(init.method === 'GET' ? [] : replies.shift()) });
    for (let remaining = replies.length; remaining; remaining--) await assert.rejects(share(), /GitHub/);
    assert.deepEqual(calls, []);
    assert.deepEqual(opened, []);
});

test('empty repository and declined initial commit both stop after adding the remote', async t => {
    const files = [];
    const { share, notices, calls } = services(t, { unborn: true, files });
    assert.equal(await share(), true);
    assert.match(notices[0], /nothing pushed/);
    files.push({ path: 'example' });
    assert.equal(await share(), true);
    assert.match(notices[1], /1 file /);
    assert.match(notices[2], /nothing pushed/);
    assert.deepEqual(calls.map(c => c.args[0]), ['remote', 'remote']);
});

test('confirmed initial commit stages the displayed paths and pushes after committing', async t => {
    const { share, calls } = services(t, { unborn: true, files: [{ path: '[literal]' }], confirm: () => 'Commit and Push' });
    assert.equal(await share(), true);
    assert.deepEqual(calls.slice(1).map(c => c.args), [
        ['add', '-A', '--', '[literal]'], ['commit', '-m', 'Initial commit'], ['push', '-u', 'origin', 'HEAD']
    ]);
});

test('a changing set of files invalidates initial commit confirmation', async t => {
    const files = [{ path: 'README.md' }];
    const { share, calls } = services(t, { unborn: true, files, confirm() {
        files.push({ path: 'new' });
        return 'Commit and Push';
    } });
    await assert.rejects(share(), /changed/i);
    assert.deepEqual(calls.map(c => c.args[0]), ['remote']);
});

test('editing an existing file during initial share prevents committing and pushing new contents', async t => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { fixture } = require('./fixture');
    const f = fixture();
    t.after(f.cleanup);
    const { share, calls } = services(t, { root: f.root, unborn: true, files: [{ path: 'tracked' }], confirm() {
        fs.appendFileSync(path.join(f.root, 'tracked'), 'not approved');
        return 'Commit and Push';
    } });
    await assert.rejects(share(), /changed/i);
    assert.deepEqual(calls.map(c => c.args[0]), ['remote']);
});

for (const moved of [false, true]) {
    test('initial share checks the staged submodule commit, moved = ' + moved, async t => {
        const { fixture } = require('./fixture');
        const f = fixture();
        t.after(f.cleanup);
        f.local('-c', 'protocol.file.allow=always', 'submodule', 'add', '--', f.local('remote', 'get-url', 'team'), 'vendor/sample');
        const files = (await f.git.status()).filter(file => file.path === 'vendor/sample');
        assert.equal(files[0].indexMode, '160000');
        const { share, calls } = services(t, { root: f.root, local: f.local, unborn: true, files, confirm() {
            if (moved) f.local('-C', 'vendor/sample', 'switch', '--detach', 'HEAD^');
            return 'Commit and Push';
        } });
        if (moved) {
            await assert.rejects(share(), /files changed/i);
            assert.deepEqual(calls.map(c => c.args[0]), ['remote']);
        } else {
            assert.equal(await share(), true);
            assert.deepEqual(calls.map(c => c.args[0]), ['remote', 'add', 'commit', 'push']);
        }
    });
}

test('failed push reports the error without showing a success message', async t => {
    const { share, notices, opened } = services(t, { pushError: new Error('Push rejected') });
    await assert.rejects(share(), /Push rejected/);
    assert.deepEqual(notices, []);
    assert.deepEqual(opened, []);
});

test('switching branches during the share dialog cancels creation even with the same commit', async t => {
    const { state, share, calls, requests } = services(t);
    await assert.rejects(share(() => {
        state.name = 'other';
        return options;
    }), /branch changed/);
    assert.deepEqual(calls, []);
    assert.deepEqual(requests.map(r => r.method), ['GET']);
});

test('if HEAD moves while GitHub is creating the remote, sharing stops before pushing', async t => {
    const { state, share, calls } = services(t, { respond: (_, init) => {
        if (init.method === 'GET') return Response.json([]);
        state.hash = 'f'.repeat(40);
        return Response.json(repo);
    } });
    await assert.rejects(share(), /branch changed/);
    assert.deepEqual(calls.map(c => c.args[0]), ['remote']);
});

test('a rejected repository creation leaves local configuration unchanged', async t => {
    const { share, calls, notices } = services(t, { respond: (_, init) => init.method === 'GET'
        ? Response.json([]) : Response.json({ message: 'Name already taken' }, { status: 422 }) });
    await assert.rejects(share(), /Name already taken/);
    assert.deepEqual(calls, []);
    assert.deepEqual(notices, []);
});

test('opening the completed share handles a browser failure without losing the successful push', async t => {
    const { share, vscode, calls } = services(t, { open: true });
    const report = t.mock.fn();
    vscode.window.showErrorMessage = report;
    vscode.env.openExternal = async () => { throw new Error('Browser unavailable'); };
    assert.equal(await share(), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(report.mock.calls[0].arguments, ['Browser unavailable']);
    assert.equal(calls.at(-1).args[0], 'push');
});
