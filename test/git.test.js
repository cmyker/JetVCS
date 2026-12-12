'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Git, GitError, parseNameStatus } = require('../dist/lib/git');
const { fixture } = require('./fixture');

function setup(t) {
    const f = fixture();
    t.after(f.cleanup);
    f.write = (name, data) => fs.writeFileSync(path.join(f.root, name), data);
    return f;
}

test('small and batched path operations treat Git wildcard and option characters literally', async t => {
    const { git, local, write, root } = setup(t);
    const targets = ['[q]', '--help', ...Array.from({ length: 202 }, (_, i) => 'path ' + i)];
    for (const file of ['q', ...targets]) write(file, 'data\n');
    await git.runPaths(['add'], targets.slice(0, 2));
    assert.deepEqual(local('ls-files', '-z').split('\0').filter(Boolean), ['--help', '[q]', 'tracked']);
    await git.runPaths(['add'], targets);
    assert.equal(local('ls-files', 'q'), '');
    assert.equal(local('ls-files', '-z').split('\0').filter(Boolean).length, targets.length + 1);
    await git.runPaths(['reset', '-q', 'HEAD'], targets);
    await git.runPaths(['clean', '-f'], targets, false);
    assert.equal(fs.existsSync(path.join(root, '[q]')), false);
    assert.equal(fs.readFileSync(path.join(root, 'q'), 'utf8'), 'data\n');
    assert.equal(local('show', ':tracked'), 'staged');
});

test('rejects empty or non-relative file selections before changing any paths', async t => {
    const { git, root, editorState } = setup(t);
    const before = editorState();
    await git.runPaths(['add', '-A'], []);
    for (const pathspec of ['.', 'sub/../tracked', '', path.join(root, 'tracked'), 'a\0b']) {
        await assert.rejects(git.runPaths(['add', '-A'], ['tracked', pathspec]), /relative file path/);
    }
    assert.deepEqual(editorState(), before);
});

test('file history, first changed line and generated diff stay scoped to the literal path', async t => {
    const { git, local, write } = setup(t);
    write('[q]', 'one\ntwo\n');
    write('q', 'first\nsecond\n');
    local('add', '--', '[q]', 'q');
    local('commit', '-m', 'both files');
    const both = local('rev-parse', 'HEAD');
    write('q', 'unrelated\nsecond\n');
    local('commit', '-am', 'only q');
    assert.deepEqual(await git.fileHistory('[q]'), [both]);
    assert.deepEqual(await git.lineHistory('[q]', 1, 1), [both]);
    assert.equal(await git.firstChange('HEAD', '[q]'), undefined);
    write('q', 'other edit\nsecond\n');
    write('[q]', 'one\nliteral edit\n');
    local('add', '-u');
    const { diff } = await git.stagedDiff();
    assert.equal(diff.match(/other edit/g)?.length, 1);
    assert.equal(diff.match(/literal edit/g)?.length, 1);
});

test('merge file lists compare to the first parent only, including merges with no net changes', async t => {
    const { git, local, original } = setup(t);
    const tree = local('write-tree');
    const left = local('commit-tree', tree, '-p', original, '-m', 'left');
    const right = local('commit-tree', 'HEAD^{tree}', '-p', original, '-m', 'right');
    const merge = (a, b) => local('commit-tree', tree, '-p', a, '-p', b, '-m', 'merge');
    const same = merge(left, right);
    const changed = merge(right, left);
    assert.deepEqual(await git.changedFiles(same), []);
    assert.deepEqual(await git.changedFiles(changed), [{ status: 'M', path: 'tracked' }]);
    assert.equal(await git.firstChange(same, 'tracked'), undefined);
    assert.deepEqual(await git.firstChange(changed, 'tracked'), { start: 1, count: 1 });
    assert.deepEqual(await git.changedFiles(original), [{ status: 'A', path: 'tracked' }]);
    assert.match(await git.commitDiff(changed), /\+staged/);
});

test('log, commit body and rebase history preserve record separators and empty messages', async t => {
    const { git, local } = setup(t);
    const subject = 'one\x1etwo';
    const body = subject + '\n\nbody\x1edetail';
    local('commit', '-m', body);
    const first = local('rev-parse', 'HEAD');
    local('commit', '--allow-empty', '--allow-empty-message', '-m', '');
    local('config', 'color.ui', 'always');
    const commits = await git.log({ limit: 3, revs: ['HEAD'] });
    assert.deepEqual(commits.map(c => c.subject), ['', subject, 'Initial commit']);
    assert.equal(commits[1].hash, first);
    assert.deepEqual(commits[0].refs.find(r => r.type === 'head'), { type: 'head', name: 'feature' });
    assert.equal((await git.commitBody(first)).body, body);
    assert.deepEqual((await git.rangeFromBase('main')).map(c => c.body), [body, '']);
});

