'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./fixture');
const { commitMessages } = require('../dist/lib/commitMessages');

test('reads only selected messages in one Git call, preserving order and multiline bodies', async t => {
    const f = fixture();
    t.after(f.cleanup);
    const before = f.editorState();
    const commit = (parent, message) => f.local('commit-tree', 'HEAD^{tree}', '-p', parent, '-m', message);
    const body = 'Résumé\n\n  indented\n\nA record separator: \x1e\nSigned-off-by: Dev';
    const first = commit(f.original, body);
    const skipped = commit(first, 'Not selected');
    const last = commit(skipped, 'Subject only');
    const empty = commit(last, '');
    const selected = [empty, last, first];
    const run = t.mock.method(f.git, 'run');
    assert.deepEqual(await commitMessages(f.git, selected), [
        { hash: empty, body: '' }, { hash: last, body: 'Subject only' }, { hash: first, body }
    ]);
    assert.equal(run.mock.callCount(), 1);
    assert.equal(run.mock.calls[0].arguments[1].input, selected.join('\n') + '\n');
    assert.deepEqual(f.editorState(), before);
});

test('rejects invalid IDs before spawning Git and never falls back to HEAD', async () => {
    assert.deepEqual(await commitMessages(null, []), []);
    for (const invalid of [null, 'HEAD', ['HEAD'], ['abc1234'], ['--all'], [null], ['a'.repeat(40) + '\n--all']])
        await assert.rejects(commitMessages(null, invalid), /full commit IDs/);
});

test('handles SHA-256 IDs and refuses unrelated output', async () => {
    const hash = 'a'.repeat(64);
    const git = { run: async () => hash + '\0Hello\n\0' };
    assert.deepEqual(await commitMessages(git, [hash]), [{ hash, body: 'Hello' }]);
    await assert.rejects(commitMessages(git, ['b'.repeat(64)]), /unavailable/);
});
