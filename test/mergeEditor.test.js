'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MergeTool } = require('../dist/lib/mergetool');
const test = require('node:test');
const { fixture } = require('./fixture');
const { merge3 } = require('../dist/lib/diff3');
const { mergeSession } = require('../dist/media/merge');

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
    assert.equal(s.changes.filter(c => !s.resolved(c)).length, 2);
    assert.deepEqual(result(s), ['header', 'middle', 'footer']);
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
async function mergeFixture(t, versions = ['base\r\n', 'left\r\n', 'right\r\n'], name = 'picked[ab].txt') {
    const f = fixture();
    t.after(f.cleanup);
    const full = path.join(f.root, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const records = [];
    for (const [i, text] of versions.entries()) {
        if (text === null) continue;
        const blob = await f.git.run(['hash-object', '-w', '--stdin'], { input: text });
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
            showWarningMessage() { host.prompts++; host.onPrompt?.(); return host.reply; },
            showTextDocument(file) { host.opened = file; },
            createWebviewPanel: () => ({
                webview: { asWebviewUri: f => f, onDidReceiveMessage() {}, postMessage: m => host.messages.push(m) },
                onDidDispose(fn) { this.cleanup = fn; },
                reveal() { host.revealed = true; },
                dispose() { host.closed = true; this.cleanup(); },
            }),
        },
    };
    const [file] = await f.git.conflicts();
    const open = () => MergeTool.show({ extensionUri: f.dir }, f.git, file, () => { host.done = true; }, vscode);
    t.after(() => MergeTool.open.get(full)?.panel.dispose());
    const send = m => MergeTool.open.get(full).onMessage(m);
    return { f, host, full, name, open, send };
}