test('log displays the same commit date used by date filters and retains the original author', async t => {
    const { git } = setup(t);
    await git.run(['commit', '-m', 'Reapplied change'], { env: {
        GIT_AUTHOR_NAME: 'Original Author', GIT_AUTHOR_EMAIL: 'author@example.invalid',
        GIT_AUTHOR_DATE: '2024-01-02 12:00:00', GIT_COMMITTER_DATE: '2024-07-07 12:00:00'
    } });
    const onDay = day => git.log({ limit: 10, filters: { since: day, until: day }, search: 'Reapplied change' });
    assert.deepEqual(await onDay('2024-01-02'), []);
    const [row] = await onDay('2024-07-07');
    assert.equal(row.author, 'Original Author');
    assert.equal(row.email, 'author@example.invalid');
    assert.equal(row.date, new Date('2024-07-07T12:00:00').getTime() / 1000);
});

test('status and numstat preserve unusual names, renamed files and binary data', async t => {
    const { git, local, write } = setup(t);
    const previous = process.platform === 'win32' ? 'old file' : 'old\nfile\t';
    const next = process.platform === 'win32' ? 'new file' : 'new\nfile\t';
    const extra = process.platform === 'win32' ? '  name' : '  file\n\tname ';
    write(previous, 'old\n');
    local('add', '--', previous);
    local('commit', '-m', 'start');
    local('mv', '--', previous, next);
    write(extra, 'new\n');
    local('add', '--', extra, 'untracked');
    const rows = await git.status();
    const rename = rows.find(row => row.path === next);
    assert.equal(rename.index, 'R');
    assert.equal(rename.oldPath, previous);
    assert.ok(rows.some(row => row.path === extra));
    const { files, staged } = await git.commitScope();
    assert.equal(staged, true);
    assert.deepEqual(files.find(row => row.path === next), { status: 'R', path: next, add: 0, del: 0 });
    assert.deepEqual(files.find(row => row.path === extra), { status: 'A', path: extra, add: 1, del: 0 });
    assert.deepEqual(files.find(row => row.path === 'untracked'), { status: 'A', path: 'untracked', add: 0, del: 0 });
    assert.deepEqual(await git.showBytes('', 'untracked'), Buffer.from([0, 255, 17]));
});

test('an index path starting with a stage-like prefix is unambiguous', { skip: process.platform === 'win32' }, async t => {
    const { git, write, local } = setup(t);
    write('1:tracked', 'stage zero\n');
    local('add', '--', '1:tracked');
    assert.equal((await git.showBytes('', '1:tracked')).toString(), 'stage zero\n');
    assert.equal(await git.show('', '1:tracked'), 'stage zero\n');
    assert.equal((await git.showBytes('', 'missing')).length, 0);
});

test('commit preview skips binary data, lockfile contents and untracked symlinks', async t => {
    const { git, local, write, dir, root } = setup(t);
    local('restore', '--staged', '--worktree', '--', 'tracked');
    write('new.txt', 'visible text');
    write('package-lock.json', 'generated data');
    write('binary', Buffer.from('\0binary content'));
    if (process.platform !== 'win32') {
        fs.writeFileSync(path.join(dir, 'outside'), 'outside text');
        fs.symlinkSync(path.join(dir, 'outside'), path.join(root, 'link'));
    }
    const { staged, files } = await git.commitScope();
    assert.equal(staged, false);
    assert.ok(files.some(f => f.path === 'binary'));
    const { diff } = await git.stagedDiff(3000, staged);
    assert.match(diff, /visible text/);
    assert.doesNotMatch(diff, /outside text|binary content|generated data/);
    write('large.md', 'a'.repeat(10000));
    assert.ok((await git.stagedDiff(700, false)).diff.length <= 700);
});

