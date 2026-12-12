'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { fixture } = require('./fixture');
const { updateBranch } = require('../dist/lib/updateBranch');

const main = 'refs/heads/main';
function setup(t) {
    const f = fixture();
    t.after(() => {
        try { assert.equal(f.local('for-each-ref', 'refs/jetvcs/fetch'), ''); }
        finally { f.cleanup(); }
    });
    return f;
}

test('updates the exact branch and tracking ref with dirty HEAD, ambiguous tag and multiple remotes', async t => {
    const f = setup(t);
    f.local('tag', 'main');
    f.local('remote', 'add', 'origin', path.join(f.dir, 'wrong'));
    const before = f.editorState();
    assert.match(await updateBranch(f.git, main), /Updated main from team\/release/);
    assert.deepEqual(f.editorState(), before);
    assert.equal(f.local('rev-parse', main), f.tip);
    assert.equal(f.local('rev-parse', 'refs/remotes/team/release'), f.tip);
    assert.equal(f.local('rev-parse', 'refs/tags/main'), f.original);
    assert.match(await updateBranch(f.git, main), /up to date/);
});

test('preserves local-only commits when ahead or diverged', async t => {
    const f = setup(t);
    const fork = f.local('commit-tree', 'HEAD^{tree}', '-p', f.original, '-m', 'local only');
    f.local('update-ref', main, fork);
    const before = f.editorState();
    await assert.rejects(updateBranch(f.git, main), /diverged/);
    f.upstream('reset', '--soft', f.original);
    assert.match(await updateBranch(f.git, main), /ahead/);
    assert.equal(f.local('rev-parse', main), fork);
    assert.deepEqual(f.editorState(), before);
});

test('refuses current, linked, symbolic, missing and untracked targets', async t => {
    const f = setup(t);
    f.local('branch', 'solo');
    f.local('symbolic-ref', 'refs/heads/alias', main);
    await assert.rejects(updateBranch(f.git, 'refs/heads/feature'), /worktree/);
    await assert.rejects(updateBranch(f.git, 'refs/heads/solo'), /upstream/);
    await assert.rejects(updateBranch(f.git, 'refs/heads/missing'), /removed/);
    await assert.rejects(updateBranch(f.git, 'refs/heads/alias'), /symbolic/);
    await assert.rejects(updateBranch(f.git, 'refs/remotes/team/release'), /local branch/);
    const worktree = path.join(f.dir, 'second worktree');
    f.local('worktree', 'add', worktree, 'main');
    fs.writeFileSync(path.join(worktree, 'tracked'), 'other work');
    await assert.rejects(updateBranch(f.git, main), /second worktree/);
    assert.equal(fs.readFileSync(path.join(worktree, 'tracked'), 'utf8'), 'other work');
    assert.equal(f.local('rev-parse', main), f.original);
});

test('a deleted remote branch fails even when a stale tracking ref exists', async t => {
    const f = setup(t);
    f.upstream('switch', '-c', 'elsewhere');
    f.upstream('branch', '-D', 'release');
    const before = f.editorState();
    await assert.rejects(updateBranch(f.git, main), /remote ref/);
    assert.equal(f.local('rev-parse', main), f.original);
    assert.deepEqual(f.editorState(), before);
});

test('supports detached HEAD and an upstream in the same repository', async t => {
    const f = setup(t);
    f.local('switch', '--detach');
    f.local('fetch', 'team');
    f.local('branch', 'source', 'team/release');
    f.local('branch', '--set-upstream-to=source', 'main');
    const before = f.editorState();
    await updateBranch(f.git, main);
    assert.equal(f.local('rev-parse', main), f.tip);
    assert.deepEqual(f.editorState(), before);
});

test('rejects a target changed while the network fetch was in progress', async t => {
    const f = setup(t);
    const run = f.git.run.bind(f.git);
    const moved = f.local('commit-tree', 'HEAD^{tree}', '-p', f.original, '-m', 'Concurrent work');
    f.git.run = async (args, opts) => {
        const output = await run(args, opts);
        if (args[0] === 'fetch') f.local('update-ref', main, moved, f.original);
        return output;
    };
    await assert.rejects(updateBranch(f.git, main), /changed during fetch/);
    assert.equal(f.local('rev-parse', main), moved);
});

test('does not apply configured fetch mappings into unrelated local branches', async t => {
    const f = setup(t);
    f.local('branch', 'protected');
    f.local('config', '--add', 'remote.team.fetch', '+refs/heads/release:refs/heads/protected');
    await updateBranch(f.git, main);
    assert.equal(f.local('rev-parse', 'protected'), f.original);
    assert.equal(f.local('rev-parse', main), f.tip);
});

test('rechecks worktree occupancy after fetching', async t => {
    const f = setup(t);
    const worktree = path.join(f.dir, 'new worktree');
    const run = f.git.run.bind(f.git);
    f.git.run = async (args, opts) => {
        const output = await run(args, opts);
        if (args[0] === 'fetch') f.local('worktree', 'add', worktree, 'main');
        return output;
    };
    await assert.rejects(updateBranch(f.git, main), /new worktree/);
    assert.equal(f.local('rev-parse', main), f.original);
});
