'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { runInThisContext } = require('node:vm');
const test = require('node:test');
const { fixture } = require('./fixture');
const { merge3 } = require('../lib/diff3');
const { mergeSession } = require('../media/merge');

const result = session => session.chunks.flatMap(c => c.lines);

test('conflict decisions are reversible and accepting both always uses left then right', () => {
    const s = mergeSession(merge3(['old'], ['left'], ['right']));
    const [block] = s.changes;
    assert.equal(s.dirty(), false);
    s.applyPending(true, 'r');
    assert.equal(s.resolved(block), false);
    assert.equal(s.dirty(), true);
    assert.deepEqual(result(s), ['right']);
    s.applyPending(true, 'l');
    assert.equal(s.resolved(block), true);
    assert.deepEqual(result(s), ['left', 'right']);
    s.decide(block, 'l', 'pending');
    assert.deepEqual(result(s), ['right']);
    s.decide(block, 'r', 'pending');
    assert.equal(s.dirty(), false);
    assert.deepEqual(result(s), ['old']);
    s.decide(block, 'l', 'ignored');
    s.decide(block, 'r', 'ignored');
    assert.equal(s.resolved(block), true);
    assert.equal(s.dirty(), true);
    assert.deepEqual(result(s), ['old']);
});

test('auto-accept independent and identical edits once, and retain manual edits during bulk choices', () => {
    const s = mergeSession(merge3(
        ['a', '-', 'b', '-', 'c', '-', 'd'],
        ['A', '-', 'b', '-', 'C', '-', 'left'],
        ['a', '-', 'B', '-', 'C', '-', 'right']));
    const [ours, theirs, both, conflict] = s.changes;
    assert.deepEqual(result(s), ['A', '-', 'B', '-', 'C', '-', 'd']);
    assert.deepEqual(s.changes.map(s.resolved), [true, true, true, false]);
    assert.equal(s.dirty(), false);
    s.decide(ours, 'l', 'pending');
    s.decide(theirs, 'r', 'pending');
    s.decide(both, 'l', 'pending');
    assert.deepEqual(result(s), ['a', '-', 'b', '-', 'c', '-', 'd']);
    s.applyPending(false, 'all');
    assert.equal(s.dirty(), false);
    s.edit(conflict, 'manual');
    s.applyPending(true, 'l');
    s.applyPending(true, 'r');
    assert.equal(s.resolved(conflict), false);
    s.decide(conflict, 'l', 'ignored');
    s.decide(conflict, 'r', 'ignored');
    assert.deepEqual(result(s), ['A', '-', 'B', '-', 'C', '-', 'manual']);
    s.edit(s.chunks[1], 'edited stable text');
    assert.deepEqual(s.chunks[1].original, ['-']);
});

test('independent insertions share context once and a chosen deletion remains empty', () => {
    const s = mergeSession(merge3([], ['header', 'a', 'middle', 'b', 'footer'], ['header', 'A', 'middle', 'B', 'footer']));
    assert.equal(s.changes.length, 2);
    s.applyPending(true, 'l');
    s.applyPending(true, 'r');
    assert.deepEqual(result(s), ['header', 'a', 'A', 'middle', 'b', 'B', 'footer']);
    const del = mergeSession(merge3(['old'], [], ['changed']));
    del.decide(del.changes[0], 'l', 'applied');
    del.decide(del.changes[0], 'r', 'ignored');
    assert.deepEqual(result(del), []);
});

test('aligned shared replacements are independent of neighboring conflicts and preserve the base', () => {
    const original = ['old', 'old middle', 'old end'];
    const s = mergeSession(merge3(original, ['a', 'shared', 'b'], ['A', 'shared', 'B']));
    assert.deepEqual(s.changes.map(c => c.kind), ['conflict', 'both', 'conflict']);
    s.applyPending(true, 'r');
    s.applyPending(true, 'l');
    assert.deepEqual(result(s), ['a', 'A', 'shared', 'b', 'B']);
    for (const c of s.changes) {
        s.decide(c, 'l', 'pending');
        s.decide(c, 'r', 'pending');
    }
    assert.deepEqual(result(s), original);
});

