'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('./fixture');
const { commitRangeFiles } = require('../dist/lib/commitRange');

function setup(t) {
    const f = fixture();
    const before = f.editorState();
    const index = () => fs.readFileSync(path.join(f.root, '.git', 'index'));
    const bytes = index();
    t.after(() => {
        try {
            assert.deepEqual(index(), bytes);
            assert.deepEqual(f.editorState(), before);
        } finally { f.cleanup(); }
    });

    // Build disconnected history without checking it out or staging anything.
    f.commit = async (files, ...parents) => {
        let input = '';
        for (const [file, text] of Object.entries(files)) {
            const blob = await f.git.run(['hash-object', '-w', '--stdin'], { input: text });
            input += '100644 blob ' + blob.trim() + '\t' + file + '\0';
        }
        const tree = (await f.git.run(['mktree', '-z'], { input })).trim();
        return f.local('commit-tree', tree, ...parents.flatMap(p => ['-p', p]), '-m', 'test');
    };
    return f;
}

test('combines a real parent chain in any selection order and reports only net changes', async t => {
    const f = setup(t);
    const base = await f.commit({ tracked: 'before', obsolete: 'gone', edited: 'before edit' });
    const first = await f.commit({ moved: 'before', edited: 'before edit', transient: 'new' }, base);
    const tip = await f.commit({ 'new\nname\t': 'before', edited: 'after edit' }, first);
    const files = await commitRangeFiles(f.git, [first, tip, first]);
    assert.deepEqual(files, [
        { hash: tip, parent: base, status: 'M', path: 'edited' },
        { hash: tip, parent: base, status: 'R', oldPath: 'tracked', path: 'new\nname\t' },
        { hash: tip, parent: base, status: 'D', path: 'obsolete' }
    ]);
    const reverted = await f.commit({ tracked: 'before', obsolete: 'gone', edited: 'before edit' }, tip);
    assert.deepEqual(await commitRangeFiles(f.git, [reverted, tip, first]), []);
});

test('a range containing the root compares its final snapshot against an empty tree', async t => {
    const f = setup(t);
    const next = await f.commit({ tracked: 'new content', added: '' }, f.original);
    assert.deepEqual(await commitRangeFiles(f.git, [next, f.original]), [
        { hash: next, parent: 'EMPTY', status: 'A', path: 'added' },
        { hash: next, parent: 'EMPTY', status: 'A', path: 'tracked' }
    ]);
});

test('keeps skipped changes out of both the file list and the diff for a repeated path', async t => {
    const f = setup(t);
    const first = await f.commit({ tracked: 'first' }, f.original);
    const hidden = await f.commit({ tracked: 'skipped', other: 'hidden' }, first);
    const last = await f.commit({ tracked: 'last', other: 'hidden' }, hidden);
    const files = await commitRangeFiles(f.git, [last, first]);
    assert.deepEqual(files, [
        { hash: last, parent: hidden, status: 'M', path: 'tracked' },
        { hash: first, parent: f.original, status: 'M', path: 'tracked' }
    ]);
    assert.equal(await f.git.show(files[0].parent, files[0].path), 'skipped');
    assert.equal(await f.git.show(files[1].hash, files[1].path), 'first');
});

test('uses the first parent for merges and keeps a fork separate from both branches', async t => {
    const f = setup(t);
    const left = await f.commit({ tracked: 'left' }, f.original);
    const right = await f.commit({ tracked: 'right' }, f.original);
    const merge = await f.commit({ tracked: 'resolved' }, left, right);
    assert.deepEqual(await commitRangeFiles(f.git, [merge, right]), [
        { hash: merge, parent: left, status: 'M', path: 'tracked' },
        { hash: right, parent: f.original, status: 'M', path: 'tracked' }
    ]);
    assert.deepEqual(await commitRangeFiles(f.git, [merge, right, left, f.original]), [
        { hash: merge, parent: f.original, status: 'M', path: 'tracked' },
        { hash: right, parent: f.original, status: 'M', path: 'tracked' },
        { hash: f.original, parent: 'EMPTY', status: 'A', path: 'tracked' }
    ]);
});

test('batches disconnected commits, including empty diffs, in a fixed number of Git calls', async t => {
    const f = setup(t);
    const tree = f.local('rev-parse', 'HEAD^{tree}');
    const edited = f.local('rev-parse', (await f.commit({ tracked: 'edited' })) + '^{tree}');
    const hashes = Array.from({ length: 10 }, (_, i) =>
        f.local('commit-tree', i % 2 ? tree : edited, '-p', f.original, '-m', String(i)));
    const calls = [];
    const git = { run(args, opts) { calls.push(args[0]); return f.git.run(args, opts); } };
    const files = await commitRangeFiles(git, hashes);
    assert.deepEqual(files.map(f => f.hash), hashes.filter((_, i) => i % 2 === 0));
    assert.ok(calls.length <= 4);
});

test('empty or invalid selections never pass revision expressions to Git', async () => {
    const git = { run() { assert.fail('Unexpected Git call'); } };
    assert.deepEqual(await commitRangeFiles(git, []), []);
    for (const selection of [null, ['HEAD'], ['--all'], ['a'.repeat(40) + '\n--all']])
        await assert.rejects(commitRangeFiles(git, selection), /full commit IDs/);
});
