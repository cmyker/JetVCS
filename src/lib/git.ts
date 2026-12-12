import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface RunOptions {
    maxBuffer?: number;
    env?: NodeJS.ProcessEnv;
    input?: string | Uint8Array;
}

export interface CurrentBranch {
    name: string;
    detached: boolean;
    hash: string;
}

export interface Branch {
    full: string;
    name: string;
    hash: string;
    upstream: string;
    track: string;
    current: boolean;
    remote: boolean;
}

export interface BranchComparison {
    root: string;
    refs: [string, string];
    names: [string, string];
    hashes: [string, string];
    counts: [number, number];
}

export interface CommitRef {
    type: 'head' | 'tag' | 'remote' | 'local';
    name: string;
}

export interface Commit {
    hash: string;
    parents: string[];
    author: string;
    email: string;
    date: number;
    refs: CommitRef[];
    subject: string;
}

export interface LogFilters {
    path?: string;
    since?: string;
    until?: string;
    matchCase?: boolean;
    regex?: boolean;
}

export interface LogOptions {
    limit: number;
    revs?: string[];
    noWalk?: boolean;
    search?: string;
    author?: string;
    filters?: LogFilters;
}

export interface FileChange {
    path: string;
    oldPath?: string;
    status: string;
}

export interface NumStat extends FileChange {
    add: number;
    del: number;
}

/** Porcelain v2 includes blob IDs and modes for ordinary and renamed paths only. */
export interface Status {
    path: string;
    oldPath?: string;
    index: string;
    work: string;
    conflicted: boolean;
    untracked: boolean;
    headMode?: string;
    indexMode?: string;
    workMode?: string;
    headBlob?: string;
    indexBlob?: string;
}

export type Operation = 'rebase' | 'cherry-pick' | 'revert' | 'merge' | null;
export type ConflictSide = 'ours' | 'theirs';
export type ConflictChange = 'Deleted' | 'Added' | 'Modified';

export interface Conflict {
    path: string;
    ours: ConflictChange;
    theirs: ConflictChange;
}

export interface MergeOptions {
    mode?: 'default' | 'no-ff' | 'ff-only' | 'squash';
    noCommit?: boolean;
    noVerify?: boolean;
    unrelated?: boolean;
    message?: string;
}

export interface RebaseEntry {
    action: 'pick' | 'squash' | 'fixup' | 'drop';
    hash: string;
    message?: string;
}

export class GitError extends Error {
    constructor(message: string, readonly stdout = '', readonly stderr = '', readonly code?: number | string | null) {
        super(message);
    }
}

function filterError(message: string) {
    return new GitError(message, '', '', 'LOG_FILTER');
}
function dateBoundary(day: string, end: boolean) {
    const midnight = new Date(day + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+midnight) || midnight.toISOString().slice(0, 10) !== day)
        throw filterError('Enter a valid calendar date.');
    const local = new Date(day + (end ? 'T23:59:59' : 'T00:00:00'));
    // The epoch already reflects local midnight or end of day. Git needs the
    // zone in its raw date format to avoid guessing, especially beyond 2038.
    return '@' + (local.getTime() / 1000) + ' +0000';
}
const F = '\x00';

function shellPath(file: string) {
    // Git uses a shell for the sequence editor and todo 'exec' commands.
    return "'" + file.split(path.sep).join('/').replaceAll("'", "'\\''") + "'";
}