// Inject a tiny VS Code host for the panel lifecycle. All Git operations are real.
async function openMerge(t) {
    const f = fixture();
    t.after(f.cleanup);
    const name = 'picked[ab].txt';
    const full = path.join(f.root, name);
    const records = [];
    for (const [i, text] of ['base', 'left', 'right'].entries()) {
        const blob = await f.git.run(['hash-object', '-w', '--stdin'], { input: text + '\r\n' });
        records.push('100644 ' + blob.trim() + ' ' + (i + 1) + '\t' + name + '\n');
    }
    await f.git.run(['update-index', '--index-info'], { input: records.join('') });
    fs.writeFileSync(full, 'unresolved');
    fs.writeFileSync(path.join(f.root, 'pickeda.txt'), 'unrelated');
    const host = { messages: [], prompts: 0, closed: false, done: false, documents: [] };
    const vscode = {
        Uri: { joinPath: path.join, file: path => path },
        ViewColumn: { Active: 1 },
        workspace: { textDocuments: host.documents },
        window: {
            showWarningMessage() { host.prompts++; return host.reply; },
            showTextDocument(file) { host.opened = file; },
            createWebviewPanel: () => ({
                webview: { asWebviewUri: f => f, onDidReceiveMessage() {}, postMessage: m => host.messages.push(m) },
                onDidDispose(fn) { this.cleanup = fn; },
                dispose() { host.closed = true; this.cleanup(); },
            }),
        },
    };
    const source = require.resolve('../lib/mergetool');
    const exports = {};
    const load = createRequire(source);
    runInThisContext('(function (exports, require) {' + fs.readFileSync(source, 'utf8') + '\n})')
        (exports, id => id === 'vscode' ? vscode : load(id));
    const { MergeTool } = exports;
    const [file] = await f.git.conflicts();
    await MergeTool.show({ extensionUri: f.dir }, f.git, file, () => { host.done = true; });
    const tool = MergeTool.open.get(full);
    return { f, host, full, name, send: m => tool.onMessage(m) };
}

test('Cancel requires confirmation for a dirty result and leaves the conflict intact', async t => {
    const { f, host, full, send } = await openMerge(t);
    await send({ type: 'cancel', dirty: true });
    assert.equal(host.closed, false);
    assert.equal(host.messages.at(-1).type, 'resume');
    host.reply = 'Discard';
    await send({ type: 'cancel', dirty: true });
    assert.equal(host.prompts, 2);
    assert.equal(host.closed, true);
    assert.equal(host.done, false);
    assert.equal(fs.readFileSync(full, 'utf8'), 'unresolved');
    assert.equal((await f.git.conflicts()).length, 1);
});

test('Apply stages just the resolved path, retains CRLF and opens the result', async t => {
    const { f, host, full, name, send } = await openMerge(t);
    const apply = { type: 'apply', lines: ['first', 'second'], unresolved: 0 };
    await assert.rejects(send({ ...apply, unresolved: 1 }), /Resolve every change/);
    assert.equal(fs.readFileSync(full, 'utf8'), 'unresolved');
    await send(apply);
    assert.equal(fs.readFileSync(full, 'utf8'), 'first\r\nsecond\r\n');
    assert.equal(await f.git.run(['show', ':' + name]), 'first\r\nsecond\r\n');
    assert.equal(f.local('ls-files', 'pickeda.txt'), '');
    assert.equal(host.closed && host.done, true);
    assert.equal(host.opened, full);
});

test('Apply refuses dirty editors, external edits and conflicts resolved elsewhere', async t => {
    const { f, host, full, name, send } = await openMerge(t);
    const apply = { type: 'apply', lines: ['overwrite'], unresolved: 0 };
    host.documents.push({ isDirty: true, uri: { scheme: 'file', fsPath: full } });
    await assert.rejects(send(apply), /unsaved/);
    host.documents.pop();
    fs.writeFileSync(full, 'new changes');
    await assert.rejects(send(apply), /changed/);
    assert.equal(fs.readFileSync(full, 'utf8'), 'new changes');
    fs.writeFileSync(full, 'unresolved');
    f.local('--literal-pathspecs', 'add', '--', name);
    await assert.rejects(send(apply), /changed/);
    assert.equal(fs.readFileSync(full, 'utf8'), 'unresolved');
    assert.equal(host.closed || host.done, false);
    await send({ type: 'cancel', dirty: false });
    assert.equal(host.prompts, 0);
    assert.equal(host.closed, true);
});
