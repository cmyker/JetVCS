'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('./fixture');
const vscode = require('./vscode');
const { RevFileSystem } = require('../dist/lib/provider');

Object.assign(vscode, {
    EventEmitter: class {},
    Disposable: class {},
    FileType: { File: 1 },
    FilePermission: { Readonly: 1 },
    FileSystemError: {
        NoPermissions: () => new Error('read-only'),
        FileNotFound: () => new Error('missing revision')
    }
});

function uri(root, file, fields) {
    return { path: '/' + file, query: JSON.stringify({ root, ...fields }),
        toString() { return this.path + '?' + this.query; } };
}

test('reopened HEAD and index diffs follow Git, immutable revisions retain the old bytes', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const revisions = new RevFileSystem();
    const [head, index, fixed] = ['HEAD', '', f.original].map(ref => uri(f.root, 'tracked', { ref }));
    assert.equal(String(await revisions.readFile(head)), 'original\n');
    assert.equal(String(await revisions.readFile(index)), 'staged\n');
    assert.equal(String(await revisions.readFile(fixed)), 'original\n');
    f.local('commit', '-m', 'Advance HEAD');
    f.local('add', 'tracked');
    assert.equal(String(await revisions.readFile(head)), 'staged\n');
    assert.equal(String(await revisions.readFile(index)), 'staged\nunstaged\n');
    assert.equal(String(await revisions.readFile(fixed)), 'original\n');
});

test('binary blobs, empty sides and stat preserve exact bytes and read-only metadata', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const revisions = new RevFileSystem();
    const blob = f.local('hash-object', '-w', 'untracked');
    const binary = uri(f.root, 'untracked', { blob });
    assert.deepEqual(await revisions.readFile(binary), fs.readFileSync(path.join(f.root, 'untracked')));
    assert.deepEqual(await revisions.stat(binary), { type: 1, size: 3, ctime: 0, mtime: 0, permissions: 1 });
    assert.equal((await revisions.readFile(uri(f.root, 'absent', { ref: 'EMPTY' }))).length, 0);
    for (const op of ['writeFile', 'delete', 'rename', 'createDirectory']) {
        assert.throws(() => revisions[op](binary), /read-only/);
    }
    assert.deepEqual(revisions.readDirectory(), []);
    assert.ok(revisions.watch() instanceof vscode.Disposable);
});

test('malformed URIs cannot silently display staged content or run Git in an implicit folder', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const revisions = new RevFileSystem();
    for (const request of [
        uri(f.root, 'tracked', {}), uri(f.root, 'tracked', { blob: 'HEAD:tracked' }),
        uri(f.root, '../tracked', { ref: 'HEAD' }), uri(f.root, 'tracked', { ref: '--help' }),
        uri(undefined, 'tracked', { ref: 'EMPTY' }), { query: '{', path: '/tracked' }
    ]) {
        await assert.rejects(revisions.readFile(request), /missing revision/);
    }
});

test('revision cache evicts old files and never retains large binary diffs past its byte budget', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const revisions = new RevFileSystem(12);
    const first = uri(f.root, 'tracked', { ref: f.original });
    const blob = uri(f.root, 'tracked', { blob: f.local('rev-parse', ':tracked') });
    await revisions.readFile(first);
    await revisions.readFile(blob);
    assert.equal(revisions.cache.has(first.toString()), false);
    assert.equal(revisions.cache.has(blob.toString()), true);
    const tiny = new RevFileSystem(1);
    assert.equal(String(await tiny.readFile(first)), 'original\n');
    assert.equal(tiny.cache.size, 0);
});
