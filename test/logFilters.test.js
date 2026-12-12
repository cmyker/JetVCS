'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { fixture } = require('./fixture');

function history(t) {
    const f = fixture();
    t.after(f.cleanup);
    const commit = (file, message, date, author = 'A. Test (Dev)') => {
        const target = path.join(f.root, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, message);
        f.local('--literal-pathspecs', 'add', '--', file);
        // Exercise both endpoints in the machine's local time zone.
        const env = { ...process.env, GIT_AUTHOR_NAME: author, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date };
        execFileSync('git', ['commit', '-m', message], { cwd: f.root, env });
        return f.local('rev-parse', 'HEAD');
    };
    const subjects = async (filters, options = {}) => (await f.git.log({
        limit: 30, search: filters.search, author: filters.author, revs: ['HEAD'], filters, ...options
    })).map(commit => commit.subject);
    return { f, commit, subjects };
}

test('date and literal path filters respect local day boundaries, ranges and limits', async t => {
    const { f, commit, subjects } = history(t);
    const first = commit('docs/[v1]/file name.md', 'First', '2024-02-28 23:59:59');
    const start = commit('docs/[v1]/file name.md', 'Start of day', '2024-02-29 00:00:00');
    commit('docs/v/other.md', 'Other folder', '2024-02-29 12:00:00');
    const end = commit('docs/[v1]/other.md', 'End of day', '2024-02-29 23:59:59');
    const later = commit('docs/[v1]/later.md', 'March', '2024-03-01 00:00:00');
    const range = { since: '2024-02-29', until: '2024-02-29', path: 'docs/[v1]' };
    const before = f.editorState();
    assert.deepEqual(await subjects(range), ['End of day', 'Start of day']);
    assert.deepEqual(await subjects(range, { limit: 1 }), ['End of day']);
    assert.deepEqual(await subjects({ path: 'docs/[v1]/file name.md' }), ['Start of day', 'First']);
    assert.deepEqual(await subjects(range, { revs: [first + '..' + start] }), ['Start of day']);
    assert.deepEqual(await subjects(range, { revs: [first, end, later], noWalk: true }), ['End of day']);
    assert.deepEqual(f.editorState(), before);
});

test('a range through 2100 uses the requested boundaries even for future commits', async t => {
    const { commit, subjects } = history(t);
    commit('docs/guide/topic', 'Before', '@4070908800 +0000'); // 2099-01-01 UTC
    commit('docs/guide/topic', 'After', '@4133980800 +0000'); // 2101-01-01 UTC
    const path = 'docs/guide';
    assert.deepEqual(await subjects({ path, since: '2000-01-01', until: '2100-01-01' }), ['Before']);
    assert.deepEqual(await subjects({ path, since: '2100-01-01' }), ['After']);
});

test('case and regular expression options compose with a literal author and literal filenames', async t => {
    const { commit, subjects } = history(t);
    const special = process.platform === 'win32' ? '[test]' : ':(exclude)*';
    commit(special, 'Fix A.B', '2024-02-27 00:00:00');
    commit('--all', 'FIX axb', '2024-02-28 00:00:00');
    commit('other', 'Fix A+B', '2024-02-29 00:00:00', 'A. Test');
    assert.deepEqual(await subjects({ search: 'fix a.b' }), ['Fix A.B']);
    assert.deepEqual(await subjects({ search: 'fix', matchCase: true }), []);
    assert.deepEqual(await subjects({ search: '^fix a.b$', regex: true, author: 'A. Test (Dev)' }), ['FIX axb', 'Fix A.B']);
    assert.deepEqual(await subjects({ search: '^Fix', regex: true, matchCase: true, author: 'A. Test (Dev)' }), ['Fix A.B']);
    assert.deepEqual(await subjects({ path: special }), ['Fix A.B']);
    assert.deepEqual(await subjects({ path: '--all' }), ['FIX axb']);
});

test('invalid filters are recoverable inline and leave the repository unchanged', async t => {
    const { f, subjects } = history(t);
    const before = f.editorState();
    for (const filters of [{ regex: true, search: '[' }, { path: '../outside' }, { path: '/outside' },
        { since: '2023-02-29' }, { until: 'yesterday' }, { since: '2026-03-23', until: '2026-02-13' }])
        await assert.rejects(subjects(filters), { code: 'LOG_FILTER' });
    assert.deepEqual(await subjects({}), ['Initial commit']);
    assert.deepEqual(f.editorState(), before);
});