test('Git errors retain diagnostics for both text and byte output, including early exit with a large stdin', async t => {
    const { git } = setup(t);
    const bad = ['rev-parse', '--verify', 'missing-revision'];
    for (const command of [() => git.run(bad, { input: 'x'.repeat(1024 * 1024) }), () => git.runBuffer(bad)]) {
        await assert.rejects(command, error => error instanceof GitError && error.code === 128 && error.stderr.length > 0);
    }
    await assert.rejects(git.run(['show', 'HEAD:tracked'], { maxBuffer: 1 }), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
    assert.equal(await git.tryRun(bad), undefined);
});

test('discovering a repository whose name ends with spaces preserves its path', { skip: process.platform === 'win32' }, async t => {
    const { root, local } = setup(t);
    local('init', '-q', 'nested  ');
    const actual = fs.realpathSync(path.join(root, 'nested  '));
    assert.equal(await Git.findRoot(actual), actual);
});

test('NUL-delimited name-status handles copies and rejects incomplete output', () => {
    assert.deepEqual(parseNameStatus('C100\0source\n\0copy\t\0D\0file\0'), [
        { status: 'C', oldPath: 'source\n', path: 'copy\t' }, { status: 'D', path: 'file' }
    ]);
    for (const out of ['R100\0before\0', 'A\0\0', 'D\0']) assert.throws(() => parseNameStatus(out), /name-status/);
});

test('local branches ending in /HEAD stay visible and detached HEAD reports its hash', async t => {
    const { git, local, original } = setup(t);
    local('branch', 'work/HEAD');
    const branches = await git.branches();
    assert.ok(branches.some(b => b.full === 'refs/heads/work/HEAD'));
    assert.equal(branches.find(b => b.current).name, 'feature');
    assert.ok(!branches.some(b => b.full === 'refs/remotes/team/HEAD'));
    assert.deepEqual(await git.currentBranch(), { name: 'feature', hash: original, detached: false });
    local('switch', '--detach', original);
    assert.deepEqual(await git.currentBranch(), { name: original.slice(0, 8), hash: original, detached: true });
});

test('a rename with an unstaged edit shows both versions and the original path', async t => {
    const { git, local, write, original } = setup(t);
    local('restore', '--staged', '--worktree', '--', 'tracked');
    local('mv', 'tracked', 'renamed');
    write('renamed', 'original\nadditional line\n');
    const e = (await git.status()).find(row => row.path === 'renamed');
    assert.deepEqual([e.index, e.work, e.oldPath], ['R', 'M', 'tracked']);
    assert.equal(e.headBlob, e.indexBlob);
    assert.deepEqual([e.headMode, e.indexMode, e.workMode], ['100644', '100644', '100644']);
    assert.equal((await git.showBytes('', e.path)).toString(), 'original\n');
    assert.equal(await git.hasStaged(), true);
    local('commit', '-m', 'move tracked');
    assert.equal(await git.hasStaged(), false);
    assert.equal(await git.isDirty(), true);
    assert.deepEqual(await git.changedFiles('HEAD'), [{ status: 'R', oldPath: 'tracked', path: 'renamed' }]);
    assert.deepEqual(await git.filesVsWorktree('HEAD'), [{ status: 'M', path: 'renamed' }]);
    assert.equal(await git.isAncestor(original, 'HEAD'), true);
    assert.equal(await git.isAncestor('HEAD', original), false);
    await assert.rejects(git.isAncestor('bad-ref', original), GitError);
});

test('merge conflicts report both versions, support abort, and can be resolved before continuing', async t => {
    const { git, local, write, original } = setup(t);
    local('commit', '-m', 'ours');
    local('restore', '--worktree', '--', 'tracked');
    local('switch', '-c', 'topic', original);
    write('tracked', 'incoming\n');
    local('commit', '-am', 'theirs');
    local('switch', 'feature');
    await assert.rejects(git.merge('topic'), GitError);
    assert.equal(await git.opState(), 'merge');
    assert.deepEqual(await git.conflictedFiles(), ['tracked']);
    assert.equal((await git.status()).find(e => e.path === 'tracked').conflicted, true);
    const conflicts = await git.conflicts();
    assert.deepEqual(conflicts, [{ path: 'tracked', ours: 'Modified', theirs: 'Modified' }]);
    assert.equal(await git.stage('tracked', 1), 'original\n');
    assert.equal(await git.stage('tracked', 2), 'staged\n');
    assert.equal(await git.stage('tracked', 3), 'incoming\n');
    assert.deepEqual(await git.conflictLabels(), { ours: 'feature', theirs: 'topic' });
    await git.abortOp('merge');
    assert.equal(await git.opState(), null);
    assert.equal(await git.isDirty(), false);
    await assert.rejects(git.merge('topic'), GitError);
    await git.acceptSide(conflicts, 'theirs');
    await git.continueOp('merge');
    assert.equal(await git.opState(), null);
    assert.equal(await git.hasMerges(original), true);
    assert.equal(await git.show('HEAD', 'tracked'), 'incoming\n');
});

test('a stale, duplicated or incomplete interactive rebase plan never silently removes commits', async t => {
    const { git, local, original, editorState } = setup(t);
    local('commit', '-m', 'one');
    const one = local('rev-parse', 'HEAD');
    local('commit', '-am', 'two');
    const two = local('rev-parse', 'HEAD');
    const before = editorState();
    const pick = hash => ({ action: 'pick', hash });
    for (const entries of [[pick(one)], [pick(one), pick(one)], [pick(one), { action: 'bogus', hash: two }]]) {
        await assert.rejects(git.rebaseTodo(original, entries), /rebase plan/);
        assert.equal(await git.opState(), null);
        assert.deepEqual(editorState(), before);
    }
    const message = 'one rewritten\n\nPreserve "quotes" and $variables.';
    await git.rebaseTodo(original, [{ ...pick(one), message }, pick(two)]);
    assert.equal((await git.commitBody('HEAD^')).body, message);
    assert.equal((await git.commitBody('HEAD')).body, 'two');
    assert.equal(local('rev-parse', 'HEAD^{tree}'), local('rev-parse', two + '^{tree}'));
    assert.equal(await git.opState(), null);
});