async function openMerge(t, versions) {
    const editor = await mergeFixture(t, versions);
    await editor.open();
    return editor;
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

test('Apply retains the chosen whole side exactly, including missing final newline and mixed endings', async t => {
    const text = 'right\nsecond\r\nlast';
    const { f, full, name, send } = await openMerge(t, ['base\r\n', 'left\r\n', text]);
    await send({ type: 'apply', lines: ['right', 'second', 'last'], unresolved: 0 });
    assert.equal(fs.readFileSync(full, 'utf8'), text);
    assert.equal(await f.git.run(['show', ':' + name]), text);
});

test('reject invalid results and files that became links before any merge writes', async t => {
    const { host, full, send } = await openMerge(t);
    const apply = { type: 'apply', lines: ['merged'], unresolved: 0 };
    for (const lines of [null, ['line', null], ['binary\0text'], ['part\nnext']]) {
        await assert.rejects(send({ ...apply, lines }), /Invalid merge result/);
    }
    const sibling = full + '.link';
    fs.linkSync(full, sibling);
    await assert.rejects(send(apply), /link/i);
    assert.equal(fs.readFileSync(sibling, 'utf8'), 'unresolved');
    assert.equal(host.done || host.closed, false);
});

test('a failed index write preserves the original and allows a safe retry', async t => {
    const { f, full, host, send } = await openMerge(t);
    const apply = { type: 'apply', lines: ['accepted'], unresolved: 0 };
    const lock = path.join(f.root, '.git', 'index.lock');
    fs.writeFileSync(lock, '', { flag: 'wx' });
    await assert.rejects(send(apply), /index\.lock/);
    assert.equal(fs.readFileSync(full, 'utf8'), 'unresolved');
    assert.equal(host.closed, false);
    assert.deepEqual(host.messages.at(-1), { type: 'resume' });
    fs.unlinkSync(lock);
    await send(apply);
    assert.equal(fs.readFileSync(full, 'utf8'), 'accepted\r\n');
    assert.equal(host.done, true);
});

test('binary conflict prompts recheck unsaved buffers and worktree contents after confirmation', async t => {
    const { f, full, host, open } = await mergeFixture(t, ['base', 'left\0binary', 'right\0binary']);
    await open();
    assert.equal(host.prompts, 1);
    assert.equal(host.done, false);
    host.reply = 'Accept Theirs';
    host.onPrompt = () => host.documents.push({ isDirty: true, uri: { scheme: 'file', fsPath: full } });
    await assert.rejects(open(), /unsaved/);
    host.documents.pop();
    host.onPrompt = () => fs.writeFileSync(full, 'new changes');
    await assert.rejects(open(), /changed/);
    assert.equal(fs.readFileSync(full, 'utf8'), 'new changes');
    assert.equal(host.done, false);
    assert.equal((await f.git.conflicts()).length, 1);
    host.onPrompt = undefined;
    await open();
    assert.equal(fs.readFileSync(full, 'utf8'), 'right\0binary');
    assert.equal(host.done, true);
    assert.equal((await f.git.conflicts()).length, 0);
});

test('modify/delete cannot delete a file already resolved by another process during the prompt', async t => {
    const { f, full, host, name, open } = await mergeFixture(t, ['base', null, 'changed']);
    host.reply = 'Delete File';
    host.onPrompt = () => f.local('--literal-pathspecs', 'add', '--', name);
    await assert.rejects(open(), /changed/);
    assert.equal(host.done, false);
    assert.equal(fs.readFileSync(full, 'utf8'), 'unresolved');
    assert.equal(f.local('show', ':' + name), 'unresolved');
});

test('modify/delete can retain the modified path when the other side deleted it', async t => {
    const { f, full, host, name, open } = await mergeFixture(t, ['base', 'changed', null]);
    host.reply = 'Keep Modified File';
    await open();
    assert.equal(host.done, true);
    assert.equal(fs.readFileSync(full, 'utf8'), 'changed');
    assert.equal(f.local('show', ':' + name), 'changed');
    assert.equal((await f.git.conflicts()).length, 0);
});

test('reopening reuses a panel, replacing manual edits needs consent and duplicate Apply cannot race', async t => {
    const { host, open, send, full } = await openMerge(t);
    await open();
    assert.equal(host.revealed, true);
    await send({ type: 'ready' });
    assert.equal(host.messages.at(-1).type, 'init');
    await send({ type: 'replaceEdit' });
    assert.deepEqual(host.messages.at(-1), { type: 'resume', replace: false });
    host.reply = 'Replace';
    await send({ type: 'replaceEdit' });
    assert.deepEqual(host.messages.at(-1), { type: 'resume', replace: true });
    const first = send({ type: 'apply', lines: ['first'], unresolved: 0 });
    await send({ type: 'apply', lines: ['second'], unresolved: 0 });
    await first;
    assert.equal(fs.readFileSync(full, 'utf8'), 'first\r\n');
});

test('Apply refuses a dirty document opened via a workspace alias and succeeds after saving', async t => {
    const { f, host, full, name, send } = await openMerge(t);
    const alias = path.join(f.dir, 'workspace-alias');
    fs.symlinkSync(f.root, alias, 'junction');
    const doc = { isDirty: true, uri: { scheme: 'file', fsPath: path.join(alias, name) } };
    host.documents.push(doc);
    const apply = { type: 'apply', lines: ['merged'], unresolved: 0 };
    await assert.rejects(send(apply), { code: 'DIRTY_EDITOR' });
    assert.equal(fs.readFileSync(full, 'utf8'), 'unresolved');
    assert.equal((await f.git.conflicts()).length, 1);
    assert.deepEqual(host.messages.at(-1), { type: 'resume' });
    doc.isDirty = false;
    await send(apply);
    assert.equal(host.done, true);
    assert.equal((await f.git.conflicts()).length, 0);
});

function redirectParent(f, full) {
    const outside = path.join(f.dir, 'displaced');
    fs.renameSync(path.dirname(full), outside);
    fs.symlinkSync(outside, path.dirname(full), 'junction');
    return path.join(outside, path.basename(full));
}

test('a symlink replacing a parent of a conflict blocks opening and applying a merge', async t => {
    const { f, full, host, open, send } = await mergeFixture(t, undefined, 'nested/conflict');
    await open();
    const run = f.git.run.bind(f.git);
    let outside;
    t.mock.method(f.git, 'run', async (args, opts) => {
        const result = await run(args, opts);
        if (!outside && args.includes('ls-files')) outside = redirectParent(f, full);
        return result;
    });
    await assert.rejects(send({ type: 'apply', lines: ['merged'], unresolved: 0 }), /parent/);
    await send({ type: 'cancel', dirty: false });
    await assert.rejects(open(), /parent|symbolic link/);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'unresolved');
    assert.equal((await f.git.conflicts()).length, 1);
    assert.equal(host.done, false);
});

test('failed staging cannot restore the original into a redirected parent directory', async t => {
    const { f, full, host, open, send } = await mergeFixture(t, undefined, 'nested/conflict');
    await open();
    let outside;
    const run = f.git.run.bind(f.git);
    t.mock.method(f.git, 'run', async (args, opts) => {
        if (args.includes('add')) {
            outside = redirectParent(f, full);
            throw new Error('Staging failed');
        }
        return run(args, opts);
    });
    await assert.rejects(send({ type: 'apply', lines: ['merged'], unresolved: 0 }), /parent|Staging failed/);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'merged\r\n');
    assert.equal((await f.git.conflicts()).length, 1);
    assert.equal(host.done, false);
});

for (const incoming of ['changed', 'changed\r\n']) {
    test('line-ending-only conflicts require an explicit choice and retain ' + JSON.stringify(incoming), async t => {
        const { f, host, full, name, open } = await mergeFixture(t, ['old\n', 'changed\n', incoming]);
        await open();
        assert.equal(host.prompts, 1);
        assert.equal(fs.readFileSync(full, 'utf8'), 'unresolved');
        assert.equal((await f.git.conflicts()).length, 1);
        host.reply = 'Accept Theirs';
        await open();
        assert.equal(fs.readFileSync(full, 'utf8'), incoming);
        assert.equal(await f.git.run(['show', ':' + name]), incoming);
        assert.equal(host.done, true);
    });
}
