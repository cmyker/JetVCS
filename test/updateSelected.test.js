'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { fixture } = require('./fixture');
const { updateSelected } = require('../dist/lib/updateSelected');

const localRef = name => 'refs/heads/' + name;

function setup(t) {
    const f = fixture();
    const before = f.editorState();
    t.after(() => {
        try {
            assert.deepEqual(f.editorState(), before);
            assert.equal(f.local('for-each-ref', 'refs/jetvcs/fetch'), '');
        } finally { f.cleanup(); }
    });
    return f;
}

test('updates each branch once and isolates a deleted upstream on the same remote', async t => {
    const f = setup(t);
    f.local('branch', '--track', 'also/release', 'team/release');
    f.local('branch', '--track', 'obsolete', 'team/release');
    f.local('config', 'branch.obsolete.merge', 'refs/heads/deleted');
    f.local('branch', '--track', 'diverged', 'team/release');
    const diverged = f.local('commit-tree', 'HEAD^{tree}', '-p', f.original, '-m', 'local only');
    f.local('update-ref', localRef('diverged'), diverged);

    const events = [];
    const names = ['obsolete', 'main', 'diverged', 'also/release'];
    const results = await updateSelected(f.git, [...names, 'main'].map(localRef), e => events.push(e));
    assert.deepEqual(events, names.map((name, i) => ({ name, index: i + 1, total: names.length })));
    assert.deepEqual(results.map(r => r.ref), names.map(localRef));
    assert.deepEqual(results.map(r => r.ok), [false, true, false, true]);
    assert.match(results[0].message, /remote ref/);
    assert.match(results[2].message, /diverged/);
    assert.equal(f.local('rev-parse', 'main'), f.tip);
    assert.equal(f.local('rev-parse', 'also/release'), f.tip);
    assert.equal(f.local('rev-parse', 'obsolete'), f.original);
    assert.equal(f.local('rev-parse', 'diverged'), diverged);
});

test('skips occupied and invalid targets while updating eligible branches', async t => {
    const f = setup(t);
    f.local('branch', '--track', 'occupied', 'team/release');
    const other = path.join(f.dir, 'other worktree');
    f.local('worktree', 'add', other, 'occupied');
    fs.writeFileSync(path.join(other, 'tracked'), 'other work');
    f.local('branch', '--set-upstream-to=team/release', 'feature');
    f.local('branch', 'solo');
    f.local('symbolic-ref', localRef('alias'), localRef('main'));

    const refs = ['feature', 'occupied', 'solo', 'alias', 'main'].map(localRef);
    const results = await updateSelected(f.git, [...refs, 'refs/remotes/team/release']);
    assert.deepEqual(results.map(r => r.ok), [false, false, false, false, true, false]);
    assert.match(results[0].message, /worktree/);
    assert.match(results[1].message, /other worktree/);
    assert.match(results[2].message, /upstream/);
    assert.match(results[3].message, /symbolic/);
    assert.match(results[5].message, /local branch/);
    assert.equal(f.local('rev-parse', 'main'), f.tip);
    assert.equal(f.local('rev-parse', 'occupied'), f.original);
    assert.equal(fs.readFileSync(path.join(other, 'tracked'), 'utf8'), 'other work');
});

test('refuses a queued branch if its upstream changes during an earlier update', async t => {
    const f = setup(t);
    f.local('branch', '--track', 'later', 'team/release');
    const results = await updateSelected(f.git, ['main', 'later'].map(localRef), ({ index }) => {
        if (index === 2) f.local('branch', '--set-upstream-to=main', 'later');
    });
    assert.equal(results[0].ok, true);
    assert.equal(results[1].ok, false);
    assert.match(results[1].message, /changed while waiting/);
    assert.equal(f.local('rev-parse', 'main'), f.tip);
    assert.equal(f.local('rev-parse', 'later'), f.original);
});
