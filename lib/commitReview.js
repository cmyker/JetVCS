'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const limit = 512 * 1024;

async function reviewEntry(git, name, staged) {
    // A staged deletion and a new untracked file can share the same path.
    const entry = (await git.status()).find(e => e.path === name && !e.conflicted && (staged ? e.index : e.work) !== '.');
    if (!entry)
        throw new Error('The selected change has moved. Select it again.');
    return entry;
}

// Apply one checkbox operation to exactly the displayed paths, even for a
// collapsed group. Recheck the index before changing any part of the selection.
async function setReviewInclusion(git, snapshots, include) {
    if (!Array.isArray(snapshots) || !snapshots.length || typeof include !== 'boolean')
        throw new Error('Select files to include or exclude.');
    const key = e => (e.untracked ? 'new:' : 'file:') + e.path;
    const current = new Map((await git.status()).map(e => [key(e), e]));
    const paths = new Set();
    for (const snapshot of snapshots) {
        const e = current.get(key(snapshot));
        if (!e || e.conflicted || ['index', 'work', 'oldPath', 'headBlob', 'indexBlob'].some(k => e[k] !== snapshot[k]))
            throw new Error('The changes have moved. Review the refreshed file list and try again.');
        if (include) {
            if (e.work === '.') continue;
            if (e.untracked && current.has('file:' + e.path))
                throw new Error('A deletion is staged for ' + e.path + '. Exclude the deletion before including its replacement.');
        } else {
            if (e.index === '.') continue;
            if (e.index === 'R') paths.add(e.oldPath);
        }
        paths.add(e.path);
    }
    if (!paths.size) return;
    // A deleted tracked path may now be a directory full of untracked files.
    let args;
    if (include) args = ['add', snapshots.some(e => e.untracked) ? '-A' : '-u'];
    else if (await git.tryRun(['rev-parse', '--verify', 'HEAD'])) args = ['reset', '-q', 'HEAD'];
    else args = ['rm', '--cached', '-f'];
    await git.runPaths(['--literal-pathspecs', ...args], [...paths]);
}

async function reviewPatch(git, name, staged) {
    const entry = await reviewEntry(git, name, staged);
    const args = ['--literal-pathspecs', '-c', 'diff.suppressBlankEmpty=false', 'diff', '--no-ext-diff',
        '--no-textconv', '--no-color', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3',
        '--output-indicator-new=+', '--output-indicator-old=-', '--output-indicator-context= ', '--full-index'];
    if (entry.untracked) {
        const stat = await fs.lstat(path.join(git.root, name));
        if (!(stat.isFile() || stat.isSymbolicLink())) return { notice: 'Open this entry to review it separately.' };
        if (stat.size > limit) return { notice: 'This file is too large for the inline preview.' };
        args.push('--no-index', '--', '/dev/null', name);
    } else {
        if (staged) args.push('--cached');
        args.push('-M', '--', ...(staged && entry.oldPath ? [entry.oldPath] : []), name);
    }
    let patch;
    try {
        patch = await git.run(args, { maxBuffer: limit });
    } catch (e) {
        if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { notice: 'This diff is too large for the inline preview.' };
        if (!entry.untracked || e.code !== 1) throw e;
        patch = e.stdout;
    }
    const [header, ...hunks] = patch.split(/^(?=@@ -\d)/m);
    // Apply individual hunks only to ordinary text edits. Other changes remain selectable as whole files.
    const partial = (staged ? entry.index : entry.work) === 'M' && /^index [0-9a-f]+\.\.[0-9a-f]+ 100(644|755)$/m.test(header)
        && !patch.includes('\uFFFD') && patch.match(/^diff --git /gm)?.length === 1;
    const token = createHash('sha256').update(patch).digest('hex');
    return { header, hunks, partial, token };
}

async function applyReviewHunk(git, request) {
    const { file, staged, token, index, action } = request;
    const patch = await reviewPatch(git, file, staged);
    if (!patch.partial || patch.token !== token || !Number.isInteger(index) || !patch.hunks[index])
        throw new Error('The diff has changed. Review the refreshed preview and try again.');
    const args = ['apply', '--whitespace=nowarn'];
    if (action === 'include' && !staged) args.push('--cached');
    else if (action === 'exclude' && staged) args.push('--cached', '--reverse');
    else if (action === 'rollback' && !staged) args.push('--reverse');
    else throw new Error('This action is unavailable for the selected change.');
    await git.run([...args, '-'], { input: patch.header + patch.hunks[index] });
}

module.exports = { reviewEntry, reviewPatch, applyReviewHunk, setReviewInclusion };
