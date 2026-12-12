'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const { checkPackage } = require('../scripts/check-vsix.cjs');

test('packaging refuses missing runtime files, unexpected development files and stale content', async () => {
    const zip = new JSZip();
    const expected = new Map([['extension/dist/lib/extension.js', Buffer.from('new')]]);
    await assert.rejects(checkPackage(zip, expected), /Missing.*extension\.js/);
    zip.file('extension/dist/lib/extension.js', 'old');
    await assert.rejects(checkPackage(zip, expected), /Stale.*extension\.js/);
    zip.file('extension/dist/lib/extension.js', 'new');
    await checkPackage(zip, expected);
    zip.file('extension/.claude/settings.json', '{}');
    await assert.rejects(checkPackage(zip, expected), /Unexpected.*settings\.json/);
});

test('the extension entry point and classic webview scripts load from the TypeScript build', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const pkg = require('../package.json');
    assert.equal(pkg.main, './dist/lib/extension.js');
    assert.ok(fs.existsSync(path.resolve(__dirname, '..', pkg.main)));
    const scripts = ['logFilters', 'draft', 'commitReview', 'main', 'merge'];
    for (const name of scripts) {
        const file = path.resolve(__dirname, '../dist/media', name + '.js');
        const js = fs.readFileSync(file, 'utf8');
        assert.doesNotThrow(() => new vm.Script(js, { filename: file }));
        assert.doesNotMatch(js, /Object\.defineProperty\(exports,|\brequire\(/);
    }
});
