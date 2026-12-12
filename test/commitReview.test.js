'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('./fixture');
const { reviewPatch, applyReviewHunk, setReviewInclusion } = require('../dist/lib/commitReview');

test('include, exclude and roll back individual edits in a partially staged file', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const file = ':(glob)*.txt';
    const target = path.join(f.root, file);
    const initial = Array.from({ length: 60 }, (_, i) => 'line ' + i).join('\n') + '\n';
    fs.writeFileSync(target, initial);
    f.local('--literal-pathspecs', 'add', '--', file);
    f.local('--literal-pathspecs', 'commit', '-m', 'Baseline', '--', file);
    const edited = initial.replace('line 5\n', 'first edit\n').replace('line 45\n', 'second edit\n');
    fs.writeFileSync(target, edited);
    const patch = await reviewPatch(f.git, file, false);
    assert.equal(patch.hunks.length, 2);
    const request = { file, staged: false, token: patch.token, index: 1, action: 'include' };
    await applyReviewHunk(f.git, request);
    assert.equal(f.local('show', ':' + file), initial.replace('line 45\n', 'second edit\n').trimEnd());
    await assert.rejects(applyReviewHunk(f.git, request), /diff has changed/);
    const unstaged = await reviewPatch(f.git, file, false);
    await applyReviewHunk(f.git, { ...request, action: 'rollback', token: unstaged.token, index: 0 });
    assert.equal(fs.readFileSync(target, 'utf8'), initial.replace('line 45\n', 'second edit\n'));
    const staged = await reviewPatch(f.git, file, true);
    await applyReviewHunk(f.git, { file, staged: true, token: staged.token, index: 0, action: 'exclude' });
    assert.equal(f.local('show', ':' + file), initial.trimEnd());
    assert.match(fs.readFileSync(target, 'utf8'), /second edit/);
    assert.equal(f.local('show', ':tracked'), 'staged');
});

test('preview new, binary, oversized and missing files', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const name = 'new note';
    fs.writeFileSync(path.join(f.root, name), 'new content\n');
    assert.match((await reviewPatch(f.git, name, false)).hunks[0], /\+new content/);
    assert.match((await reviewPatch(f.git, 'untracked', false)).header, /Binary files/);
    fs.writeFileSync(path.join(f.root, name), Buffer.alloc(550000));
    assert.match((await reviewPatch(f.git, name, false)).notice, /too large/);
    await assert.rejects(reviewPatch(f.git, '../missing', false), /selected change/);
});

test('diff snapshots follow staging, renames, deletions and replacement files', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const { reviewEntry } = require('../dist/lib/commitReview');
    const read = async oid => (await f.git.runBuffer(['cat-file', 'blob', oid])).toString();
    const staged = await reviewEntry(f.git, 'tracked', true);
    assert.equal(await read(staged.headBlob), 'original\n');
    assert.equal(await read(staged.indexBlob), 'staged\n');
    f.local('add', 'tracked');
    const updated = await reviewEntry(f.git, 'tracked', true);
    assert.equal(await read(updated.indexBlob), 'staged\nunstaged\n');
    assert.notEqual(updated.indexBlob, staged.indexBlob);
    await assert.rejects(reviewEntry(f.git, 'tracked', false), /selected change/);

    f.local('commit', '-m', 'Include edits');
    const name = 'renamed #1.md';
    f.local('mv', 'tracked', name);
    const renamed = await reviewEntry(f.git, name, true);
    assert.equal(renamed.oldPath, 'tracked');
    assert.equal(renamed.headBlob, updated.indexBlob);
    assert.equal(renamed.indexBlob, updated.indexBlob);
    f.local('commit', '-m', 'Rename');
    fs.unlinkSync(path.join(f.root, name));
    assert.equal((await reviewEntry(f.git, name, false)).indexBlob, updated.indexBlob);
    f.local('add', '-u');
    fs.writeFileSync(path.join(f.root, name), 'replacement\n');
    const removed = await reviewEntry(f.git, name, true);
    assert.equal(removed.headBlob, updated.indexBlob);
    assert.match(removed.indexBlob, /^0+$/);
    assert.equal((await reviewEntry(f.git, name, false)).untracked, true);
});

test('group inclusion handles partially staged changes and keeps new files independent', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const status = () => f.git.status();
    const [tracked] = (await status()).filter(e => !e.untracked);
    await setReviewInclusion(f.git, [tracked], true);
    assert.equal(f.local('show', ':tracked'), 'staged\nunstaged');
    assert.equal(f.local('ls-files', 'untracked'), '');
    await setReviewInclusion(f.git, (await status()).filter(e => e.untracked), true);
    await setReviewInclusion(f.git, (await status()).filter(e => e.path === 'tracked'), false);
    assert.equal(f.local('diff', '--cached', '--name-only'), 'untracked');
    assert.equal(fs.readFileSync(path.join(f.root, 'tracked'), 'utf8'), 'staged\nunstaged\n');
    assert.deepEqual(fs.readFileSync(path.join(f.root, 'untracked')), Buffer.from([0, 255, 17]));
});

test('bulk inclusion uses literal paths, handles large groups and excludes later arrivals', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const names = [':(glob)*', 'two\nlines', '-odd', ...Array.from({ length: 205 }, (_, i) => 'path ' + i)];
    for (const name of names) fs.writeFileSync(path.join(f.root, name), 'content');
    const entries = (await f.git.status()).filter(e => e.untracked && e.path !== 'untracked');
    fs.writeFileSync(path.join(f.root, 'late'), 'later');
    await setReviewInclusion(f.git, entries, true);
    assert.deepEqual(f.local('ls-files', '--others', '--exclude-standard').split('\n'), ['late', 'untracked']);
    await setReviewInclusion(f.git, (await f.git.status()).filter(e => e.index === 'A'), false);
    assert.equal(f.local('ls-files'), 'tracked');
    assert.equal(f.local('show', ':tracked'), 'staged');
});

test('bulk inclusion rejects a stale index before changing any paths', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const entries = await f.git.status();
    f.local('add', 'untracked');
    const before = f.editorState();
    await assert.rejects(setReviewInclusion(f.git, entries, true), /refreshed file list/);
    assert.deepEqual(f.editorState(), before);
});

test('clearing a renamed file includes both rename paths and keeps the working copy', async t => {
    const f = fixture();
    t.after(f.cleanup);
    f.local('commit', '-am', 'Baseline');
    f.local('mv', 'tracked', 'renamed');
    const renamed = (await f.git.status()).filter(e => e.index === 'R');
    assert.equal(renamed.length, 1);
    await setReviewInclusion(f.git, renamed, false);
    assert.equal(f.local('diff', '--cached', '--name-only'), '');
    assert.equal(fs.readFileSync(path.join(f.root, 'renamed'), 'utf8'), 'staged\nunstaged\n');
});

test('including a deletion never adds untracked files in a replacement directory', async t => {
    const f = fixture();
    t.after(f.cleanup);
    f.local('commit', '-am', 'Baseline');
    const target = path.join(f.root, 'tracked');
    fs.unlinkSync(target);
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'private'), 'untracked');
    await setReviewInclusion(f.git, (await f.git.status()).filter(e => !e.untracked), true);
    assert.equal(f.local('diff', '--cached', '--name-status'), 'D\ttracked');
    assert.equal(f.local('ls-files', 'tracked/private'), '');
});
