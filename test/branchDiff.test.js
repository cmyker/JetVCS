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
