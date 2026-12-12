"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.Git = exports.GitError = void 0;
exports.parseNameStatus = parseNameStatus;
const child_process_1 = require("child_process");
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
class GitError extends Error {
    stdout;
    stderr;
    code;
    constructor(message, stdout = '', stderr = '', code = undefined) {
        super(message);
        this.stdout = stdout;
        this.stderr = stderr;
        this.code = code;
    }
}
exports.GitError = GitError;
function filterError(message) {
    return new GitError(message, '', '', 'LOG_FILTER');
}
function dateBoundary(day, end) {
    const midnight = new Date(day + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+midnight) || midnight.toISOString().slice(0, 10) !== day)
        throw filterError('Enter a valid calendar date.');
    const local = new Date(day + (end ? 'T23:59:59' : 'T00:00:00'));
    return '@' + (local.getTime() / 1000);
}
const SEP = '\x1e';
const F = '\x00';
class Git {
    root;
    constructor(root) {
        this.root = root;
    }
    static async findRoot(dir) {
        try {
            const out = await new Git(dir).run(['rev-parse', '--show-toplevel']);
            return out.trim() || undefined;
        }
        catch {
            return undefined;
        }
    }
    run(args, opts = {}) {
        return new Promise((resolve, reject) => {
            const child = (0, child_process_1.execFile)('git', args, {
                cwd: this.root,
                maxBuffer: opts.maxBuffer ?? 256 * 1024 * 1024,
                env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_PAGER: 'cat', ...(opts.env || {}) },
                encoding: 'utf8'
            }, (err, stdout, stderr) => {
                if (err) {
                    const msg = (stderr || stdout || err.message).toString().trim();
                    reject(new GitError(msg, stdout.toString(), stderr.toString(), err.code));
                }
                else
                    resolve(stdout.toString());
            });
            if (opts.input !== undefined) {
                child.stdin?.write(opts.input);
            }
            child.stdin?.end();
        });
    }
    /** Raw bytes of a command's stdout (binary-safe, e.g. images in `git show`). */
    runBuffer(args) {
        return new Promise((resolve, reject) => {
            (0, child_process_1.execFile)('git', args, { cwd: this.root, maxBuffer: 256 * 1024 * 1024, encoding: 'buffer', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => err ? reject(new GitError(stderr.toString().trim() || err.message)) : resolve(stdout));
        });
    }
    async tryRun(args) {
        try {
            return await this.run(args);
        }
        catch {
            return undefined;
        }
    }
    /** Runs `args` on `paths`; large sets go through stdin (or batches) instead of one huge argv. */
    async runPaths(args, paths, stdin = true) {
        if (!paths.length)
            return;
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
            if (e.code === 1)
                return true;
            throw e;
        }
    }
    // ---- reading ----
    async gitDir() {
        const d = (await this.run(['rev-parse', '--git-dir'])).trim();
        return path.isAbsolute(d) ? d : path.join(this.root, d);
    }
    async currentBranch() {
        const hash = ((await this.tryRun(['rev-parse', 'HEAD'])) || '').trim();
        const name = ((await this.tryRun(['symbolic-ref', '--quiet', '--short', 'HEAD'])) || '').trim();
        return { name: name || (hash ? hash.slice(0, 8) : ''), detached: !name, hash };
    }
    async remotes() {
        return ((await this.tryRun(['remote'])) || '').split('\n').filter(Boolean);
    }
    async branches() {
        const fmt = ['%(refname)', '%(refname:short)', '%(objectname)', '%(upstream:short)', '%(upstream:track)', '%(HEAD)'].join('%00');
        const out = await this.run(['for-each-ref', `--format=${fmt}`, 'refs/heads', 'refs/remotes']);
        const res = [];
        for (const line of out.split('\n')) {
            if (!line)
                continue;
            const [full, name, hash, upstream, track, head] = line.split(F);
            if (full.endsWith('/HEAD'))
                continue;
            res.push({ full, name, hash, upstream, track, current: head === '*', remote: full.startsWith('refs/remotes/') });
        }
        return res;
    }
    async tags() {
        return ((await this.tryRun(['tag', '--sort=-creatordate'])) || '').split('\n').filter(Boolean);
    }
    parseRefs(d, remotes) {
        const refs = [];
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
    async log(opts) {
        const fmt = ['%H', '%P', '%an', '%ae', '%at', '%D', '%s'].join('%x00') + '%x1e';
        const args = ['log', '--topo-order', `-n${opts.limit}`, `--format=${fmt}`, '--decorate=short'];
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
            args.push(...opts.revs);
        else
            args.push('--all');
        args.push('--');
        if (file) args.push(':(top,literal)' + file);
        let out;
        try {
            out = await this.run(args, regex && opts.search ? { env: { LC_MESSAGES: 'C' } } : {});
        }
        catch (e) {
            if (regex && opts.search && /command line, |regular expression/i.test(e.message))
                throw filterError('Invalid regular expression. ' + e.message.replace(/^fatal: /, ''));
            if (/does not have any commits|bad default revision|unknown revision/.test(e.message))
                return [];
            throw e;
        }
        const remotes = await this.remotes();
        const commits = [];
        for (const rec of out.split(SEP)) {
            const r = rec.replace(/^\n/, '');
            if (!r)
                continue;
            const [hash, parents, author, email, date, refs, subject] = r.split(F);
            commits.push({ hash, parents: parents ? parents.split(' ') : [], author, email, date: +date, refs: this.parseRefs(refs, remotes), subject: subject ?? '' });
        }
        return commits;
    }
    /** Commits that changed lines [start, end] (1-based, inclusive) of `file`, newest first. */
    async lineHistory(file, start, end) {
        return (await this.run(['log', '-L', `${start},${end}:${file}`, '--format=%H', '-s'])).split('\n').filter(l => /^[0-9a-f]{40}$/.test(l));
    }
    async fileHistory(file) {
        return (await this.run(['log', '--follow', '--format=%H', '--', file])).split('\n').filter(Boolean);
    }
    /** First changed line range (1-based start, count) on the new side of `file` in commit `hash`. */
    async firstChange(hash, file) {
        const out = (await this.tryRun(['show', '--format=', '-U0', '--no-color', '-m', '--first-parent', hash, '--', file])) || '';
        const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/m.exec(out);
        return m ? { start: +m[1], count: m[2] === undefined ? 1 : +m[2] } : undefined;
    }
    async authors() {
        const out = (await this.tryRun(['shortlog', '-sn', '--all', 'HEAD'])) || '';
        return out.split('\n').map(l => l.replace(/^\s*\d+\s+/, '')).filter(Boolean).slice(0, 50);
    }
    async commitBody(hash) {
        const out = await this.run(['show', '-s', '--format=%B%x00%cn%x00%ct', hash]);
        const [body, committer, ct] = out.split(F);
        return { body: body.trim(), committer, committerDate: +ct };
    }
    async changedFiles(hash) {
        const out = await this.run(['diff-tree', '-r', '--no-commit-id', '--name-status', '-z', '-M', '--root', '-m', '--first-parent', hash]);
        return parseNameStatus(out);
    }
    async compareBranches(base, tip, preferNonempty = false) {
        const output = await this.run(['rev-list', '--left-right', '--count', base.hash + '...' + tip.hash, '--']);
        const counts = output.trim().split(/\s+/).map(Number);
        const pair = [base, tip];
        if (preferNonempty && counts[1] === 0 && counts[0] > 0) {
            pair.reverse();
            counts.reverse();
        }
        return { root: this.root, refs: pair.map(b => b.full), names: pair.map(b => b.name),
            hashes: pair.map(b => b.hash), counts };
    }
    async branchFileComparison(base, tip, mode) {
        let leftHash = base;
        if (mode === 'changes') {
            let ancestors;
            try {
                ancestors = (await this.run(['merge-base', '--all', base, tip])).trim().split(/\s+/);
            } catch (e) {
                if (e.code !== 1) throw e;
                throw new Error('No common ancestor is available. Choose Branch tips to compare these revisions directly.');
            }
            if (ancestors.length !== 1)
                throw new Error('These branches have multiple merge bases. Choose Branch tips to compare them directly.');
            leftHash = ancestors[0];
        }
        return { leftHash, files: await this.filesBetween(leftHash, tip) };
    }
    async filesBetween(base, tip) {
        return parseNameStatus(await this.run(['diff', '--name-status', '-z', '-M', base, tip, '--']));
    }
    async filesVsWorktree(hash) {
        return parseNameStatus(await this.run(['diff', '--name-status', '-z', '-M', hash]));
    }
    async lsTree(hash) {
        return (await this.run(['ls-tree', '-r', '--name-only', '-z', hash])).split('\0').filter(Boolean);
    }
    /** Read revision bytes. An unstaged addition can have no entry in the index. */
    async showBytes(ref, file) {
        try {
            return await this.runBuffer(['show', `${ref}:${file}`]);
        }
        catch (e) {
            if (ref) throw e;
            return new Uint8Array(0);
        }
    }
    async show(ref, file) {
        try {
            return await this.run(['show', `${ref}:${file}`]);
        }
        catch {
            return '';
        }
    }
    async status() {
        const out = await this.run(['status', '--porcelain=v2', '-z', '--untracked-files=all']);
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
                const entry = { index: p[1][0], work: p[1][1], headBlob: p[6], indexBlob: p[7],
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
    async opState() {
        const g = await this.gitDir();
        const has = (n) => fs.existsSync(path.join(g, n));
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
    async conflicts() {
        const out = (await this.tryRun(['ls-files', '-u', '-z'])) || '';
        const stages = new Map();
        for (const rec of out.split('\0')) {
            const m = /^\d+ [0-9a-f]+ (\d)\t(.*)$/s.exec(rec);
            if (!m)
                continue;
            if (!stages.has(m[2]))
                stages.set(m[2], new Set());
            stages.get(m[2]).add(+m[1]);
        }
        const side = (s, n) => !s.has(n) ? 'Deleted' : !s.has(1) ? 'Added' : 'Modified';
        return [...stages].map(([p, s]) => ({ path: p, ours: side(s, 2), theirs: side(s, 3) }));
    }
    /** Human labels for the two sides of the current conflict. */
    async conflictLabels() {
        const g = await this.gitDir();
        const desc = async (ref) => ((await this.tryRun(['log', '-1', '--format=%h %s', ref])) || ref).trim();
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
    async stage(file, n) {
        return this.tryRun(['show', `:${n}:${file}`]);
    }
    /** Resolve conflicted paths by taking one side wholesale (deleting the file when that side deleted it). */
    async acceptSide(files, side) {
        const del = files.filter(f => f[side] === 'Deleted').map(f => f.path);
        const keep = files.filter(f => f[side] !== 'Deleted').map(f => f.path);
        if (keep.length) {
            await this.runPaths(['checkout', `--${side}`], keep);
            await this.runPaths(['add'], keep);
        }
        await this.runPaths(['rm', '-q'], del);
    }
    async merge(ref, o = {}) {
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
            return new Set();
        return new Set(((await this.tryRun(['rev-list', `${up}..HEAD`])) || '').split('\n').filter(Boolean));
    }
    async isAncestor(a, b) {
        try {
            await this.run(['merge-base', '--is-ancestor', a, b]);
            return true;
        }
        catch {
            return false;
        }
    }
    async isDirty() {
        return ((await this.run(['status', '--porcelain', '--untracked-files=no'])).trim().length > 0);
    }
    // ---- writing ----
    async cherryPick(hashes) {
        for (const h of hashes) {
            const merge = (await this.run(['rev-list', '--parents', '-n1', h])).trim().split(' ').length > 2;
            await this.run(['cherry-pick', ...(merge ? ['-m', '1'] : []), h]);
        }
    }
    async revert(hashes) {
        for (const h of hashes) {
            const merge = (await this.run(['rev-list', '--parents', '-n1', h])).trim().split(' ').length > 2;
            await this.run(['revert', '--no-edit', ...(merge ? ['-m', '1'] : []), h]);
        }
    }
    async continueOp(op) {
        if (op === 'merge')
            await this.run(['commit', '--no-edit']);
        else if (op)
            await this.run([op, '--continue']);
    }
    async abortOp(op) {
        if (op)
            await this.run([op, '--abort']);
    }
    async skipOp(op) {
        if (op === 'rebase' || op === 'cherry-pick' || op === 'revert')
            await this.run([op, '--skip']);
    }
    /** Non-interactive history rewrite from an explicit todo list. `base` is the first commit NOT rewritten (or '' for --root). */
    async rebaseTodo(base, entries) {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmyker-jetvcs-'));
        try {
            const lines = [];
            entries.forEach((e, i) => {
                lines.push(`${e.action} ${e.hash}`);
                if (e.message !== undefined && e.action !== 'drop') {
                    const f = path.join(tmp, `msg${i}.txt`);
                    fs.writeFileSync(f, e.message.replace(/\s+$/, '') + '\n');
                    lines.push(`exec git commit --amend --no-verify -q -F "${f.replace(/\\/g, '/')}"`);
                }
            });
            const todo = path.join(tmp, 'todo.txt');
            fs.writeFileSync(todo, lines.join('\n') + '\n');
            const editor = path.join(__dirname, 'seqeditor.js');
            const args = ['rebase', '-i', '--autostash', ...(base ? [base] : ['--root'])];
            await this.run(args, {
                env: {
                    GIT_SEQUENCE_EDITOR: `"${process.execPath}" "${editor}"`,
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
    async rangeFromBase(base) {
        const out = await this.run(['log', '--reverse', '--first-parent', '--format=%H%x00%P%x00%s%x00%B%x1e', base ? `${base}..HEAD` : 'HEAD']);
        return out.split(SEP).map(r => r.replace(/^\n/, '')).filter(Boolean).map(r => {
            const [hash, parents, subject, body] = r.split(F);
            return { hash, parents: parents ? parents.split(' ') : [], author: '', email: '', date: 0, refs: [], subject, ...{ body: (body || '').trim() } };
        });
    }
    async hasMerges(base) {
        return (await this.run(['rev-list', '--merges', '-n1', base ? `${base}..HEAD` : 'HEAD'])).trim().length > 0;
    }
    async patch(hash) {
        return this.run(['format-patch', '-1', hash, '--stdout']);
    }
    /** Diff args for what a commit would contain: the index, or (nothing staged) every change vs HEAD. */
    async diffBase(staged) {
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
        let stat = await this.run(['diff', ...base, '--stat', '--no-color']);
        const files = await this.stagedNumstat(staged);
        const noise = (p) => /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|go\.sum)$|\.min\.(js|css)$|\.map$|(^|\/)(out|dist|build)\//.test(p);
        const real = files.filter(f => !noise(f.path) && !(f.add === 0 && f.del === 0 && f.status !== 'A'));
        // small changes first so they always get full context; big ones take what is left
        real.sort((a, b) => (a.add + a.del) - (b.add + b.del));
        const skipped = files.filter(f => !real.includes(f)).map(f => f.path);
        const parts = [];
        let left = maxChars;
        for (let i = 0; i < real.length && left > 200; i++) {
            const f = real[i];
            const share = Math.max(1500, Math.floor(left / (real.length - i)));
            let text = '';
            if (!staged && f.status === 'A' && !(await this.tryRun(['ls-files', '--', f.path]))) {
                try {
                    text = `new file ${f.path}:\n${fs.readFileSync(path.join(this.root, f.path), 'utf8')}`;
                }
                catch { /* unreadable */ }
            }
            else {
                for (const ctx of ['-W', '-U15', '-U5', '-U2']) {
                    text = (await this.tryRun(['diff', ...base, '--no-color', ctx, '--', f.path])) || '';
                    if (text.length <= share)
                        break;
                }
            }
            if (text.length > share)
                text = text.slice(0, share) + '\n... (truncated)';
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
        return { stat, diff: parts.join('\n') };
    }
    async stagedNumstat(staged = true) {
        const base = await this.diffBase(staged);
        const num = await this.run(['diff', ...base, '--numstat', '-z']);
        const ns = parseNameStatus(await this.run(['diff', ...base, '--name-status', '-z']));
        const st = new Map(ns.map(n => [n.path, n.status]));
        const res = [];
        // numstat -z: "a\td\tpath\0" (renames: "a\td\t\0old\0new\0")
        const t = num.split('\0');
        for (let i = 0; i < t.length; i++) {
            if (!t[i])
                continue;
            const m = t[i].match(/^(\d+|-)\t(\d+|-)\t(.*)$/);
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
    async commitDiff(hash, maxChars = 20000) {
        return (await this.run(['show', '--no-color', '-U2', '--format=%B', hash])).slice(0, maxChars);
    }
}
exports.Git = Git;
function readTrim(f) { try {
    return fs.readFileSync(f, 'utf8').trim();
}
catch {
    return '';
} }
function parseNameStatus(out) {
    const t = out.split('\0');
    const res = [];
    for (let i = 0; i < t.length; i++) {
        const s = t[i];
        if (!s)
            continue;
        const c = s[0];
        if (c === 'R' || c === 'C') {
            res.push({ status: c, oldPath: t[i + 1], path: t[i + 2] });
            i += 2;
        }
        else {
            res.push({ status: c, path: t[++i] });
        }
    }
    return res;
}
