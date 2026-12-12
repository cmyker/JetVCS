'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('./fixture');
const { reviewPatch, rollbackReviewFile, workingSnapshot, applyReviewHunk, setReviewInclusion } = require('../dist/lib/commitReview');

function open(t) {
    const f = fixture();
    t.after(f.cleanup);
    const file = name => path.join(f.root, name);
    const entries = async name => (await f.git.status()).filter(e => e.path === name);
    async function rollbackRequest(name) {
        const { rollbackToken } = await reviewPatch(f.git, name, false);
        assert.equal(typeof rollbackToken, 'string');
        return { file: name, staged: false, token: rollbackToken, action: 'rollback' };
    }
    return { ...f, file, entries, rollbackRequest };
}

test('whole-file rollback restores only the displayed working change, preserving staged edits', async t => {
    const { git, file, local, rollbackRequest } = open(t);
    const index = local('ls-files', '--stage');
    const request = await rollbackRequest('tracked');
    await rollbackReviewFile(git, request);
    assert.equal(fs.readFileSync(file('tracked'), 'utf8'), 'staged\n');
    assert.equal(local('ls-files', '--stage'), index);
    await assert.rejects(rollbackReviewFile(git, request), /selected change/);
    fs.unlinkSync(file('tracked'));
    await rollbackReviewFile(git, await rollbackRequest('tracked'));
    assert.equal(fs.readFileSync(file('tracked'), 'utf8'), 'staged\n');
    assert.equal(local('ls-files', '--stage'), index);
});

test('rejects a stale rollback when either saved contents or index changes without a status change', async t => {
    const { git, file, local, rollbackRequest } = open(t);
    const request = await rollbackRequest('tracked');
    fs.writeFileSync(file('tracked'), 'staged\nmodified\n');
    await assert.rejects(rollbackReviewFile(git, request), /changed/);
    const fresh = await rollbackRequest('tracked');
    const replacement = (await git.run(['hash-object', '-w', '--stdin'], { input: 'other staged edit' })).trim();
    local('update-index', '--cacheinfo', '100644,' + replacement + ',tracked');
    await assert.rejects(rollbackReviewFile(git, fresh), /changed/);
    assert.equal(fs.readFileSync(file('tracked'), 'utf8'), 'staged\nmodified\n');
    assert.equal(local('show', ':tracked'), 'other staged edit');
});

test('rejects untracked, staged, forged and mismatched rollback requests without touching files', async t => {
    const { git, editorState, rollbackRequest } = open(t);
    const request = await rollbackRequest('tracked');
    const before = editorState();
    for (const change of [{ staged: true }, { staged: null }, { token: undefined }, { file: 'untracked' },
        { file: '../escape' }, { file: 'not here' }, { action: 'exclude' }]) {
        await assert.rejects(rollbackReviewFile(git, { ...request, ...change }));
    }
    assert.deepEqual(editorState(), before);
});

test('rollback refuses a replacement directory even if its only file is ignored', async t => {
    const { git, file, local, rollbackRequest } = open(t);
    fs.unlinkSync(file('tracked'));
    const request = await rollbackRequest('tracked');
    fs.mkdirSync(file('tracked'));
    fs.writeFileSync(file('tracked/private'), 'keep this');
    fs.appendFileSync(file('.git/info/exclude'), '\ntracked/private\n');
    await assert.rejects(rollbackReviewFile(git, request), /directory/);
    assert.equal(fs.readFileSync(file('tracked/private'), 'utf8'), 'keep this');
    assert.equal(local('show', ':tracked'), 'staged');
});

test('snapshot rejects traversal, nested file obstructions and parents that are symbolic links', async t => {
    const { git, file } = open(t);
    for (const name of ['', '.', '..', 'a/../b', 'a//b', './file', '/absolute', 'x\0y', 'tracked/file'])
        await assert.rejects(workingSnapshot(git, name));
    assert.equal(await workingSnapshot(git, 'absent/file'), 'missing');
    if (process.platform !== 'win32') {
        fs.symlinkSync('..', file('link'));
        await assert.rejects(workingSnapshot(git, 'link/outside'), /parent/);
        assert.notEqual(await workingSnapshot(git, 'link'), 'missing');
    }
});

