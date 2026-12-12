'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const { checkPackage } = require('../scripts/check-vsix.cjs');

test('packaging refuses missing runtime files, unexpected development files and stale content', async () => {
    const zip = new JSZip();
    const expected = new Map([['extension/lib/extension.js', Buffer.from('new')]]);
    await assert.rejects(checkPackage(zip, expected), /Missing.*extension\.js/);
    zip.file('extension/lib/extension.js', 'old');
    await assert.rejects(checkPackage(zip, expected), /Stale.*extension\.js/);
    zip.file('extension/lib/extension.js', 'new');
    await checkPackage(zip, expected);
    zip.file('extension/.claude/settings.json', '{}');
    await assert.rejects(checkPackage(zip, expected), /Unexpected.*settings\.json/);
});
