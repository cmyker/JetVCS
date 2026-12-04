'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('./fixture');

test('compares committed trees across local and remote refs, including renames and binary files', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const before = f.editorState();
    const remote = path.join(f.dir, 'upstream');
    f.upstream('mv', 'tracked', 'renamed file');
    fs.writeFileSync(path.join(remote, 'new.bin'), Buffer.from([0, 7, 255]));
    f.upstream('add', 'new.bin');
    f.upstream('commit', '-m', 'Rename tracked and add binary');
    // Keep FETCH_HEAD intact so the fixture can assert all workspace state below.
    f.local('fetch', '--no-write-fetch-head', 'team');
    const remoteTip = f.local('rev-parse', 'refs/remotes/team/release');
    assert.deepEqual(await f.git.filesBetween(f.original, remoteTip), [
        { status: 'A', path: 'new.bin' },
        { status: 'R', oldPath: 'tracked', path: 'renamed file' }
    ]);
    assert.deepEqual(await f.git.filesBetween(remoteTip, f.original), [
        { status: 'D', path: 'new.bin' },
        { status: 'R', oldPath: 'renamed file', path: 'tracked' }
    ]);
    assert.deepEqual(await f.git.filesBetween(remoteTip, remoteTip), []);
    assert.deepEqual(f.editorState(), before);
});

test('reviews a feature edit against its ancestor when the other branch deleted the file', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const before = f.editorState();
    const feature = f.local('commit-tree', f.local('write-tree'), '-p', f.original, '-m', 'Edit tracked');
    const emptyTree = f.local('mktree');
    const main = f.local('commit-tree', emptyTree, '-p', f.original, '-m', 'Remove tracked');
    const review = await f.git.branchFileComparison(main, feature, 'changes');
    assert.equal(review.leftHash, f.original);
    assert.deepEqual(review.files, [{ status: 'M', path: 'tracked' }]);
    assert.equal((await f.git.showBytes(review.leftHash, 'tracked')).toString(), 'original\n');
    assert.equal((await f.git.showBytes(feature, 'tracked')).toString(), 'staged\n');
    assert.deepEqual((await f.git.branchFileComparison(feature, main, 'changes')).files, [{ status: 'D', path: 'tracked' }]);
    assert.deepEqual((await f.git.branchFileComparison(main, feature, 'tips')).files, [{ status: 'A', path: 'tracked' }]);
    const unrelated = f.local('commit-tree', emptyTree, '-m', 'Independent history');
    await assert.rejects(f.git.branchFileComparison(unrelated, feature, 'changes'), /common ancestor/);
    await assert.rejects(f.git.showBytes(feature, 'absent'));
    assert.deepEqual(f.editorState(), before);
});
