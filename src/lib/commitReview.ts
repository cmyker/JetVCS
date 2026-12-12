import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { GitError, type Git, type Status } from './git';

export interface ReviewRequest {
    file: string;
    staged: boolean;
    action: 'rollback' | 'include' | 'exclude';
    index?: number;
    token: string;
}

export type ReviewPatch = {
    header: string;
    hunks: string[];
    partial: boolean;
    token: string;
    rollbackToken?: string;
    notice?: never;
} | {
    notice: string;
    rollbackToken?: string;
    header?: never;
    hunks?: never;
    partial?: never;
    token?: never;
};

const limit = 512 * 1024;
const snapshotKeys = ['index', 'work', 'oldPath', 'headBlob', 'indexBlob', 'headMode', 'indexMode', 'workMode'] as const;

export async function reviewEntry(git: Git, name: string, staged: boolean) {
    // A staged deletion and a new untracked file can share the same path.
    const entry = (await git.status()).find(e => e.path === name && !e.conflicted && (staged ? e.index : e.work) !== '.');
    if (!entry)
        throw new Error('The selected change has moved. Select it again.');
    return entry;
}

// Restore/checkout can remove a directory (including ignored files) when the
// index contains a file there. Never follow a symlink through a parent either.
export async function workingSnapshot(git: Git, name: string, options?: { gitlink: boolean }) {
    if (typeof name !== 'string' || name.includes('\0') || path.isAbsolute(name)
        || (path.sep === '\\' && name.includes('\\')))
        throw new Error('Expected a repository-relative file path.');
    const parts = name.split('/');
    if (parts.some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git'))
        throw new Error('Expected a repository-relative file path.');
    let target = git.root, stat;
    for (const [i, part] of parts.entries()) {
        target = path.join(target, part);
        try {
            stat = await fs.lstat(target, { bigint: true });
        } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return 'missing';
            throw error;
        }
        if (i < parts.length - 1 && !stat.isDirectory())
            throw new Error('Cannot restore ' + name + ' because its parent is no longer a directory.');
    }
    // Sharing a submodule stages its checked-out commit. Rollback must still
    // reject all directories, and an uninitialized module must not read the parent HEAD.
    if (options?.gitlink && stat?.isDirectory())
        return 'gitlink:' + (await git.run(['-C', name, '--git-dir=.git', 'rev-parse', '--verify', 'HEAD'])).trim();
    if (!stat || (!stat.isFile() && !stat.isSymbolicLink()))
        throw new Error('Cannot restore ' + name + ' over a directory or special file.');
    return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

async function rollbackSnapshot(git: Git, entry: Status) {
    const stamp = await workingSnapshot(git, entry.path);
    return createHash('sha256').update(JSON.stringify([git.root, entry, stamp])).digest('hex');
}

export async function rollbackReviewFile(git: Git, request: ReviewRequest) {
    if (request.action !== 'rollback' || request.staged !== false || request.index !== undefined)
        throw new Error('Only whole unstaged changes can be rolled back here.');
    const entry = await reviewEntry(git, request.file, false);
    if (entry.untracked || request.token !== await rollbackSnapshot(git, entry))
        throw new Error('The file has changed. Review the refreshed preview and try again.');
    await git.run(['--literal-pathspecs', 'restore', '--worktree', '--', entry.path]);
}

// Literal pathspecs still recurse through directories. Adding a child can also
// remove the tracked file that occupied its parent. Block unintended descendants
// and ancestors before any part of the selected group reaches Git.
function checkPathOverlap(current: Map<string, Status>, paths: Set<string>, include: boolean, addAll: boolean) {
    const parents = new Set<string>();
    function ancestors(name: string, visit: (parent: string) => void) {
        for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1))
            visit(name.slice(0, i));
    }
    for (const name of paths) ancestors(name, p => parents.add(p));
    const reject = (name: string) => {
        throw new Error('This selection would also change ' + name + '. Review the related paths together.');
    };
    for (const entry of current.values()) {
        if (include ? entry.work === '.' || (!addAll && entry.untracked) : entry.index === '.') continue;
        const names = !include && entry.index === 'R' ? [entry.path, entry.oldPath!] : [entry.path];
        for (const name of names) {
            if (paths.has(name)) continue;
            if (parents.has(name) && (include ? entry.work === 'D' : entry.index !== 'D')) reject(name);
            ancestors(name, parent => { if (paths.has(parent)) reject(name); });
        }
    }
}