test('whole-file rollback supports oversized and binary edits, even without text hunks', async t => {
    const { git, file, rollbackRequest } = open(t);
    for (const content of [Buffer.from([0, 1, 0, 2]), 'z'.repeat(540000)]) {
        fs.writeFileSync(file('tracked'), content);
        const request = await rollbackRequest('tracked');
        await rollbackReviewFile(git, request);
        assert.equal(fs.readFileSync(file('tracked'), 'utf8'), 'staged\n');
    }
});

test('a filtered mixed selection cannot include hidden descendants or a parent deletion', async t => {
    const { git, file, local, entries } = open(t);
    fs.unlinkSync(file('tracked'));
    fs.mkdirSync(file('tracked'));
    fs.writeFileSync(file('tracked/private'), 'private');
    const before = local('ls-files', '--stage');
    const snapshots = [...await entries('tracked'), ...await entries('untracked')];
    await assert.rejects(setReviewInclusion(git, snapshots, true), /selection/);
    await assert.rejects(setReviewInclusion(git, await entries('tracked/private'), true), /selection/);
    assert.equal(local('ls-files', '--stage'), before);
    await setReviewInclusion(git, await entries('tracked'), true);
    await setReviewInclusion(git, await entries('tracked/private'), true);
    assert.equal(local('show', ':tracked/private'), 'private');
    await setReviewInclusion(git, await entries('tracked/private'), false);
    assert.equal(local('diff', '--cached', '--name-status'), 'D\ttracked');
});

test('unstaging a rename cannot silently unstage files below its original path', async t => {
    const { git, file, local, entries } = open(t);
    local('commit', '-am', 'Baseline');
    local('mv', 'tracked', 'renamed');
    fs.mkdirSync(file('tracked'));
    fs.writeFileSync(file('tracked/kept'), 'another staged change');
    local('add', 'tracked/kept');
    const before = local('ls-files', '--stage');
    await assert.rejects(setReviewInclusion(git, await entries('renamed'), false), /selection/);
    assert.equal(local('ls-files', '--stage'), before);
    await setReviewInclusion(git, (await git.status()).filter(e => e.index !== '.'), false);
    assert.equal(local('diff', '--cached', '--name-only'), '');
    assert.equal(fs.readFileSync(file('tracked/kept'), 'utf8'), 'another staged change');
});

test('clearing an index on an unborn branch preserves new files and other staged paths', async t => {
    const { local, file, git, entries } = open(t);
    local('switch', '--orphan', 'unborn', '--discard-changes');
    fs.writeFileSync(file('first'), 'first');
    fs.writeFileSync(file('second'), 'second');
    local('add', 'first', 'second');
    await setReviewInclusion(git, await entries('first'), false);
    assert.equal(local('ls-files'), 'second');
    assert.equal(fs.readFileSync(file('first'), 'utf8'), 'first');
});

test('hunk actions reject invalid sides and stale content, and preserve CRLF without a final newline', async t => {
    const { file, git, local } = open(t);
    local('config', 'core.autocrlf', 'false');
    fs.writeFileSync(file('tracked'), 'one\r\ntwo');
    local('add', 'tracked');
    fs.writeFileSync(file('tracked'), 'one\r\nnew');
    const preview = await reviewPatch(git, 'tracked', false);
    const request = { file: 'tracked', staged: false, token: preview.token, index: 0, action: 'rollback' };
    for (const change of [{ index: -1 }, { index: '0' }, { staged: true }, { staged: null }, { action: 'exclude' }])
        await assert.rejects(applyReviewHunk(git, { ...request, ...change }));
    fs.writeFileSync(file('tracked'), 'one\r\nmore');
    await assert.rejects(applyReviewHunk(git, request), /diff has changed/);
    await applyReviewHunk(git, { ...request, token: (await reviewPatch(git, 'tracked', false)).token });
    assert.equal(fs.readFileSync(file('tracked'), 'utf8'), 'one\r\ntwo');
    assert.equal(await git.run(['show', ':tracked']), 'one\r\ntwo');
});