// New files have no Git patch. Read only a bounded prefix of regular files.
// A symlink in the working tree must never send its target to a language model.
function untrackedPreview(root: string, file: string, limit: number) {
    const full = path.join(root, file);
    let fd;
    try {
        if (!fs.lstatSync(full).isFile()) return '';
        fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        if (!fs.fstatSync(fd).isFile()) return '';
        const data = Buffer.alloc(limit + 1);
        const length = fs.readSync(fd, data, 0, data.length, 0);
        const prefix = data.subarray(0, length);
        if (prefix.includes(0)) return '';
        return 'new file ' + file + ':\n' + prefix.toString('utf8');
    } catch {
        return '';
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}
export class Git {
    constructor(readonly root: string) {}
    static async findRoot(dir: string) {
        try {
            const out = await new Git(dir).run(['rev-parse', '--show-toplevel']);
            return out.replace(/\r?\n$/, '') || undefined;
        }
        catch {
            return undefined;
        }
    }
    run(args: string[], opts: RunOptions = {}): Promise<string> {
        return this.execute(args, opts, 'utf8');
    }
    /** Preserve raw binary files when serving revision and diff editors. */
    runBuffer(args: string[]): Promise<Buffer> {
        return this.execute(args, {}, 'buffer');
    }

    private execute(args: string[], opts: RunOptions, encoding: 'utf8'): Promise<string>;
    private execute(args: string[], opts: RunOptions, encoding: 'buffer'): Promise<Buffer>;
    private execute(args: string[], opts: RunOptions, encoding: 'utf8' | 'buffer'): Promise<string | Buffer> {
        return new Promise((resolve, reject) => {
            let inputError: NodeJS.ErrnoException | undefined;
            const child = execFile('git', args, {
                cwd: this.root, encoding,
                maxBuffer: opts.maxBuffer ?? 256 * 1024 * 1024,
                env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_PAGER: 'cat', ...opts.env }
            }, (err, stdout, stderr) => {
                const failure = err || inputError;
                if (!failure) return resolve(stdout);
                const message = stderr.toString().trim() || (typeof stdout === 'string' && stdout.trim()) || failure.message;
                reject(new GitError(message, stdout.toString(), stderr.toString(), failure.code));
            });
            // A rejected command can exit while the extension is still writing a large
            // selection. Prefer Git's own error over the consequential broken pipe.
            child.stdin?.on('error', error => { inputError = error; });
            child.stdin?.end(opts.input);
        });
    }
    async tryRun(args: string[]) {
        try {
            return await this.run(args);
        }
        catch {
            return undefined;
        }
    }
    /** Runs `args` on `paths`; large sets go through stdin (or batches) instead of one huge argv. */
    async runPaths(args: string[], paths: string[], stdin = true) {
        if (!paths.length)
            return;
        if (paths.some(file => typeof file !== 'string' || !file || file.includes('\0') || path.isAbsolute(file)
            || file.split(path.sep).join('/').split('/').some(part => part === '.' || part === '..')))
            throw new GitError('Expected a repository-relative file path.');
        // '--' stops option parsing but does not disable Git pathspec patterns.
        if (args[0] !== '--literal-pathspecs') args = ['--literal-pathspecs', ...args];
        if (paths.length <= 200) {
            await this.run([...args, '--', ...paths]);
            return;
        }
        if (stdin) {
            await this.run([...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: paths.join('\0') });
            return;
        }
        for (let i = 0; i < paths.length; i += 500)
            await this.run([...args, '--', ...paths.slice(i, i + 500)]);
    }
    /** True when the index differs from HEAD; much cheaper than a numstat on large change sets. */
    async hasStaged() {
        try {
            await this.run(['diff', '--cached', '--quiet']);
            return false;
        }
        catch (e) {
            if (e instanceof GitError && e.code === 1)
                return true;
            throw e;
        }
    }
    // ---- reading ----
    async gitDir() {
        const d = (await this.run(['rev-parse', '--git-dir'])).replace(/\r?\n$/, '');
        return path.isAbsolute(d) ? d : path.join(this.root, d);
    }
    async currentBranch(): Promise<CurrentBranch> {
        const hash = ((await this.tryRun(['rev-parse', 'HEAD'])) || '').trim();
        const name = ((await this.tryRun(['symbolic-ref', '--quiet', '--short', 'HEAD'])) || '').trim();
        return { name: name || (hash ? hash.slice(0, 8) : ''), detached: !name, hash };
    }
    async remotes() {
        return ((await this.tryRun(['remote'])) || '').split('\n').filter(Boolean);
    }
    async branches(): Promise<Branch[]> {
        const fmt = ['%(refname)', '%(refname:short)', '%(objectname)', '%(upstream:short)', '%(upstream:track)', '%(HEAD)', '%(symref)'].join('%00');
        const out = await this.run(['for-each-ref', `--format=${fmt}`, 'refs/heads', 'refs/remotes']);
        const res = [];
        for (const line of out.split('\n')) {
            if (!line)
                continue;
            const [full, name, hash, upstream, track, head, symbolic] = line.split(F);
            if (symbolic && full.endsWith('/HEAD'))
                continue;
            res.push({ full, name, hash, upstream, track, current: head === '*', remote: full.startsWith('refs/remotes/') });
        }
        return res;
    }
    async tags() {
        return ((await this.tryRun(['tag', '--sort=-creatordate'])) || '').split('\n').filter(Boolean);
    }
    parseRefs(d: string, remotes: string[]) {
        const refs: CommitRef[] = [];
        if (!d)
            return refs;
        for (const part of d.split(', ')) {
            const p = part.trim();
            if (!p)
                continue;
            if (p.startsWith('HEAD -> ')) {
                refs.push({ type: 'head', name: p.slice(8) });
            }
            else if (p === 'HEAD')
                refs.push({ type: 'head', name: 'HEAD' });
            else if (p.startsWith('tag: '))
                refs.push({ type: 'tag', name: p.slice(5) });
            else if (remotes.some(r => p.startsWith(r + '/')))
                refs.push({ type: 'remote', name: p });
            else
                refs.push({ type: 'local', name: p });
        }
        return refs;
    }
    async log(opts: LogOptions): Promise<Commit[]> {
        // NUL is safe as both field and record separator. A commit subject may
        // contain other control characters, including the ASCII record separator.
        // Git's --since-as-filter and --until use the committer timestamp.
        const fmt = ['%H', '%P', '%an', '%ae', '%ct', '%D', '%s'].join('%x00');
        const args = ['log', '--topo-order', '-z', '--no-color', '--no-show-signature', `-n${opts.limit}`, `--format=${fmt}`, '--decorate=short'];
        if (opts.noWalk)
            args.push('--no-walk=sorted');
        const { path: rawPath, since, until, matchCase, regex } = opts.filters || {};
        const file = rawPath?.split(path.sep).join('/');
        if (since && until && since > until)
            throw filterError('The start date must be on or before the end date.');
        // --since prunes the walk and misses the lower bound in --no-walk file histories.
        if (since) args.push('--since-as-filter=' + dateBoundary(since, false));
        if (until) args.push('--until=' + dateBoundary(until, true));
        if (file && (path.isAbsolute(file) || file.split('/').includes('..') || file.includes('\0')))
            throw filterError('Enter a repository-relative file or folder path.');
        if (opts.search || opts.author) {
            // Git applies the same pattern mode to --grep and --author.
            if (!matchCase) args.push('-i');
            args.push(regex ? '--extended-regexp' : '--fixed-strings');
            if (opts.search) args.push('--grep=' + opts.search);
            if (opts.author) args.push('--author=' + (regex ? opts.author.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : opts.author));
        }
        if (opts.revs && opts.revs.length)
            args.push('--end-of-options', ...opts.revs);
        else
            args.push('--all');
        args.push('--');
        if (file) args.push(':(top,literal)' + file);
        let out;
        try {
            out = await this.run(args, regex && opts.search ? { env: { LC_MESSAGES: 'C' } } : {});
        }
        catch (e) {
            if (!(e instanceof Error)) throw e;
            if (regex && opts.search && /command line, |regular expression/i.test(e.message))
                throw filterError('Invalid regular expression. ' + e.message.replace(/^fatal: /, ''));
            if (/does not have any commits|bad default revision|unknown revision/.test(e.message))
                return [];
            throw e;
        }
        const remotes = await this.remotes();
        const commits = [];
        const fields = out.split(F);
        for (let i = 0; i < fields.length - 1; i += 7) {
            const [hash, parents, author, email, date, refs, subject] = fields.slice(i, i + 7);
            commits.push({ hash, parents: parents ? parents.split(' ') : [], author, email, date: +date, refs: this.parseRefs(refs, remotes), subject: subject ?? '' });
        }
        return commits;
    }
    /** Commits that changed lines [start, end] (1-based, inclusive) of `file`, newest first. */
    async lineHistory(file: string, start: number, end: number) {
        return (await this.run(['--literal-pathspecs', 'log', '--no-show-signature', '-L', `${start},${end}:${file}`, '--format=%H', '-s'])).split('\n').filter(l => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(l));
    }
    async fileHistory(file: string) {
        return (await this.run(['--literal-pathspecs', 'log', '--no-show-signature', '--follow', '--format=%H', '--', file])).split('\n').filter(Boolean);
    }
    /** First changed line range (1-based start, count) on the new side of `file` in commit `hash`. */
    async firstChange(hash: string, file: string) {
        const out = (await this.tryRun(['--literal-pathspecs', 'show', '--format=', '-U0', '--no-color', '--diff-merges=first-parent', hash, '--', file])) || '';
        const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/m.exec(out);
        return m ? { start: +m[1], count: m[2] === undefined ? 1 : +m[2] } : undefined;
    }
    async authors() {
        const out = (await this.tryRun(['shortlog', '-sn', '--all', 'HEAD'])) || '';
        return out.split('\n').map(l => l.replace(/^\s*\d+\s+/, '')).filter(Boolean).slice(0, 50);
    }
    async commitBody(hash: string) {
        const out = await this.run(['show', '-s', '--no-show-signature', '--format=%B%x00%cn%x00%ct', hash, '--']);
        const [body, committer, ct] = out.split(F);
        return { body: body.trim(), committer, committerDate: +ct };
    }
    async changedFiles(hash: string) {
        const out = await this.run(['diff-tree', '-r', '--no-commit-id', '--name-status', '-z', '-M', '--root', '--diff-merges=first-parent', hash, '--']);
        return parseNameStatus(out);
    }
    async compareBranches(base: Branch, tip: Branch, preferNonempty = false): Promise<BranchComparison> {
        const output = await this.run(['rev-list', '--left-right', '--count', base.hash + '...' + tip.hash, '--']);
        const [left, right] = output.trim().split(/\s+/).map(Number);
        const reverse = preferNonempty && right === 0 && left > 0;
        const [first, second] = reverse ? [tip, base] : [base, tip];
        return {
            root: this.root,
            refs: [first.full, second.full],
            names: [first.name, second.name],
            hashes: [first.hash, second.hash],
            counts: reverse ? [right, left] : [left, right]
        };
    }
    async branchFileComparison(base: string, tip: string, mode: 'changes' | 'tips') {
        let leftHash = base;
        if (mode === 'changes') {
            let ancestors;
            try {
                ancestors = (await this.run(['merge-base', '--all', base, tip])).trim().split(/\s+/);
            } catch (e) {
                if (!(e instanceof GitError) || e.code !== 1) throw e;
                throw new Error('No common ancestor is available. Choose Branch tips to compare these revisions directly.', { cause: e });
            }
            if (ancestors.length !== 1)
                throw new Error('These branches have multiple merge bases. Choose Branch tips to compare them directly.');
            leftHash = ancestors[0];
        }
        return { leftHash, files: await this.filesBetween(leftHash, tip) };
    }
    async filesBetween(base: string, tip: string) {
        return parseNameStatus(await this.run(['diff', '--name-status', '-z', '-M', base, tip, '--']));
    }
    async filesVsWorktree(hash: string) {
        return parseNameStatus(await this.run(['diff', '--name-status', '-z', '-M', hash]));
    }
    async lsTree(hash: string) {
        return (await this.run(['ls-tree', '-r', '--name-only', '-z', hash])).split('\0').filter(Boolean);
    }
    /** Read revision bytes. An unstaged addition can have no entry in the index. */
    async showBytes(ref: string, file: string): Promise<Uint8Array> {
        try {
            // ':0:' disambiguates stage zero from a file literally named '1:foo'.
            return await this.runBuffer(['cat-file', 'blob', (ref || ':0') + ':' + file]);
        } catch (e) {
            if (ref || await this.run(['--literal-pathspecs', 'ls-files', '-z', '--', file])) throw e;
            return new Uint8Array(0);
        }
    }
    async show(ref: string, file: string) {
        return (await this.tryRun(['cat-file', 'blob', (ref || ':0') + ':' + file])) || '';
    }
    async status(): Promise<Status[]> {
        const out = await this.run(['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--untracked-files=all']);
        const tok = out.split('\0');
        const res = [];
        for (let i = 0; i < tok.length; i++) {
            const t = tok[i];
            if (!t)
                continue;
            const k = t[0];
            if (k === '1' || k === '2') {
                const p = t.split(' ');
                // Both porcelain v2 formats include the HEAD and index blob IDs.
                const entry: Status = { index: p[1][0], work: p[1][1],
                    headMode: p[3], indexMode: p[4], workMode: p[5], headBlob: p[6], indexBlob: p[7],
                    path: p.slice(k === '2' ? 9 : 8).join(' '), conflicted: false, untracked: false };
                if (k === '2') entry.oldPath = tok[++i];
                res.push(entry);
            }
            else if (k === 'u') {
                const p = t.split(' ');
                res.push({ index: 'U', work: 'U', path: p.slice(10).join(' '), conflicted: true, untracked: false });
            }
            else if (k === '?') {
                res.push({ index: '.', work: '?', path: t.slice(2), conflicted: false, untracked: true });
            }
        }
        return res;
    }
    async opState(): Promise<Operation> {
        const g = await this.gitDir();
        const has = (n: string) => fs.existsSync(path.join(g, n));
        if (has('rebase-merge') || has('rebase-apply'))
            return 'rebase';
        if (has('CHERRY_PICK_HEAD'))
            return 'cherry-pick';
        if (has('REVERT_HEAD'))
            return 'revert';
        if (has('MERGE_HEAD'))
            return 'merge';
        return null;
    }
    async conflictedFiles() {
        return ((await this.tryRun(['diff', '--name-only', '--diff-filter=U', '-z'])) || '').split('\0').filter(Boolean);
    }
    /** Unmerged paths with what each side did, from the index stages (1 base, 2 ours, 3 theirs). */
    async conflicts(): Promise<Conflict[]> {
        const out = (await this.tryRun(['ls-files', '-u', '-z'])) || '';
        const stages = new Map<string, Set<number>>();
        for (const rec of out.split('\0')) {
            const m = /^\d+ [0-9a-f]+ (\d)\t(.*)$/s.exec(rec);
            if (!m)
                continue;
            const set = stages.get(m[2]) ?? new Set<number>();
            set.add(+m[1]);
            stages.set(m[2], set);
        }
        const side = (s: Set<number>, n: number): ConflictChange => !s.has(n) ? 'Deleted' : !s.has(1) ? 'Added' : 'Modified';
        return [...stages].map(([p, s]) => ({ path: p, ours: side(s, 2), theirs: side(s, 3) }));
    }
    /** Human labels for the two sides of the current conflict. */
    async conflictLabels() {
        const g = await this.gitDir();
        const desc = async (ref: string) => ((await this.tryRun(['log', '-1', '--format=%h %s', ref])) || ref).trim();
        for (const head of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD']) {
            if (!fs.existsSync(path.join(g, head)))
                continue;
            if (head === 'MERGE_HEAD') {
                const msg = fs.existsSync(path.join(g, 'MERGE_MSG')) ? fs.readFileSync(path.join(g, 'MERGE_MSG'), 'utf8') : '';
                const m = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(msg);
                return { ours: (await this.currentBranch()).name, theirs: m ? m[1] : await desc('MERGE_HEAD') };
            }
            if (head === 'REBASE_HEAD') {
                const onto = readTrim(path.join(g, 'rebase-merge', 'onto')) || readTrim(path.join(g, 'rebase-apply', 'onto'));
                const name = (readTrim(path.join(g, 'rebase-merge', 'head-name')) || '').replace(/^refs\/heads\//, '');
                return { ours: onto ? await desc(onto) : 'HEAD', theirs: (name ? name + ': ' : '') + await desc('REBASE_HEAD') };
            }
            return { ours: (await this.currentBranch()).name, theirs: await desc(head) };
        }
        return { ours: (await this.currentBranch()).name, theirs: 'Theirs' };
    }
    /** Content of an index stage (1 base, 2 ours, 3 theirs); undefined when the stage is absent. */
    async stage(file: string, n: 1 | 2 | 3) {
        return this.tryRun(['show', `:${n}:${file}`]);
    }
    /** Resolve conflicted paths by taking one side wholesale (deleting the file when that side deleted it). */
    async acceptSide(files: Conflict[], side: ConflictSide) {
        const del = files.filter(f => f[side] === 'Deleted').map(f => f.path);
        const keep = files.filter(f => f[side] !== 'Deleted').map(f => f.path);
        if (keep.length) {
            await this.runPaths(['checkout', `--${side}`], keep);
            await this.runPaths(['add'], keep);
        }
        await this.runPaths(['rm', '-q'], del);
    }
    async merge(ref: string, o: MergeOptions = {}) {
        const args = ['merge'];
        if (o.mode === 'no-ff')
            args.push('--no-ff');
        else if (o.mode === 'ff-only')
            args.push('--ff-only');
        else if (o.mode === 'squash')
            args.push('--squash');
        if (o.noCommit && o.mode !== 'squash')
            args.push('--no-commit');
        if (o.noVerify)
            args.push('--no-verify');
        if (o.unrelated)
            args.push('--allow-unrelated-histories');
        if (o.message && o.message.trim() && o.mode !== 'squash')
            args.push('-m', o.message.trim());
        else
            args.push('--no-edit');
        args.push(ref);
        await this.run(args);
    }
    async upstream() {
        return ((await this.tryRun(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])) || '').trim();
    }
    async unpushed() {
        const up = await this.upstream();
        if (!up)
            return new Set<string>();
        return new Set(((await this.tryRun(['rev-list', `${up}..HEAD`])) || '').split('\n').filter(Boolean));
    }
    async isAncestor(a: string, b: string) {
        try {
            await this.run(['merge-base', '--is-ancestor', a, b]);
            return true;
        }
        catch (e) {
            if (e instanceof GitError && e.code === 1) return false;
            throw e;
        }
    }
    async isDirty() {
        return ((await this.run(['status', '--porcelain', '--untracked-files=no'])).trim().length > 0);
    }
    // ---- writing ----
    async cherryPick(hashes: string[]) {
        for (const h of hashes) {
            const merge = (await this.run(['rev-list', '--parents', '-n1', h])).trim().split(' ').length > 2;
            await this.run(['cherry-pick', ...(merge ? ['-m', '1'] : []), h]);
        }
    }
    async revert(hashes: string[]) {
        for (const h of hashes) {
            const merge = (await this.run(['rev-list', '--parents', '-n1', h])).trim().split(' ').length > 2;
            await this.run(['revert', '--no-edit', ...(merge ? ['-m', '1'] : []), h]);
        }
    }
    async continueOp(op: Operation) {
        if (op === 'merge')
            await this.run(['commit', '--no-edit']);
        else if (op)
            await this.run([op, '--continue']);
    }
    async abortOp(op: Operation) {
        if (op)
            await this.run([op, '--abort']);
    }
    async skipOp(op: Operation) {
        if (op === 'rebase' || op === 'cherry-pick' || op === 'revert')
            await this.run([op, '--skip']);
    }
    /** Non-interactive history rewrite from an explicit todo list. `base` is the first commit NOT rewritten (or '' for --root). */
    async rebaseTodo(base: string, entries: RebaseEntry[]) {
        // The user may have switched branches or committed while the dialog was open.
        // Overwriting Git's todo with an outdated list would silently drop work.
        const history = (await this.run(['rev-list', '--parents', '--first-parent', base ? base + '..HEAD' : 'HEAD', '--']))
            .trim().split('\n').filter(Boolean).map(row => row.split(' '));
        const remaining = new Set(history.map(([hash]) => hash));
        if (!Array.isArray(entries) || !entries.length || entries.length !== remaining.size ||
            history.some(row => row.length > 2) || history.at(-1)?.[1] !== (base || undefined) ||
            entries.some(e => !['pick', 'squash', 'fixup', 'drop'].includes(e?.action) || !remaining.delete(e.hash)))
            throw new GitError('Invalid or outdated rebase plan. Review the current history and try again.');
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmyker-jetvcs-'));
        try {
            const lines: string[] = [];
            entries.forEach((e, i) => {
                lines.push(`${e.action} ${e.hash}`);
                if (e.message !== undefined && e.action !== 'drop') {
                    const f = path.join(tmp, `msg${i}.txt`);
                    fs.writeFileSync(f, e.message.replace(/\s+$/, '') + '\n');
                    lines.push('exec git commit --amend --no-verify -q -F ' + shellPath(f));
                }
            });
            const todo = path.join(tmp, 'todo.txt');
            fs.writeFileSync(todo, lines.join('\n') + '\n');
            const editor = path.join(__dirname, 'seqeditor.js');
            const args = ['rebase', '-i', '--autostash', ...(base ? [base] : ['--root'])];
            await this.run(args, {
                env: {
                    GIT_SEQUENCE_EDITOR: shellPath(process.execPath) + ' ' + shellPath(editor),
                    ELECTRON_RUN_AS_NODE: '1',
                    JETVCS_TODO: todo
                }
            });
        }
        finally {
            // Only remove temp files when the rebase is not paused (paused rebases may still need msg files).
            if (!(await this.opState()))
                fs.rmSync(tmp, { recursive: true, force: true });
        }
    }
    /** Commits oldest-first from `base` (exclusive) to HEAD. */
    async rangeFromBase(base: string): Promise<Array<Commit & { body: string }>> {
        const out = await this.run(['log', '--reverse', '--first-parent', '--no-show-signature', '-z',
            '--format=%H%x00%P%x00%s%x00%B', base ? base + '..HEAD' : 'HEAD', '--']);
        const fields = out.split(F);
        const range = [];
        for (let i = 0; i < fields.length - 1; i += 4) {
            const [hash, parents, subject, body] = fields.slice(i, i + 4);
            range.push({ hash, parents: parents ? parents.split(' ') : [], author: '', email: '', date: 0, refs: [],
                subject, body: body.trim() });
        }
        return range;
    }
    async hasMerges(base: string) {
        return (await this.run(['rev-list', '--merges', '-n1', base ? `${base}..HEAD` : 'HEAD'])).trim().length > 0;
    }
    async patch(hash: string) {
        return this.run(['format-patch', '-1', hash, '--stdout']);
    }
    /** Diff args for what a commit would contain: the index, or (nothing staged) every change vs HEAD. */
    async diffBase(staged: boolean) {
        if (staged)
            return ['--cached'];
        return (await this.tryRun(['rev-parse', '--verify', '--quiet', 'HEAD'])) ? ['HEAD'] : [];
    }
    async untracked() {
        return ((await this.tryRun(['ls-files', '--others', '--exclude-standard', '-z'])) || '').split('\0').filter(Boolean);
    }
    /** What a commit (and its generated message) covers: the staged changes if there are any, otherwise all changes. */
    async commitScope() {
        const files = await this.stagedNumstat();
        if (files.length)
            return { staged: true, files };
        return { staged: false, files: await this.stagedNumstat(false) };
    }
    /**
     * Diff for describing a commit. Each file gets its share of `maxChars` and is shown with as much
     * surrounding code as fits (whole enclosing function, then wider/narrower context), so the reader
     * can tell what the change is for, not only which lines moved. Lock files and generated output are
     * listed but not expanded; untracked files (unstaged scope) are shown with their content.
     */
    async stagedDiff(maxChars = 14000, staged = true) {
        const base = await this.diffBase(staged);
        const args = ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', ...base];
        let stat = await this.run([...args, '--stat']);
        const files = await this.stagedNumstat(staged);
        const noise = (p: string) => /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|go\.sum)$|\.min\.(js|css)$|\.map$|(^|\/)(out|dist|build)\//.test(p);
        const real = files.filter(f => !noise(f.path) && !(f.add === 0 && f.del === 0 && f.status !== 'A'));
        // small changes first so they always get full context; big ones take what is left
        real.sort((a, b) => (a.add + a.del) - (b.add + b.del));
        const skipped = files.filter(f => !real.includes(f)).map(f => f.path);
        const parts = [];
        let left = maxChars;
        for (let i = 0; i < real.length && left > 200; i++) {
            const f = real[i];
            const share = Math.min(left, Math.max(1500, Math.floor(left / (real.length - i))));
            let text = '';
            if (!staged && f.status === 'A' && !(await this.run(['--literal-pathspecs', 'ls-files', '-z', '--', f.path]))) {
                text = untrackedPreview(this.root, f.path, share);
            }
            else {
                for (const ctx of ['-W', '-U15', '-U5', '-U2']) {
                    text = (await this.tryRun([...args, ctx, '--', f.path])) || '';
                    if (text.length <= share)
                        break;
                }
            }
            if (text.length > share)
                text = text.slice(0, share - 16) + '\n... (truncated)';
            parts.push(text);
            left -= text.length;
        }
        if (skipped.length)
            parts.push(`(not shown: ${skipped.join(', ')})`);
        if (!staged) {
            const u = await this.untracked();
            if (u.length)
                stat += `\nNew untracked files:\n${u.slice(0, 50).join('\n')}\n`;
        }
        return { stat, diff: parts.join('\n').slice(0, maxChars) };
    }
    async stagedNumstat(staged = true): Promise<NumStat[]> {
        const base = await this.diffBase(staged);
        const args = ['diff', '--no-ext-diff', '--no-textconv', ...base, '-z'];
        const num = await this.run([...args, '--numstat']);
        const ns = parseNameStatus(await this.run([...args, '--name-status']));
        const st = new Map(ns.map(n => [n.path, n.status]));
        const res = [];
        // numstat -z: "a\td\tpath\0" (renames: "a\td\t\0old\0new\0")
        const t = num.split('\0');
        for (let i = 0; i < t.length; i++) {
            if (!t[i])
                continue;
            const m = t[i].match(/^(\d+|-)\t(\d+|-)\t(.*)$/s);
            if (!m)
                continue;
            let p = m[3];
            if (!p) {
                i += 2;
                p = t[i];
            }
            res.push({ add: m[1] === '-' ? 0 : +m[1], del: m[2] === '-' ? 0 : +m[2], path: p, status: st.get(p) || 'M' });
        }
        if (!staged)
            for (const u of await this.untracked())
                res.push({ add: 0, del: 0, path: u, status: 'A' });
        return res;
    }
    async commitDiff(hash: string, maxChars = 20000) {
        return (await this.run(['show', '--no-color', '--no-ext-diff', '--no-textconv', '--diff-merges=first-parent', '-U2', '--format=%B', hash, '--'])).slice(0, maxChars);
    }
}

function readTrim(file: string): string {
    try {
        return fs.readFileSync(file, 'utf8').trim();
    } catch {
        return '';
    }
}

export function parseNameStatus(out: string): FileChange[] {
    const t = out.split('\0');
    const res = [];
    for (let i = 0; i < t.length; i++) {
        const s = t[i];
        if (!s)
            continue;
        const status = s[0];
        const renamed = status === 'R' || status === 'C';
        const oldPath = renamed ? t[++i] : undefined;
        const path = t[++i];
        if (!path || (renamed && !oldPath)) throw new GitError('Incomplete Git name-status record.');
        res.push(renamed ? { status, oldPath, path } : { status, path });
    }
    return res;
}
