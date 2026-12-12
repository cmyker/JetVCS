'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fixture } = require('./fixture');

test('fixture Git never writes an inherited index or uses a developer identity', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'index sentinel '));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const inherited = path.join(dir, 'index');
    process.env.GIT_INDEX_FILE = inherited;
    process.env.GIT_AUTHOR_EMAIL = 'outside@example.invalid';
    const f = fixture();
    t.after(f.cleanup);
    assert.equal(fs.existsSync(inherited), false);
    assert.equal(f.local('log', '-1', '--format=%ae'), 'test@example.invalid');
    assert.equal(f.local('show', ':tracked'), 'staged');
});