for (const action of ['include', 'exclude', 'rollback']) {
    for (const insertion of [true, false]) {
        test(action + ' targets the selected repeated block after an earlier ' + (insertion ? 'insertion' : 'deletion'), async t => {
            const { file, git, local } = open(t);
            // Each section is ten lines long. The first hunk shifts the second by exactly
            // one section, so applying at the wrong offset still matches all the context.
            const section = (name, value) => ['section ' + name, 'alpha', 'beta', 'gamma', value,
                'delta', 'epsilon', 'zeta', 'kappa', 'end'];
            const text = (header, value) => [
                ...(header ? section('header', 'other') : []),
                ...section('A', insertion ? 'on' : 'off'),
                ...section('B', value),
                ...section('C', insertion ? 'off' : 'on')
            ].join('\n') + '\n';
            const original = text(!insertion, 'off');
            const edited = text(insertion, 'on');
            const staged = action === 'exclude';
            fs.writeFileSync(file('tracked'), original);
            local('commit', '-am', 'Repeated sections');
            fs.writeFileSync(file('tracked'), edited);
            if (staged) local('add', 'tracked');
            const preview = await reviewPatch(git, 'tracked', staged);
            assert.equal(preview.hunks.length, 2);
            await applyReviewHunk(git, { action, file: 'tracked', staged, token: preview.token, index: 1 });
            const expectedIndex = action === 'include' ? text(!insertion, 'on') : staged ? text(insertion, 'off') : original;
            assert.equal(await git.run(['show', ':tracked']), expectedIndex);
            assert.equal(fs.readFileSync(file('tracked'), 'utf8'), action === 'rollback' ? text(insertion, 'off') : edited);
        });
    }
}

test('embedded carriage returns and Unicode separators cannot split a real hunk into fake ones', async t => {
    const { git, file } = open(t);
    const text = 'before\r@@ -1,2 +3 @@ first\u2028@@ -1 +2 @@ second\u2029diff --git data\nafter\n';
    fs.writeFileSync(file('tracked'), text);
    const preview = await reviewPatch(git, 'tracked', false);
    assert.equal(preview.hunks.length, 1);
    assert.equal(preview.partial, true);
    await applyReviewHunk(git, { action: 'include', file: 'tracked', staged: false, token: preview.token, index: 0 });
    assert.equal(await git.run(['show', ':tracked']), text);
});

test('rejects stale mode-only changes even when both blob IDs and status letters match', async t => {
    const { local, entries, git } = open(t);
    const initial = await entries('tracked');
    local('update-index', '--cacheinfo', '100755,' + initial[0].indexBlob + ',tracked');
    const changed = await entries('tracked');
    assert.equal(initial[0].indexBlob, changed[0].indexBlob);
    assert.equal(initial[0].index, changed[0].index);
    assert.equal(initial[0].work, changed[0].work);
    const before = local('ls-files', '--stage');
    await assert.rejects(setReviewInclusion(git, initial, false), /refreshed file list/);
    assert.equal(local('ls-files', '--stage'), before);
});

test('selecting a replacement never silently overwrites the staged deletion of that path', async t => {
    const { local, file, git, entries } = open(t);
    fs.unlinkSync(file('tracked'));
    local('add', '-u');
    fs.writeFileSync(file('tracked'), 'replacement');
    const snapshots = await entries('tracked');
    assert.equal(snapshots.length, 2);
    const replacement = snapshots.find(e => e.untracked);
    await assert.rejects(setReviewInclusion(git, [replacement], true), /deletion is staged/);
    assert.equal(local('diff', '--cached', '--name-status'), 'D\ttracked');
    assert.equal(fs.readFileSync(file('tracked'), 'utf8'), 'replacement');
    await setReviewInclusion(git, snapshots.filter(e => !e.untracked), false);
    assert.equal(local('diff', '--cached', '--name-only'), '');
    assert.equal(fs.readFileSync(file('tracked'), 'utf8'), 'replacement');
});

test('an untracked file named "-" is read from disk and staged by its literal path', async t => {
    const { file, git, local, entries } = open(t);
    fs.writeFileSync(file('-'), 'real content\n');
    const preview = await reviewPatch(git, '-', false);
    assert.match(preview.hunks[0], /\+real content/);
    await setReviewInclusion(git, await entries('-'), true);
    assert.equal(local('show', ':-'), 'real content');
    await setReviewInclusion(git, await entries('-'), false);
    assert.equal(fs.readFileSync(file('-'), 'utf8'), 'real content\n');
    assert.equal(local('show', ':tracked'), 'staged');
});
