'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fixture } = require('./fixture');
const { runnerFlags, readDebugPort } = require('./run-vscode');

test('only the disposable Linux Actions editor uses the test-electron sandbox flags', () => {
    const hosted = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };
    assert.deepEqual(runnerFlags('linux', hosted), ['--no-sandbox', '--disable-gpu-sandbox']);
    assert.deepEqual(runnerFlags('linux', {}), []);
    assert.deepEqual(runnerFlags('linux', { ...hosted, RUNNER_ENVIRONMENT: 'self-hosted' }), []);
    assert.deepEqual(runnerFlags('darwin', hosted), []);
    assert.deepEqual(runnerFlags('win32', hosted), []);
});

test('editor startup waits for a port and surfaces early process failures', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor port '));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const portFile = path.join(dir, 'DevToolsActivePort');
    const child = { exitCode: null, signalCode: null };
    assert.equal(readDebugPort(child, portFile), undefined);
    assert.throws(() => readDebugPort({ ...child, exitCode: 1 }, portFile), /exit code 1/);
    assert.throws(() => readDebugPort({ ...child, signalCode: 'SIGABRT' }, portFile), /SIGABRT/);
    fs.writeFileSync(portFile, '');
    assert.equal(readDebugPort(child, portFile), undefined);
    fs.writeFileSync(portFile, '43210\r\n/devtools/browser/test');
    assert.equal(readDebugPort(child, portFile), 43210);
});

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