// Apply one checkbox operation to exactly the displayed paths, even for a
// collapsed group. Recheck the index before changing any part of the selection.
export async function setReviewInclusion(git: Git, snapshots: Status[], include: boolean) {
    if (!Array.isArray(snapshots) || !snapshots.length || typeof include !== 'boolean')
        throw new Error('Select files to include or exclude.');
    const key = (e: Status) => (e.untracked ? 'new:' : 'file:') + e.path;
    const current = new Map((await git.status()).map(e => [key(e), e]));
    const paths = new Set<string>();
    for (const snapshot of snapshots) {
        const e = current.get(key(snapshot));
        if (!e || e.conflicted || snapshotKeys.some(k => e[k] !== snapshot[k]))
            throw new Error('The changes have moved. Review the refreshed file list and try again.');
        if (include) {
            if (e.work === '.') continue;
            if (e.untracked && current.has('file:' + e.path))
                throw new Error('A deletion is staged for ' + e.path + '. Exclude the deletion before including its replacement.');
        } else {
            if (e.index === '.') continue;
            if (e.index === 'R') paths.add(e.oldPath!);
        }
        paths.add(e.path);
    }
    if (!paths.size) return;
    const addAll = include && snapshots.some(e => e.untracked);
    checkPathOverlap(current, paths, include, addAll);
    // reset with paths treats an unborn HEAD as an empty tree.
    const args = include ? ['add', addAll ? '-A' : '-u'] : ['reset', '-q', 'HEAD'];
    await git.runPaths(args, [...paths]);
}

export async function reviewPatch(git: Git, name: string, staged: boolean): Promise<ReviewPatch> {
    const entry = await reviewEntry(git, name, staged);
    const args = ['--literal-pathspecs', '-c', 'diff.suppressBlankEmpty=false', 'diff', '--no-ext-diff',
        '--no-textconv', '--no-color', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3',
        '--output-indicator-new=+', '--output-indicator-old=-', '--output-indicator-context= ', '--full-index'];
    if (entry.untracked) {
        const stat = await fs.lstat(path.join(git.root, name));
        if (!(stat.isFile() || stat.isSymbolicLink())) return { notice: 'Open this entry to review it separately.' };
        if (stat.size > limit) return { notice: 'This file is too large for the inline preview.' };
        // A bare dash reads stdin even after the option terminator in --no-index mode.
        args.push('--no-index', '--', '/dev/null', name === '-' ? './-' : name);
    } else {
        if (staged) args.push('--cached');
        args.push('-M', '--', ...(staged && entry.oldPath ? [entry.oldPath] : []), name);
    }
    const rollbackToken = staged || entry.untracked ? undefined : await rollbackSnapshot(git, entry);
    let patch;
    try {
        patch = await git.run(args, { maxBuffer: limit });
    } catch (e) {
        if (!(e instanceof GitError)) throw e;
        if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { notice: 'This diff is too large for the inline preview.', rollbackToken };
        if (!entry.untracked || e.code !== 1) throw e;
        patch = e.stdout;
    }
    // Git delimits lines only with LF. A CR or Unicode separator followed by
    // '@@' in the file is part of the current hunk, not a second hunk header.
    const [header, ...hunks] = patch.split(/(?<=\n)(?=@@ -\d)/);
    // Apply individual hunks only to ordinary text edits. Other changes remain selectable as whole files.
    const partial = (staged ? entry.index : entry.work) === 'M' && /^index [0-9a-f]+\.\.[0-9a-f]+ 100(644|755)$/m.test(header)
        && !patch.includes('\uFFFD') && patch.match(/(?:^|\n)diff --git /g)?.length === 1;
    const token = createHash('sha256').update(patch).digest('hex');
    return { header, hunks, partial, token, rollbackToken };
}

// git apply starts searching at the destination line. In a standalone hunk,
// earlier insertions and deletions no longer shift that line. Use the source
// position on both sides so repeated context cannot select a different block.
function isolatedHunk(hunk: string, reverse: boolean) {
    const range = /^@@ -(\d+)(,\d+)? \+(\d+)(,\d+)? @@/.exec(hunk);
    if (!range) throw new Error('Cannot identify the selected change.');
    const [header, oldLine, oldCount = '', newLine, newCount = ''] = range;
    const line = reverse ? newLine : oldLine;
    return `@@ -${line}${oldCount} +${line}${newCount} @@` + hunk.slice(header.length);
}

export async function applyReviewHunk(git: Git, request: ReviewRequest) {
    const { file, staged, token, index, action } = request;
    if (typeof staged !== 'boolean') throw new Error('Choose a staged or working change.');
    const patch = await reviewPatch(git, file, staged);
    if (!patch.partial || patch.token !== token || index === undefined || !Number.isInteger(index) || !patch.hunks[index])
        throw new Error('The diff has changed. Review the refreshed preview and try again.');
    const args = ['apply', '--whitespace=nowarn'];
    if (action === 'include' && !staged) args.push('--cached');
    else if (action === 'exclude' && staged) args.push('--cached', '--reverse');
    else if (action === 'rollback' && !staged) args.push('--reverse');
    else throw new Error('This action is unavailable for the selected change.');
    const hunk = index === 0 ? patch.hunks[index] : isolatedHunk(patch.hunks[index], action !== 'include');
    await git.run([...args, '-'], { input: patch.header + hunk });
}
