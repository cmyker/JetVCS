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
exports.JetVCSProvider = exports.RevFileSystem = void 0;
exports.revUri = revUri;
exports.generateCommitMessage = generateCommitMessage;
const vscode = __importStar(require("vscode"));
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const git_1 = require("./git");
const mergetool_1 = require("./mergetool");
const graph_1 = require("./graph");
const diff3_1 = require("./diff3");
const message_1 = require("./message");
const github_1 = require("./github");
const PAGE = 400;
const isStaged = (s) => s.index !== '.' && s.index !== ' ' && s.index !== '?' && !s.conflicted;
const isChanged = (s) => s.work !== '.' && s.work !== ' ';
const { updateSelected } = require('./updateSelected');
const { updateBranch } = require('./updateBranch');
const { reviewEntry, reviewPatch, applyReviewHunk, setReviewInclusion } = require('./commitReview');
const { commitRangeFiles } = require('./commitRange');
const { commitMessages } = require('./commitMessages');

// Read pre-rename user settings until they are explicitly set under JetVCS.
function setting(key, fallback) {
    const current = vscode.workspace.getConfiguration('cmykerJetVCS');
    const config = current.inspect(key);
    if ([config?.workspaceFolderValue, config?.workspaceValue, config?.globalValue].some(v => v !== undefined))
        return current.get(key, fallback);
    return vscode.workspace.getConfiguration('cmykerJetGit').get(key, current.get(key, fallback));
}
const SCHEME = 'cmyker-jetvcs';
const isRevision = uri => uri?.scheme === SCHEME || uri?.scheme === 'cmyker-jetgit';
function revUri(root, ref, file) {
    // ref '' = index, 'EMPTY' = empty document
    return vscode.Uri.from({ scheme: SCHEME, path: '/' + file, query: JSON.stringify({ root, ref }) });
}
// A path alone would reuse an open editor's stale index after staging or committing.
function blobUri(root, blob, file) {
    if (!blob || /^0+$/.test(blob)) return revUri(root, 'EMPTY', file);
    return vscode.Uri.from({ scheme: SCHEME, path: '/' + file, query: JSON.stringify({ root, blob }) });
}
/**
 * Read-only file system for `cmyker-jetvcs:` revision URIs. Serving bytes (not text) lets VS Code open any file type
 * from history in its proper viewer: images, PDFs, media — and image diffs side by side.
 */
class RevFileSystem {
    cache = new Map();
    emitter = new vscode.EventEmitter();
    onDidChangeFile = this.emitter.event;
    async bytes(uri) {
        const key = uri.toString();
        const hit = this.cache.get(key);
        if (hit)
            return hit;
        const { root, ref, blob } = JSON.parse(uri.query);
        const git = new git_1.Git(root);
        let data;
        if (blob !== undefined) {
            if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(blob)) throw vscode.FileSystemError.FileNotFound(uri);
            data = await git.runBuffer(['cat-file', 'blob', blob]);
        } else {
            data = ref === 'EMPTY' ? new Uint8Array(0) : await git.showBytes(ref, uri.path.slice(1));
        }
        // index ('') content can change; commit content can't
        if (ref !== '') {
            this.cache.set(key, data);
            if (this.cache.size > 200)
                this.cache.delete(this.cache.keys().next().value);
        }
        return data;
    }
    async stat(uri) {
        return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: (await this.bytes(uri)).byteLength, permissions: vscode.FilePermission.Readonly };
    }
    readFile(uri) { return this.bytes(uri); }
    watch() { return new vscode.Disposable(() => { }); }
    readDirectory() { return []; }
    createDirectory() { throw vscode.FileSystemError.NoPermissions(); }
    writeFile() { throw vscode.FileSystemError.NoPermissions(); }
    delete() { throw vscode.FileSystemError.NoPermissions(); }
    rename() { throw vscode.FileSystemError.NoPermissions(); }
}
exports.RevFileSystem = RevFileSystem;
/** True when the file looks binary (a NUL byte in its first 8 KB), like git's own check. */
function isBinaryFile(file) {
    try {
        const fd = fs.openSync(file, 'r');
        try {
            const buf = Buffer.alloc(8000);
            const n = fs.readSync(fd, buf, 0, buf.length, 0);
            return buf.subarray(0, n).includes(0);
        }
        finally {
            fs.closeSync(fd);
        }
    }
    catch {
        return false;
    }
}
class JetVCSProvider {
    ctx;
    static viewType = 'cmykerJetVCS.log';
    views = new Set();
    active;
    commitView;
    pendingMerge;
    pendingConflictRoot;
    logView;
    roots = [];
    repoIdx = 0;
    limit = PAGE;
    filter = { branch: null, search: '', author: '' };
    pendingFocus = '';
    pending = new Map();
    modalId = 0;
    fileComparisons = new WeakMap();
    busy = false;
    activeSyncs = [];
    refreshTimer;
    refreshing;
    refreshAgain = false;
    authorsCache = new Map();
    badge;
    constructor(ctx) {
        this.ctx = ctx;
    }
    get git() {
        return this.roots[this.repoIdx] ? new git_1.Git(this.roots[this.repoIdx]) : undefined;
    }
    get iconDir() {
        return vscode.Uri.joinPath(this.ctx.extensionUri, 'node_modules', '@vscode', 'codicons', 'dist');
    }
    resolveWebviewView(view) {
        this.views.add(view);
        this.active = view;
        if (view.viewType !== JetVCSProvider.viewType) view.badge = this.badge;
        view.onDidDispose(() => {
            this.views.delete(view);
            if (this.commitView === view) this.commitView = undefined;
            if (this.logView === view) this.logView = undefined;
        });
        view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.ctx.extensionUri, 'media'), this.iconDir] };
        view.webview.html = this.html(view.webview, view.viewType === 'cmykerJetVCS.commit' ? 'commit' : view.viewType === 'cmykerJetVCS.side' ? 'side' : 'panel');
        view.webview.onDidReceiveMessage(async m => {
            this.active = view;
            try {
                await this.onMessage(m, view);
            } catch (e) {
                const message = String(e?.message || e);
                if (m.type === 'branchFilesDiff')
                    return view.webview.postMessage({ type: 'branchFiles', id: m.id, error: message });
                vscode.window.showErrorMessage(message);
            }
        });
        view.onDidChangeVisibility(() => {
            if (view.visible) {
                this.showSyncProgress();
                this.refresh();
            }
        });
    }
    html(w, mode) {
        const nonce = [...Array(24)].map(() => Math.random().toString(36)[2]).join('');
        const u = (f) => w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', f));
        return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src ${w.cspSource}; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${w.asWebviewUri(vscode.Uri.joinPath(this.iconDir, 'codicon.css'))}">
<link rel="stylesheet" href="${u('main.css')}">
<link rel="stylesheet" href="${u('logFilters.css')}">
${mode === 'commit' ? '<link rel="stylesheet" href="' + u('commitReview.css') + '">' : ''}
</head><body><div id="app" data-mode="${mode}"></div>
<script nonce="${nonce}" src="${u('logFilters.js')}"></script>
${mode === 'commit' ? `<script nonce="${nonce}" src="${u('commitReview.js')}"></script>` : ''}
<script nonce="${nonce}" src="${u('main.js')}"></script></body></html>`;
    }
    post(msg) {
        if (msg.type === 'modal') {
            (this.active && this.views.has(this.active) ? this.active : [...this.views][0])?.webview.postMessage(msg);
            return;
        }
        for (const v of this.views)
            if (v.visible)
                v.webview.postMessage(msg);
    }
    // ---------- state ----------
    async discoverRepos() {
        const found = new Set();
        for (const f of vscode.workspace.workspaceFolders || []) {
            const r = await git_1.Git.findRoot(f.uri.fsPath);
            if (r)
                found.add(r);
        }
        this.roots = [...found];
        if (this.repoIdx >= this.roots.length)
            this.repoIdx = 0;
    }
    scheduleRefresh() {
        clearTimeout(this.refreshTimer);
        this.refreshTimer = setTimeout(() => this.refresh(), 700);
    }
    /** Coalesces overlapping refreshes: at most one runs, and one more follows if requested meanwhile. */
    async refresh() {
        if (!this.views.size || this.busy)
            return;
        clearTimeout(this.refreshTimer);
        if (this.refreshing) {
            this.refreshAgain = true;
            return this.refreshing;
        }
        this.refreshing = (async () => {
            do {
                this.refreshAgain = false;
                await this.doRefresh();
            } while (this.refreshAgain);
        })().finally(() => { this.refreshing = undefined; });
        return this.refreshing;
    }
    async doRefresh() {
        await this.discoverRepos();
        const git = this.git;
        if (!git) {
            this.setBadge([]);
            this.post({ type: 'state', state: { noRepo: true } });
            return;
        }
        // nothing on screen: only the badge needs updating, the full state is rebuilt when a view becomes visible
        if (![...this.views].some(v => v.visible)) {
            try {
                this.setBadge(await git.status());
            }
            catch { /* keep the last badge */ }
            return;
        }
        try {
            const visible = [...this.views].filter(view => view.visible);
            if (visible.every(view => view.viewType === 'cmykerJetVCS.commit')) {
                const [entries, current, conflicts, op] = await Promise.all([
                    git.status(), git.currentBranch(), git.conflicts(), git.opState()
                ]);
                const state = { repos: this.roots.map(root => ({ root, name: path.basename(root) })),
                    repo: this.repoIdx, current, conflicts, op, labels: conflicts.length ? await git.conflictLabels() : null,
                    status: entries.map(e => ({ ...e, staged: isStaged(e), changed: isChanged(e) })) };
                this.setBadge(state.status);
                for (const view of visible) view.webview.postMessage({ type: 'state', state });
                return;
            }
            const state = await this.buildState(git);
            this.setBadge(state.status);
            this.post({ type: 'state', state });
            if (this.logView?.visible && this.pendingConflictRoot === git.root && git.root === this.git?.root) {
                this.pendingConflictRoot = undefined;
                this.logView.webview.postMessage({ type: 'modal', id: 0, kind: 'conflicts', data: {} });
            }
        }
        catch (e) {
            this.post({ type: 'error', message: e.message });
        }
    }
    /** Number of files in Changes / Staged Changes on the JetVCS icon (activity bar and panel tab). */
    setBadge(status) {
        const n = status.length;
        const staged = status.filter(s => isStaged(s)).length;
        const changed = status.filter(s => isChanged(s) || s.conflicted).length;
        this.badge = n ? { value: n, tooltip: `${n} changed file${n === 1 ? '' : 's'} (${changed} in Changes, ${staged} staged)` } : undefined;
        for (const v of this.views)
            if (v.viewType !== JetVCSProvider.viewType) v.badge = this.badge;
    }
    /** `shortlog --all` walks the whole history: serve it from cache and revalidate in the background. */
    async authors(git) {
        const c = this.authorsCache.get(git.root);
        const load = () => git.authors().then(list => { this.authorsCache.set(git.root, { at: Date.now(), list }); return list; });
        if (!c)
            return load();
        if (Date.now() - c.at > 5 * 60_000) {
            c.at = Date.now();
            load().catch(() => { });
        }
        return c.list;
    }
    async buildState(git) {
        const f = this.filter;
        let revs;
        if (f.branch === 'HEAD')
            revs = ['HEAD'];
        else if (f.branch)
            revs = [f.branch];
        let search = f.search.trim();
        let focus = '';
        if (!f.regex && /^[0-9a-f]{4,40}$/i.test(search)) {
            const full = ((await git.tryRun(['rev-parse', '--verify', '--quiet', search + '^{commit}'])) || '').trim();
            if (full) {
                focus = full;
                search = '';
            }
        }
        const [cur, branches, tags, remotes, op, upstream, unpushed, status, authors, conflicts] = await Promise.all([
            git.currentBranch(), git.branches(), git.tags(), git.remotes(), git.opState(), git.upstream(),
            git.unpushed(), git.status(), this.authors(git), git.conflicts()
        ]);
        const comparison = f.comparison;
        let missingBranch = false;
        if (comparison) {
            const [base, tip] = comparison.refs.map(ref => branches.find(b => b.full === ref));
            missingBranch = comparison.root !== git.root || !base || !tip;
            if (!missingBranch) {
                if (base.hash !== comparison.hashes[0] || tip.hash !== comparison.hashes[1])
                    f.comparison = await git.compareBranches(base, tip);
                revs = [base.hash + '..' + tip.hash];
            }
        }
        if (f.hashes)
            revs = f.hashes.length ? f.hashes : ['--no-walk'];
        let commits = [], filterError;
        if (!missingBranch && (!f.hashes || f.hashes.length)) {
            try {
                commits = await git.log({ limit: this.limit + 1, revs, search, author: f.author, noWalk: !!f.hashes, filters: f });
            } catch (e) {
                if (e.code !== 'LOG_FILTER') throw e;
                filterError = e.message;
            }
        }
        const hasMore = commits.length > this.limit;
        if (hasMore)
            commits.pop();
        const filtered = !!(search || f.author || f.path || f.since || f.until || f.hashes || comparison);
        if (this.pendingFocus) {
            focus = this.pendingFocus;
            this.pendingFocus = '';
        }
        const graph = filtered ? null : (0, graph_1.computeGraph)(commits);
        // reachability from HEAD within the loaded window
        const byHash = new Map(commits.map(c => [c.hash, c]));
        const reach = new Set();
        const stack = cur.hash ? [cur.hash] : [];
        while (stack.length) {
            const h = stack.pop();
            if (reach.has(h))
                continue;
            reach.add(h);
            const c = byHash.get(h);
            if (c)
                stack.push(...c.parents);
        }
        const hasUp = !!upstream;
        // commits to push: vs upstream, or (no upstream yet) commits not on any remote
        const ahead = hasUp ? unpushed.size
            : cur.hash ? +(((await git.tryRun(['rev-list', '--count', 'HEAD', '--not', '--remotes'])) || '0').trim()) : 0;
        const curB = branches.find(b => b.current);
        const behind = +(/behind (\d+)/.exec(curB?.track || '')?.[1] || 0);
        const rows = commits.map((c, i) => ({
            hash: c.hash, parents: c.parents, author: c.author, email: c.email, date: c.date, refs: c.refs, subject: c.subject,
            graph: graph ? graph[i] : { col: 0, color: 0, width: 1, edges: [] },
            inHead: reach.has(c.hash),
            pushed: hasUp && reach.has(c.hash) && !unpushed.has(c.hash)
        }));
        return {
            repos: this.roots.map(r => ({ root: r, name: path.basename(r) })), repo: this.repoIdx,
            current: cur, branches, tags, remotes, op, upstream, authors, sync: { ahead, behind, hasUpstream: hasUp, canPush: !!remotes.length && !cur.detached, canShare: !remotes.length },
            conflicts, labels: conflicts.length ? await git.conflictLabels() : null,
            commits: rows, hasMore, filter: f, filterError, focus, filtered, missingBranch,
            favorites: this.ctx.workspaceState.get('jetvcs.favorites:' + git.root, []),
            status: status.map(s => ({ ...s, staged: isStaged(s), changed: isChanged(s) }))
        };
    }
    // ---------- message handling ----------
    async onMessage(m, view) {
        const git = this.git;
        const dedicated = view.viewType === 'cmykerJetVCS.commit';
        if (dedicated && m.root && m.root !== git?.root) return view.webview.postMessage({ type: 'reviewDone' });
        if (dedicated && this.busy && ['reviewAction', 'commit'].includes(m.type))
            return view.webview.postMessage({ type: 'reviewDone' });
        switch (m.type) {
            case 'ready':
                if (view.viewType === JetVCSProvider.viewType) this.logView = view;
                if (dedicated) {
                    this.commitView = view;
                    this.deliverMergeMessage();
                }
                this.showSyncProgress();
                return this.refresh();
            case 'refresh': return this.refresh();
            case 'loadMore':
                this.limit += PAGE;
                return this.refresh();
            case 'setFilter':
                this.filter = { ...this.filter, ...m.filter };
                if ('branch' in m.filter) delete this.filter.comparison;
                this.limit = PAGE;
                return this.refresh();
            case 'selectRepo':
                this.repoIdx = m.index;
                this.limit = PAGE;
                this.filter = { branch: null, search: '', author: '' };
                return this.refresh();
            case 'clearHistory':
                this.filter = { ...this.filter, hashes: null, label: '' };
                this.limit = PAGE;
                return this.refresh();
            case 'modalResult': {
                const p = this.pending.get(m.id);
                if (p) {
                    this.pending.delete(m.id);
                    p.resolve(m.value);
                }
                return;
            }
            case 'closeBranchFiles':
                if (this.fileComparisons.get(view)?.id === m.id) this.fileComparisons.delete(view);
                return;
            case 'share': return this.share();
        }
        if (!git)
            return;
        switch (m.type) {
            case 'favorite': {
                if (m.root !== git.root || typeof m.ref !== 'string' || !/^refs\/(heads|remotes)\//.test(m.ref)) return;
                const key = 'jetvcs.favorites:' + git.root;
                const favorites = new Set(this.ctx.workspaceState.get(key, []));
                if (m.add) favorites.add(m.ref);
                else favorites.delete(m.ref);
                await this.ctx.workspaceState.update(key, [...favorites]);
                return this.refresh();
            }
            case 'revealActiveFile': {
                // A focused webview can leave activeTextEditor unset. A diff tab still
                // identifies its working copy, even when focus was on the original.
                const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
                const uri = input?.modified || vscode.window.activeTextEditor?.document.uri || input?.uri;
                let file;
                if (uri?.scheme === 'file') {
                    const inside = p => p !== '..' && !p.startsWith('..' + path.sep) && !path.isAbsolute(p);
                    let relative = path.relative(git.root, uri.fsPath);
                    if (!inside(relative)) {
                        const parent = await fs.promises.realpath(path.dirname(uri.fsPath)).catch(() => undefined);
                        if (parent) relative = path.relative(git.root, path.join(parent, path.basename(uri.fsPath)));
                    }
                    if (inside(relative)) file = relative.split(path.sep).join('/');
                } else if (isRevision(uri) && JSON.parse(uri.query).root === git.root) {
                    file = uri.path.slice(1);
                }
                if (!file) return vscode.window.showInformationMessage('Open a file from the selected repository first.');
                return view.webview.postMessage({ type: 'revealFile', root: git.root, file });
            }
            case 'stash': {
                if (!dedicated || m.root !== git.root || this.busy) return;
                const command = new Map([
                    ['view', 'git.stashView'], ['tracked', 'git.stash'], ['all', 'git.stashIncludeUntracked'],
                    ['staged', 'git.stashStaged'], ['apply', 'git.stashApply'], ['pop', 'git.stashPop']
                ]).get(m.action);
                if (!command) return;
                // Let VS Code own the prompts and multi-file editor. Never fall back
                // to a different repository when the built-in Git provider is off.
                const ext = vscode.extensions.getExtension('vscode.git');
                const api = await ext?.activate();
                if (!api?.enabled) return vscode.window.showWarningMessage('Enable the built-in Git extension to use stash actions.');
                // Git resolves workspace symlinks (e.g. /var → /private/var on macOS).
                const realRoot = await fs.promises.realpath(git.root);
                const repositories = api.getAPI(1).repositories;
                const roots = await Promise.all(repositories.map(r => fs.promises.realpath(r.rootUri.fsPath).catch(() => undefined)));
                const repo = repositories.find((_, i) => roots[i] === realRoot);
                if (!repo) return vscode.window.showWarningMessage('Open the selected repository in VS Code Source Control to use stash actions.');
                if (git.root !== this.git?.root || this.busy) return;
                return this.guard(git, 'JetVCS: Stash', async () => {
                    await repo.status();
                    await vscode.commands.executeCommand(command, repo.rootUri);
                });
            }
            case 'messageHistory': {
                const log = await git.tryRun(['log', '-30', '--format=%B%x00', 'HEAD', '--']);
                const messages = new Set((log || '').split('\0').map(m => m.trim()).filter(Boolean));
                if (!messages.size) return vscode.window.showInformationMessage('No previous commit messages on this branch.');
                const items = [...messages].map(message => {
                    const [label, ...body] = message.split('\n');
                    return { label, detail: body.join(' ').trim() || undefined, message };
                });
                const picked = await vscode.window.showQuickPick(items, {
                    title: 'Recent Commit Messages', placeHolder: 'Choose a message to use for this commit', matchOnDetail: true
                });
                if (picked && this.git?.root === git.root)
                    return view.webview.postMessage({ type: 'setMessage', force: true, message: picked.message });
                return;
            }
            case 'reviewPreview': {
                let preview;
                try {
                    preview = await reviewPatch(git, m.file, m.staged);
                } catch (e) {
                    preview = { notice: e.message };
                }
                return view.webview.postMessage({ type: 'reviewPreview', id: m.id, preview });
            }
            case 'reviewAction': return this.guard(git, 'Commit review', async () => {
                if (m.action === 'rollback') {
                    await this.confirm(`Roll back ${m.index === undefined ? 'all unstaged changes' : 'this change'} in ${m.file}?`, 'Roll Back');
                    const filePath = path.join(git.root, m.file);
                    if (vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.scheme === 'file' && doc.uri.fsPath === filePath))
                        throw new Error('Save or revert the unsaved editor changes before rolling back this file.');
                }
                if (m.root !== this.git?.root) return;
                if (m.index !== undefined) return applyReviewHunk(git, m);
                if (m.action === 'inclusion') return setReviewInclusion(git, m.entries, m.include);
                const entry = await reviewEntry(git, m.file, m.staged);
                if (m.action === 'rollback' && !m.staged && !entry.untracked)
                    return git.run(['--literal-pathspecs', 'restore', '--worktree', '--', entry.path]);
            }).finally(() => view.webview.postMessage({ type: 'reviewDone' }));
            case 'select': {
                if (m.root !== git.root || !m.hashes.length) return;
                // Reply to the requesting view only. Log and sidebar have independent selections.
                const respond = details => view.webview.postMessage({ type: 'details', id: m.id, root: git.root, details });
                try {
                    if (m.hashes.length > 1) {
                        const [messages, files] = await Promise.all([
                            commitMessages(git, m.hashes), commitRangeFiles(git, m.hashes)
                        ]);
                        return respond({ messages, files });
                    }
                    const hash = m.hashes[0];
                    const [info, files] = await Promise.all([git.commitBody(hash), git.changedFiles(hash)]);
                    const withExists = files.map(f => ({ ...f, exists: fs.existsSync(path.join(git.root, f.path)) }));
                    return respond({ hash, ...info, files: withExists });
                } catch (e) {
                    return respond({ error: e.message });
                }
            }
            case 'openCommitFile':
                if (m.root === git.root) return this.openCommitFile(git, m.hash, m.file, m.parent);
                return;
            case 'openSource': return this.openSource(git, m.hash, m.file);
            case 'commitAction': return this.guard(git, `JetVCS: ${m.action}`, () => this.commitAction(git, m.action, m.hashes, m.extra));
            case 'openBranchDiffFile': {
                const session = this.fileComparisons.get(view);
                if (!session || session.id !== m.id || session.root !== git.root || !Number.isInteger(m.index)) return;
                const file = session.files?.[m.index];
                if (!file) return;
                const { leftHash, leftLabel, tip } = session;
                const left = revUri(git.root, file.status === 'A' ? 'EMPTY' : leftHash, file.oldPath || file.path);
                const right = revUri(git.root, file.status === 'D' ? 'EMPTY' : tip.hash, file.path);
                return vscode.commands.executeCommand('vscode.diff', left, right, `${file.path} (${leftLabel} → ${tip.name})`, { preview: true, preserveFocus: true });
            }
            case 'compareBranches':
            case 'branchFilesDiff': {
                const filesRequested = m.type === 'branchFilesDiff';
                if (filesRequested) this.fileComparisons.set(view, { id: m.id, root: git.root });
                if (git.root !== m.root || !Array.isArray(m.refs) || m.refs.length !== 2 || m.refs[0] === m.refs[1])
                    throw new Error('Select two branches in the same repository.');
                const branches = await git.branches();
                const pair = m.refs.map(ref => branches.find(b => b.full === ref));
                if (pair.some(b => !b))
                    throw new Error('A selected branch no longer exists. Refresh the branch list.');
                if (this.git?.root !== git.root) return;
                if (filesRequested) {
                    const [base, tip] = pair;
                    const { leftHash, files } = await git.branchFileComparison(base.hash, tip.hash, m.mode);
                    const session = this.fileComparisons.get(view);
                    if (session?.id !== m.id || this.git?.root !== git.root) return;
                    const leftLabel = m.mode === 'changes' ? `common ancestor ${leftHash.slice(0, 8)}` : base.name;
                    Object.assign(session, { leftHash, leftLabel, tip, files });
                    return view.webview.postMessage({ type: 'branchFiles', id: m.id, files });
                }
                const comparison = await git.compareBranches(pair[0], pair[1], !m.keepDirection);
                if (this.git?.root !== git.root) return;
                this.filter = { branch: null, search: '', author: '', comparison };
                this.limit = PAGE;
                return this.refresh();
            }
            case 'updateSelected': {
                if (git.root !== m.root || this.busy)
                    return vscode.window.showWarningMessage('Refresh the branch list and retry after the current operation finishes.');
                return this.guard(git, 'JetVCS: Update Selected', async () => {
                    const results = await this.syncing('pull', report => updateSelected(git, m.refs,
                        ({ name, index, total }) => report('Updating ' + index + '/' + total + ' · ' + name + '…')), 'Updating branches…');
                    const skipped = results.filter(r => !r.ok).length;
                    const summary = skipped ? skipped + ' of ' + results.length + ' branches could not be updated.'
                        : 'Update complete for ' + results.length + ' branches.';
                    const notify = skipped ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
                    notify(summary, 'Show Details').then(choice => {
                        if (choice) vscode.window.showInformationMessage(summary, {
                            modal: true, detail: results.map(r => r.name + ' — ' + r.message).join('\n')
                        });
                    });
                });
            }
            case 'branchAction':
                if (m.action === 'update') {
                    if (m.root !== git.root || this.busy) {
                        vscode.window.showWarningMessage('Refresh the branch list and retry after the current operation finishes.');
                        return;
                    }
                    return this.guard(git, 'JetVCS: Update', async () => {
                        try {
                            const label = `Updating ${m.branch.name}…`;
                            const result = await this.syncing('pull', () => updateBranch(git, m.full), label);
                            vscode.window.showInformationMessage(result);
                        } catch (error) {
                            vscode.window.showErrorMessage('Branch update failed: ' + error.message);
                        }
                    });
                }
                return this.guard(git, `JetVCS: ${m.action}`, () => this.branchAction(git, m.action, m.branch));
            case 'tagAction': return this.guard(git, `JetVCS: ${m.action}`, () => this.tagAction(git, m.action, m.name));
            case 'toolbar': return this.guard(git, `JetVCS: ${m.action}`, () => this.toolbar(git, m.action));
            case 'op': return this.guard(git, `JetVCS: ${m.action}`, async () => {
                const op = await git.opState();
                if (m.action === 'continue')
                    await git.continueOp(op);
                else if (m.action === 'abort')
                    await git.abortOp(op);
                else if (m.action === 'skip')
                    await git.skipOp(op);
            });
            case 'openConflict': return this.open(path.join(git.root, m.path));
            case 'resolve': return this.resolve(git, m.action, m.paths);
            case 'mergeDialog': return this.guard(git, 'JetVCS: merge', () => this.mergeDialog(git, m.branch));
            case 'stage': return this.guard(git, 'Stage', () => git.runPaths(['add', '-A'], m.paths));
            case 'unstage': return this.guard(git, 'Unstage', async () => {
                if (await git.tryRun(['rev-parse', '--verify', '--quiet', 'HEAD']))
                    await git.runPaths(['reset', '-q'], m.paths);
                else
                    await git.runPaths(['rm', '-q', '--cached', '-r'], m.paths);
            });
            case 'discard': return this.guard(git, 'Discard', () => this.discard(git, m.entries, !!m.worktree));
            case 'openChange': return this.openChange(git, m.entry, m.staged, dedicated);
            case 'commit': {
                try {
                    return await this.guard(git, 'Commit', async () => {
                        const current = await git.currentBranch();
                        if (git.root !== m.root || current.name !== m.head?.name || current.hash !== m.head?.hash)
                            throw new Error('The active branch or commit changed. Review the current changes and retry.');
                        return this.commit(git, m.message, !!m.amend, !!m.push, dedicated);
                    });
                } finally {
                    if (dedicated) view.webview.postMessage({ type: 'reviewDone' });
                }
            }
            case 'generate': return this.generate(git);
            case 'amendMessage': {
                const c = await git.tryRun(['log', '-1', '--format=%B']);
                return view.webview.postMessage({ type: 'setMessage', message: (c || '').trim(), force: true, amend: true, root: git.root });
            }
        }
    }
    async guard(git, title, fn) {
        this.busy = true;
        try {
            await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title }, fn);
        }
        catch (e) {
            await this.reportError(git, e);
        }
        finally {
            this.busy = false;
            await this.refresh();
        }
    }
    /** Shows a failed git operation; when it left conflicts behind, opens the Conflicts dialog like JetBrains does. */
    async reportError(git, e) {
        if (e?.cancelled)
            return;
        const conflicts = await git.conflicts().catch(() => []);
        if (conflicts.length) {
            this.post({ type: 'modal', id: 0, kind: 'conflicts', data: {} });
            return;
        }
        const op = await git.opState().catch(() => null);
        if (op)
            vscode.window.showWarningMessage(`${op} stopped: ${firstLine(e.message)}. Continue or Abort in JetVCS.`);
        else
            vscode.window.showErrorMessage(e.message || String(e));
    }
    // ---------- merge / conflicts ----------
    async mergeDialog(git, branch) {
        const cur = await git.currentBranch();
        const res = await this.askModal('merge', { current: cur.name, branch });
        if (!res || !res.branch)
            return;
        await this.doMerge(git, res.branch, res);
    }
    async doMerge(git, ref, o) {
        await git.merge(ref, o);
        if (o.mode === 'squash' || o.noCommit) {
            const g = await git.gitDir();
            const f = ['SQUASH_MSG', 'MERGE_MSG'].map(n => path.join(g, n)).find(x => fs.existsSync(x));
            const msg = f ? fs.readFileSync(f, 'utf8').split('\n').filter(l => !l.startsWith('#')).join('\n').trim() : '';
            await vscode.commands.executeCommand('cmykerJetVCS.openCommit');
            // On first open, focus can resolve before the webview sends ready.
            this.pendingMerge = { root: git.root, message: msg };
            this.deliverMergeMessage();
        }
    }
    deliverMergeMessage() {
        if (!this.pendingMerge || !this.commitView) return;
        const { root, message } = this.pendingMerge;
        this.pendingMerge = undefined;
        if (root === this.git?.root)
            this.commitView.webview.postMessage({ type: 'setMessage', message });
    }
    async showConflicts(root) {
        if (this.git?.root !== root) {
            this.repoIdx = this.roots.indexOf(root);
            this.limit = PAGE;
            this.filter = { branch: null, search: '', author: '' };
        }
        // A newly opened Log can't render a dialog until it receives repository state.
        this.pendingConflictRoot = root;
        await vscode.commands.executeCommand('cmykerJetVCS.log.focus');
        await this.refresh();
    }
    async resolve(git, action, paths) {
        const all = await git.conflicts();
        const files = all.filter(c => paths.includes(c.path));
        if (!files.length)
            return this.refresh();
        if (action === 'merge') {
            const done = () => this.afterResolve(git);
            for (const f of files)
                await mergetool_1.MergeTool.show(this.ctx, git, f, done);
            return;
        }
        await this.guard(git, 'Resolve conflicts', () => git.acceptSide(files, action));
        await this.afterResolve(git, true);
    }
    async afterResolve(git, refreshed = false) {
        if (!refreshed)
            await this.refresh();
        if ((await git.conflicts()).length)
            return;
        // the Conflicts dialog switches to "All conflicts resolved — Continue"
        if (git.root === this.git?.root && await git.opState())
            this.post({ type: 'modal', id: 0, kind: 'conflicts', data: {} });
    }
    cancel() { throw Object.assign(new Error('cancelled'), { cancelled: true }); }
    askModal(kind, data) {
        return new Promise(resolve => {
            const id = ++this.modalId;
            this.pending.set(id, { resolve: v => resolve(v ?? undefined) });
            this.post({ type: 'modal', id, kind, data });
        });
    }
    async confirm(msg, ok) {
        const r = await vscode.window.showWarningMessage(msg, { modal: true }, ok);
        if (r !== ok)
            this.cancel();
    }
    /** Opens a file in its default editor: text editor, or image / PDF / media preview for binaries. */
    async open(file) {
        try {
            await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file));
        }
        catch (e) {
            vscode.window.showErrorMessage(e.message);
        }
    }
    // ---------- files / diffs ----------
    async openCommitFile(git, hash, f, parent) {
        const left = parent === 'EMPTY' || f.status === 'A' ? 'EMPTY' : (parent || hash + '^');
        const right = f.status === 'D' ? 'EMPTY' : hash;
        let leftRef = left;
        if (left === hash + '^') {
            const has = await git.tryRun(['rev-parse', '--verify', '--quiet', hash + '^']);
            if (!has)
                leftRef = 'EMPTY';
        }
        const label = parent ? parent.slice(0, 8) + ' → ' + hash.slice(0, 8) : hash.slice(0, 8);
        await vscode.commands.executeCommand('vscode.diff', revUri(git.root, leftRef, f.oldPath || f.path),
            revUri(git.root, right, f.path), path.basename(f.path) + ' (' + label + ')');
    }
    /** Opens the current file at the lines `hash` changed, following them through later edits. */
    async openSource(git, hash, f) {
        const uri = vscode.Uri.file(path.join(git.root, f.path));
        if (!fs.existsSync(uri.fsPath)) {
            vscode.window.showWarningMessage(`${f.path} does not exist in the current branch.`);
            return;
        }
        if (isBinaryFile(uri.fsPath))
            return this.open(uri.fsPath); // no lines to jump to
        const doc = await vscode.workspace.openTextDocument(uri);
        let range = new vscode.Range(0, 0, 0, 0);
        const ch = f.status === 'D' ? undefined : await git.firstChange(hash, f.path);
        if (ch) {
            // 0-based [a, b) in the commit's version; a pure deletion points at the line after it
            const a = Math.max(0, ch.count ? ch.start - 1 : ch.start), b = a + Math.max(1, ch.count);
            const then = (0, diff3_1.splitText)(await git.show(hash, f.path)).lines, now = (0, diff3_1.splitText)(doc.getText()).lines;
            const r = (0, diff3_1.mapRange)((0, diff3_1.diffLines)(then, now), a, b, 'A');
            const last = Math.max(r.a, Math.min(r.b, now.length) - 1);
            range = new vscode.Range(Math.min(r.a, Math.max(0, now.length - 1)), 0, last, doc.lineAt(Math.min(last, doc.lineCount - 1)).text.length);
        }
        const ed = await vscode.window.showTextDocument(doc, { selection: range, preview: false });
        ed.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }
    /** Context key for the editor-title "Open File" button: the revision's file exists in the working tree. */
    updateRevContext(ed) {
        let ok = false;
        if (isRevision(ed?.document.uri)) {
            try {
                ok = fs.existsSync(path.join(JSON.parse(ed.document.uri.query).root, ed.document.uri.path.slice(1)));
            }
            catch {
                ok = false;
            }
        }
        vscode.commands.executeCommand('setContext', 'cmykerJetVCS.revFileExists', ok);
    }
    /** From a revision/diff editor, opens the working file at the line being viewed (mapped through later edits). */
    async openRevFile(arg) {
        const ed = vscode.window.activeTextEditor;
        const uri = isRevision(ed?.document.uri) ? ed.document.uri : arg;
        if (!isRevision(uri))
            return;
        const { root } = JSON.parse(uri.query);
        const rel = uri.path.slice(1);
        const file = vscode.Uri.file(path.join(root, rel));
        if (!fs.existsSync(file.fsPath)) {
            vscode.window.showWarningMessage(`${rel} does not exist in the current branch.`);
            return;
        }
        if (isBinaryFile(file.fsPath))
            return this.open(file.fsPath);
        const doc = await vscode.workspace.openTextDocument(file);
        let line = 0, atTop = false;
        if (ed && ed.document.uri.toString() === uri.toString()) {
            const cur = ed.selection.active.line;
            const top = ed.visibleRanges[0]?.start.line ?? 0;
            atTop = cur === 0 || cur < top;
            const from = atTop ? top : cur;
            const r = (0, diff3_1.mapRange)((0, diff3_1.diffLines)((0, diff3_1.splitText)(ed.document.getText()).lines, (0, diff3_1.splitText)(doc.getText()).lines), from, from + 1, 'A');
            line = Math.min(r.a, Math.max(0, doc.lineCount - 1));
        }
        const pos = new vscode.Position(line, 0);
        const out = await vscode.window.showTextDocument(doc, { selection: new vscode.Range(pos, pos), preview: false });
        out.revealRange(new vscode.Range(pos, pos), atTop ? vscode.TextEditorRevealType.AtTop : vscode.TextEditorRevealType.InCenter);
    }
    // ---------- history for selection / file (editor context menu) ----------
    /** Filters the log to `hashes` and focuses the first one. */
    async showHistory(root, hashes, label) {
        await this.discoverRepos();
        let idx = this.roots.indexOf(root);
        if (idx < 0) {
            this.roots.push(root);
            idx = this.roots.length - 1;
        }
        this.repoIdx = idx;
        this.filter = { branch: null, search: '', author: '', hashes, label };
        this.limit = Math.max(PAGE, hashes.length);
        this.pendingFocus = hashes[0] || '';
        const side = this.active?.viewType === 'cmykerJetVCS.side';
        await vscode.commands.executeCommand(side ? 'cmykerJetVCS.side.focus' : 'cmykerJetVCS.log.focus');
        this.post({ type: 'showLogTab' });
        await this.refresh();
        if (!hashes.length)
            vscode.window.showInformationMessage(`No commits found for ${label}.`);
    }
    async historyForEditor(kind) {
        const ed = vscode.window.activeTextEditor;
        if (!ed || ed.document.uri.scheme !== 'file') {
            vscode.window.showWarningMessage('Open a file from the repository first.');
            return;
        }
        const file = ed.document.uri.fsPath;
        const root = await git_1.Git.findRoot(path.dirname(file));
        if (!root) {
            vscode.window.showWarningMessage('This file is not inside a Git repository.');
            return;
        }
        const git = new git_1.Git(root);
        const rel = path.relative(root, file).split(path.sep).join('/');
        try {
            if (kind === 'file')
                return this.showHistory(root, await git.fileHistory(rel), path.basename(rel));
            const { s, e } = selLines(ed);
            if (await git.tryRun(['ls-files', '--error-unmatch', '--', rel]) === undefined) {
                vscode.window.showWarningMessage(`${rel} is not tracked by Git yet.`);
                return;
            }
            // git log -L reads the committed file: map the selection from the (possibly edited) buffer to HEAD's version
            const head = (0, diff3_1.splitText)(await git.show('HEAD', rel)).lines, now = (0, diff3_1.splitText)(ed.document.getText()).lines;
            const r = (0, diff3_1.mapRange)((0, diff3_1.diffLines)(head, now), s - 1, e, 'B');
            if (r.b <= r.a || !head.length) {
                vscode.window.showInformationMessage('The selected lines are not committed yet.');
                return;
            }
            await this.showHistory(root, await git.lineHistory(rel, r.a + 1, Math.min(r.b, head.length)), `${path.basename(rel)}:${s}-${e}`);
        }
        catch (err) {
            vscode.window.showErrorMessage(firstLine(err.message));
        }
    }
    /** VS Code Local History entries (newest first) in which the selected lines changed. */
    async localHistoryForSelection() {
        const ed = vscode.window.activeTextEditor;
        if (!ed || ed.document.uri.scheme !== 'file') {
            vscode.window.showWarningMessage('Open a file first.');
            return;
        }
        const histDir = path.join(this.ctx.globalStorageUri.fsPath, '..', '..', 'History');
        const target = ed.document.uri.fsPath;
        let folder = '', entries = [];
        for (const d of fs.existsSync(histDir) ? fs.readdirSync(histDir) : []) {
            try {
                const j = JSON.parse(fs.readFileSync(path.join(histDir, d, 'entries.json'), 'utf8'));
                if (vscode.Uri.parse(j.resource).fsPath === target) {
                    folder = path.join(histDir, d);
                    entries = j.entries || [];
                    break;
                }
            }
            catch { /* not a history folder */ }
        }
        if (!entries.length) {
            vscode.window.showInformationMessage(`No local history for ${path.basename(target)} yet.`);
            return;
        }
        let { s, e } = selLines(ed);
        let a = s - 1, b = e;
        let newer = { lines: (0, diff3_1.splitText)(ed.document.getText()).lines, uri: ed.document.uri, time: 0, source: 'Current' };
        const items = [];
        for (const en of [...entries].sort((x, y) => y.timestamp - x.timestamp)) {
            const f = path.join(folder, en.id);
            if (!fs.existsSync(f))
                continue;
            const older = (0, diff3_1.splitText)(fs.readFileSync(f, 'utf8')).lines;
            const r = (0, diff3_1.mapRange)((0, diff3_1.diffLines)(older, newer.lines), a, b, 'B');
            if (r.touched)
                items.push({
                    label: newer.time ? new Date(newer.time).toLocaleString() : 'Current (unsaved buffer)',
                    description: newer.time ? ago(newer.time) : '',
                    detail: newer.source,
                    left: vscode.Uri.file(f), right: newer.uri, at: newer.time
                });
            a = r.a;
            b = r.b;
            newer = { lines: older, uri: vscode.Uri.file(f), time: en.timestamp, source: en.source || 'File Saved' };
            if (b <= a)
                break; // the selected lines did not exist before this point
        }
        if (!items.length) {
            vscode.window.showInformationMessage('The selected lines have not changed in local history.');
            return;
        }
        const pick = await vscode.window.showQuickPick(items, { title: `Local History for Selection — ${path.basename(target)}:${s}-${e}`, placeHolder: 'Changes to the selected lines, newest first', matchOnDescription: true });
        if (!pick)
            return;
        await vscode.commands.executeCommand('vscode.diff', pick.left, pick.right, `${path.basename(target)} (${pick.label})`);
    }
    async openChange(git, entry, staged, dedicated) {
        if (entry.conflicted) return this.resolve(git, 'merge', [entry.path]);
        if (entry.untracked && !dedicated) return this.open(path.join(git.root, entry.path));
        const e = await reviewEntry(git, entry.path, staged);
        const index = blobUri(git.root, e.indexBlob, e.path);
        const left = staged ? blobUri(git.root, e.headBlob, e.oldPath || e.path) : index;
        const right = staged ? index : e.work === 'D' ? revUri(git.root, 'EMPTY', e.path)
            : vscode.Uri.file(path.join(git.root, e.path));
        const label = staged ? 'staged' : e.work === 'D' ? 'deleted' : 'working tree';
        await vscode.commands.executeCommand('vscode.diff', left, right, `${path.basename(e.path)} (${label})`,
            dedicated ? { preview: false } : undefined);
    }
    /** `worktree`: only drop unstaged edits (restore from the index), like VS Code's Discard Changes. */
    async discard(git, entries, worktree = false) {
        const one = entries.length === 1 ? `'${path.basename(entries[0].path)}'` : `${entries.length} files`;
        const untrackedOnly = entries.every(e => e.untracked);
        await this.confirm(untrackedOnly ? `Delete ${one}? This file is untracked and will be removed from disk.` : `Discard changes in ${one}? This cannot be undone.`, untrackedOnly ? 'Delete File' : 'Discard');
        const tracked = entries.filter(e => !e.untracked).map(e => e.path);
        const untracked = entries.filter(e => e.untracked).map(e => e.path);
        if (tracked.length && worktree)
            await git.runPaths(['checkout'], tracked);
        else if (tracked.length) {
            const hasHead = await git.tryRun(['rev-parse', '--verify', '--quiet', 'HEAD']);
            if (hasHead)
                await git.runPaths(['checkout', 'HEAD'], tracked);
            else
                await git.runPaths(['rm', '-f', '--cached'], tracked);
        }
        await git.runPaths(['clean', '-f'], untracked, false);
    }
    // ---------- commit panel ----------
    async commit(git, message, amend, push, stagedOnly = false) {
        if (!message.trim() && !amend) {
            vscode.window.showWarningMessage('Enter a commit message.');
            this.cancel();
        }
        if (!amend && !(await git.hasStaged())) {
            if (stagedOnly) throw new Error('Include a file or a change before committing.');
            if (!(await git.status()).some(e => !e.conflicted)) {
                vscode.window.showInformationMessage('There are no changes to commit.');
                this.cancel();
            }
            if (!setting('smartCommit', false)) {
                const r = await vscode.window.showWarningMessage('There are no staged changes to commit.\n\nWould you like to stage all your changes and commit them directly?', { modal: true }, 'Yes', 'Always');
                if (!r)
                    this.cancel();
                if (r === 'Always')
                    await vscode.workspace.getConfiguration('cmykerJetVCS').update('smartCommit', true, vscode.ConfigurationTarget.Global);
            }
            await git.run(['add', '-A']);
        }
        const args = ['commit'];
        if (amend)
            args.push('--amend');
        if (message.trim())
            args.push('-m', message);
        else
            args.push('--no-edit');
        await git.run(args);
        this.post({ type: 'setMessage', message: '', force: true });
        // committed files leave Changes / Staged right away, not after the push (which can be slow or wait on a dialog)
        await this.doRefresh();
        if (push) {
            await this.push(git, amend);
            return;
        }
        // JetBrains-style balloon: offer to push right away
        const subject = ((await git.tryRun(['log', '-1', '--format=%s'])) || '').trim();
        const hasRemote = (await git.remotes()).length > 0;
        const action = hasRemote ? 'Push' : 'Share on GitHub…';
        vscode.window.showInformationMessage(`Committed: ${subject}`, action).then(pick => {
            if (pick === 'Push')
                this.guard(git, 'JetVCS: push', () => this.push(git, amend));
            else if (pick)
                this.share();
        });
    }
    async generate(git) {
        git = git || this.git;
        if (!git)
            return;
        this.post({ type: 'generating', on: true });
        try {
            const msg = await generateCommitMessage(git);
            this.post({ type: 'setMessage', message: msg, force: true });
        }
        catch (e) {
            vscode.window.showWarningMessage(e.message);
        }
        finally {
            this.post({ type: 'generating', on: false });
        }
    }
    // ---------- toolbar / push / pull ----------
    async toolbar(git, action) {
        switch (action) {
            case 'fetch':
                await git.run(['fetch', '--all', '--prune']);
                break;
            case 'pull': return this.pull(git);
            case 'push': return this.push(git, false);
            case 'share': return this.share(git);
            case 'merge': return this.mergeDialog(git);
            case 'conflicts':
                this.post({ type: 'modal', id: 0, kind: 'conflicts', data: {} });
                return;
            case 'newBranch': {
                const name = await this.input('New branch name', '');
                await git.run(['checkout', '-b', name]);
                break;
            }
        }
    }
    async pull(git, strategy = setting('pullStrategy', 'merge')) {
        const args = ['pull', '--no-edit', '--autostash'];
        args.push(strategy === 'rebase' ? '--rebase' : strategy === 'ff-only' ? '--ff-only' : '--no-rebase');
        await this.syncing('pull', () => git.run(args));
    }
    showSyncProgress() {
        this.post({ type: 'syncing', progress: this.activeSyncs.at(-1) ?? null });
    }
    async syncing(button, fn, label = button === 'pull' ? 'Pulling…' : 'Pushing…') {
        const progress = { button, label };
        this.activeSyncs.push(progress);
        this.showSyncProgress();
        try {
            return await fn(label => {
                progress.label = label;
                this.showSyncProgress();
            });
        }
        finally {
            this.activeSyncs.splice(this.activeSyncs.indexOf(progress), 1);
            this.showSyncProgress();
        }
    }
    async push(git, force, spec) {
        if (spec) {
            await this.syncing('push', () => git.run(['push', spec.remote, `${spec.ref}:refs/heads/${spec.branch}`]));
            return;
        }
        const up = await git.upstream();
        const flag = force ? ['--force-with-lease'] : [];
        let args;
        if (up)
            args = ['push', ...flag];
        else {
            const remotes = await git.remotes();
            if (!remotes.length) {
                await this.shareFlow(git);
                return;
            }
            args = ['push', '-u', ...flag, remotes.includes('origin') ? 'origin' : remotes[0], 'HEAD'];
        }
        try {
            await this.syncing('push', () => git.run(args));
        }
        catch (e) {
            if (force || !isPushRejected(e))
                throw e;
            // JetBrains-style "Push Rejected": integrate the remote commits, then push again
            const cur = await git.currentBranch();
            const merge = 'Merge', rebase = 'Rebase';
            const pref = setting('pullStrategy', 'merge');
            const r = await vscode.window.showWarningMessage(`Push of '${cur.name}' was rejected: the remote has commits you don't have locally.`, { modal: true, detail: 'Update the branch with the remote changes, then push again?' }, ...(pref === 'rebase' ? [rebase, merge] : [merge, rebase]));
            if (!r)
                this.cancel();
            await this.pull(git, r === rebase ? 'rebase' : 'merge');
            await this.syncing('push', () => git.run(args));
        }
    }
    /** Share Project on GitHub; with no repository in the workspace yet, `git init` the first folder first (like JetBrains). */
    async share(git = this.git) {
        if (git)
            return this.guard(git, 'Share on GitHub', () => this.shareFlow(git));
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder)
            return vscode.window.showErrorMessage('Open a folder to share it on GitHub.');
        const g = new git_1.Git(folder.uri.fsPath);
        await this.confirm(`'${path.basename(g.root)}' is not a Git repository yet. Create one and share it on GitHub?`, 'Create Repository');
        await g.run(['init']);
        await this.discoverRepos();
        this.repoIdx = Math.max(0, this.roots.indexOf((await git_1.Git.findRoot(g.root)) || g.root));
        return this.guard(g, 'Share on GitHub', () => this.shareFlow(g));
    }
    async shareFlow(git) {
        if (!(await (0, github_1.shareOnGitHub)(git, data => this.askModal('share', data))))
            this.cancel();
    }
    async input(prompt, value, validate) {
        const v = await vscode.window.showInputBox({ prompt, value, validateInput: validate || (x => x.trim() ? undefined : 'Required') });
        if (v === undefined)
            this.cancel();
        return v.trim();
    }
    // ---------- branch / tag actions ----------
    async branchAction(git, action, b) {
        const name = b.name;
        switch (action) {
            case 'checkout': {
                if (b.remote) {
                    const local = name.replace(/^[^/]+\//, '');
                    const exists = await git.tryRun(['rev-parse', '--verify', '--quiet', 'refs/heads/' + local]);
                    if (exists)
                        await git.run(['checkout', local]);
                    else
                        await git.run(['checkout', '-b', local, '--track', name]);
                }
                else
                    await git.run(['checkout', name]);
                break;
            }
            case 'newFrom': {
                const n = await this.input(`New branch from ${name}`, '');
                await git.run(['checkout', '-b', n, name]);
                break;
            }
            case 'merge':
                await this.mergeDialog(git, name);
                break;
            case 'rebase':
                await git.run(['rebase', '--autostash', name]);
                break;
            case 'delete': {
                if (b.remote) {
                    const [remote, ...rest] = name.split('/');
                    await this.confirm(`Delete remote branch ${name}?`, 'Delete');
                    await git.run(['push', remote, '--delete', rest.join('/')]);
                }
                else {
                    try {
                        await git.run(['branch', '-d', name]);
                    }
                    catch (e) {
                        await this.confirm(`${firstLine(e.message)}\n\nForce delete '${name}'?`, 'Force Delete');
                        await git.run(['branch', '-D', name]);
                    }
                }
                break;
            }
            case 'rename': {
                const n = await this.input(`Rename ${name} to`, name);
                await git.run(['branch', '-m', name, n]);
                break;
            }
            case 'push':
                await git.run(['push', '-u', (await git.remotes())[0] || 'origin', name]);
                break;
            case 'forcePush':
                await this.confirm(`Force push (with lease) '${name}'?`, 'Force Push');
                await git.run(['push', '--force-with-lease']);
                break;
            case 'pull':
                await this.pull(git);
                break;
            case 'fetch':
                await git.run(['fetch', '--all', '--prune']);
                break;
            case 'showLog':
                this.filter = { ...this.filter, comparison: undefined, branch: name };
                this.limit = PAGE;
                break;
        }
    }
    async tagAction(git, action, name) {
        if (action === 'checkout')
            await git.run(['checkout', '--detach', name]);
        else if (action === 'delete') {
            await this.confirm(`Delete tag ${name}?`, 'Delete');
            await git.run(['tag', '-d', name]);
        }
        else if (action === 'push')
            await git.run(['push', (await git.remotes())[0] || 'origin', name]);
    }
    // ---------- commit actions ----------
    async rewriteGuard(git, hashes) {
        const fp = (await git.run(['rev-list', '--first-parent', 'HEAD'])).split('\n').filter(Boolean);
        const idx = hashes.map(h => fp.indexOf(h));
        if (idx.some(i => i < 0))
            throw new Error('Commit is not on the first-parent line of the current branch.');
        const oldest = Math.max(...idx);
        const base = fp[oldest + 1] || '';
        if (await git.hasMerges(base))
            throw new Error('Range contains merge commits; cannot rewrite non-interactively.');
        const up = await git.upstream();
        if (up) {
            const unpushed = await git.unpushed();
            if (hashes.some(h => !unpushed.has(h))) {
                await this.confirm('Some of these commits are already pushed. Rewriting them requires a force push. Continue?', 'Rewrite');
            }
        }
        return { order: fp, baseOf: () => base };
    }
    async commitAction(git, action, hashes, extra) {
        const h = hashes[0];
        const short = h.slice(0, 8);
        switch (action) {
            case 'copyHash':
                await vscode.env.clipboard.writeText(hashes.join('\n'));
                vscode.window.setStatusBarMessage('Copied revision number', 2000);
                return;
            case 'patch': {
                const subj = (await git.run(['log', '-1', '--format=%f', h])).trim();
                const defaultUri = vscode.Uri.file(path.join(git.root, `${short}-${subj}.patch`));
                const uri = await vscode.window.showSaveDialog({ defaultUri, filters: { Patch: ['patch', 'diff'] } });
                if (!uri)
                    return;
                const parts = [];
                for (const x of [...hashes].reverse())
                    parts.push(await git.patch(x));
                await vscode.workspace.fs.writeFile(uri, Buffer.from(parts.join('')));
                vscode.window.showInformationMessage(`Patch saved to ${uri.fsPath}`);
                return;
            }
            case 'cherryPick':
                await git.cherryPick([...hashes].reverse());
                return;
            case 'checkout': {
                if (await git.isDirty())
                    await this.confirm('You have uncommitted changes. Checkout may fail or carry them over. Continue?', 'Checkout');
                await git.run(['checkout', '--detach', h]);
                return;
            }
            case 'showRepo': {
                const files = await git.lsTree(h);
                const pick = await vscode.window.showQuickPick(files, { title: `Repository at ${short}`, placeHolder: 'Select a file' });
                if (pick)
                    await vscode.commands.executeCommand('vscode.open', revUri(git.root, h, pick), { preview: true });
                return;
            }
            case 'compareLocal': {
                const files = await git.filesVsWorktree(h);
                if (!files.length) {
                    vscode.window.showInformationMessage('No differences with the working tree.');
                    return;
                }
                const pick = await vscode.window.showQuickPick(files.map(f => ({ label: f.path, description: f.status, f })), { title: `Compare ${short} with Local` });
                if (!pick)
                    return;
                const f = pick.f;
                const local = vscode.Uri.file(path.join(git.root, f.path));
                const left = f.status === 'A' ? revUri(git.root, 'EMPTY', f.path) : revUri(git.root, h, f.oldPath || f.path);
                const right = f.status === 'D' ? revUri(git.root, 'EMPTY', f.path) : local;
                await vscode.commands.executeCommand('vscode.diff', left, right, `${path.basename(f.path)} (${short} ↔ Local)`);
                return;
            }
            case 'aiReview': {
                const diff = await git.commitDiff(h);
                const text = await askModel(`Review this git commit as a careful senior engineer. Point out bugs, risks and suggest improvements. Be concise, use markdown.\n\n${diff}`);
                if (!text)
                    throw new Error('No language model available (install GitHub Copilot Chat or another provider).');
                const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: `# Review of ${short}\n\n${text}` });
                await vscode.window.showTextDocument(doc, { preview: true });
                return;
            }
            case 'reset': {
                const mode = await vscode.window.showQuickPick([
                    { label: 'Mixed', description: 'Keep working tree, unstage changes (default)', m: 'mixed' },
                    { label: 'Soft', description: 'Keep working tree and index', m: 'soft' },
                    { label: 'Hard', description: 'Discard ALL changes in the working tree', m: 'hard' },
                    { label: 'Keep', description: 'Reset but keep local changes (aborts on conflict)', m: 'keep' }
                ], { title: `Reset current branch to ${short}` });
                if (!mode)
                    return;
                if (mode.m === 'hard')
                    await this.confirm(`Hard reset to ${short}? Uncommitted changes will be lost.`, 'Reset Hard');
                await git.run(['reset', `--${mode.m}`, h]);
                return;
            }
            case 'revert':
                await git.revert([...hashes].reverse());
                return;
            case 'undo': {
                const head = (await git.run(['rev-parse', 'HEAD'])).trim();
                if (head !== h)
                    throw new Error('Only the HEAD commit can be undone.');
                const msg = (await git.run(['log', '-1', '--format=%B'])).trim();
                const up = await git.unpushed();
                if (await git.upstream() && !up.has(h))
                    throw new Error('This commit is already pushed.');
                await this.confirm(`Undo commit ${short}? Its changes stay staged.`, 'Undo Commit');
                await git.run(['reset', '--soft', 'HEAD~1']);
                this.post({ type: 'setMessage', message: msg, force: true });
                return;
            }
            case 'editMessage': {
                const full = (await git.run(['log', '-1', '--format=%B', h])).trim();
                const res = await this.askModal('text', { title: 'Edit Commit Message', ok: 'Save', value: full, hint: short });
                if (!res || !res.message.trim())
                    return;
                const head = (await git.run(['rev-parse', 'HEAD'])).trim();
                if (head === h) {
                    const up = await git.upstream();
                    if (up && !(await git.unpushed()).has(h))
                        await this.confirm('This commit is already pushed. Amending requires a force push. Continue?', 'Amend');
                    await git.run(['commit', '--amend', '--only', '--no-verify', '-m', res.message]);
                    return;
                }
                const g = await this.rewriteGuard(git, [h]);
                const range = await git.rangeFromBase(g.baseOf(0));
                await git.rebaseTodo(g.baseOf(0), range.map(c => ({ action: 'pick', hash: c.hash, message: c.hash === h ? res.message : undefined })));
                return;
            }
            case 'fixup':
            case 'squashInto': {
                const g = await this.rewriteGuard(git, [h]);
                const parent = (await git.run(['rev-parse', h + '^'])).trim();
                const fp = g.order;
                const pi = fp.indexOf(parent);
                if (pi < 0)
                    throw new Error('Parent is not on the current branch line.');
                const base = fp[pi + 1] || '';
                if (await git.hasMerges(base))
                    throw new Error('Range contains merge commits.');
                const range = await git.rangeFromBase(base);
                const kind = action === 'fixup' ? 'fixup' : 'squash';
                let message;
                if (kind === 'squash') {
                    const p = range.find(c => c.hash === parent), c = range.find(c => c.hash === h);
                    const res = await this.askModal('text', { title: 'Squash Into Parent', ok: 'Squash', value: `${p.body}\n\n${c.body}` });
                    if (!res)
                        return;
                    message = res.message;
                }
                const entries = [];
                for (const c of range) {
                    if (c.hash === h)
                        continue;
                    entries.push({ action: 'pick', hash: c.hash });
                    if (c.hash === parent)
                        entries.push({ action: kind, hash: h, message });
                }
                await git.rebaseTodo(base, entries);
                return;
            }
            case 'squash': {
                const g = await this.rewriteGuard(git, hashes);
                const base = g.baseOf(0);
                const range = await git.rangeFromBase(base);
                const sel = new Set(hashes);
                const members = range.filter(c => sel.has(c.hash));
                const res = await this.askModal('text', { title: `Squash ${members.length} Commits`, ok: 'Squash', value: members.map(c => c.body).join('\n\n') });
                if (!res || !res.message.trim())
                    return;
                const entries = [];
                const lead = members[0];
                for (const c of range) {
                    if (c.hash === lead.hash) {
                        entries.push({ action: 'pick', hash: c.hash });
                        members.slice(1).forEach((m, i, arr) => entries.push({ action: 'squash', hash: m.hash, message: i === arr.length - 1 ? res.message : undefined }));
                    }
                    else if (!sel.has(c.hash))
                        entries.push({ action: 'pick', hash: c.hash });
                }
                await git.rebaseTodo(base, entries);
                return;
            }
            case 'drop': {
                await this.confirm(`Drop ${hashes.length} commit(s)? Their changes are removed from this branch.`, 'Drop');
                const g = await this.rewriteGuard(git, hashes);
                const base = g.baseOf(0);
                const range = await git.rangeFromBase(base);
                const sel = new Set(hashes);
                await git.rebaseTodo(base, range.map(c => ({ action: sel.has(c.hash) ? 'drop' : 'pick', hash: c.hash })));
                return;
            }
            case 'rebaseFrom': {
                const g = await this.rewriteGuard(git, [h]);
                const base = g.baseOf(0);
                const range = await git.rangeFromBase(base);
                const res = await this.askModal('rebase', { entries: range.map(c => ({ hash: c.hash, subject: c.subject, body: c.body, action: 'pick' })).reverse() });
                if (!res)
                    return;
                const entries = res.entries.slice().reverse();
                // normalize: first kept commit can't be squash/fixup
                const first = entries.find(e => e.action !== 'drop');
                if (first && (first.action === 'squash' || first.action === 'fixup'))
                    throw new Error('The oldest remaining commit cannot be squash/fixup.');
                await git.rebaseTodo(base, entries);
                return;
            }
            case 'pushUpTo': {
                const up = await git.upstream();
                const cur = await git.currentBranch();
                let remote = up ? up.split('/')[0] : (await git.remotes())[0];
                let branch = up ? up.split('/').slice(1).join('/') : cur.name;
                if (!remote)
                    throw new Error('No remote configured.');
                const target = await this.input(`Push commits up to ${short} to ${remote}/…`, branch);
                branch = target;
                await git.run(['push', remote, `${h}:refs/heads/${branch}`]);
                return;
            }
            case 'newBranch': {
                const n = await this.input(`New branch at ${short}`, '');
                await git.run(['checkout', '-b', n, h]);
                return;
            }
            case 'newTag': {
                const n = await this.input(`New tag at ${short}`, '');
                await git.run(['tag', n, h]);
                return;
            }
        }
    }
}
exports.JetVCSProvider = JetVCSProvider;
function selLines(ed) {
    const sel = ed.selection;
    let end = sel.end.line;
    if (sel.end.character === 0 && end > sel.start.line)
        end--; // a selection ending at column 0 doesn't include that line
    return { s: sel.start.line + 1, e: end + 1 };
}
function ago(t) {
    const m = Math.round((Date.now() - t) / 60000);
    return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
}
function firstLine(s) { return (s || '').split('\n').find(l => l.trim()) || ''; }
async function askModel(prompt, onError) {
    try {
        const lm = vscode.lm;
        if (!lm) {
            onError?.('this VS Code has no Language Model API');
            return undefined;
        }
        const models = await chatModels(lm);
        if (!models.length) {
            onError?.('no chat model is available (sign in to Copilot or another model provider)');
            return undefined;
        }
        // a model can be listed but refuse requests (not enabled for the account, quota): fall through to the next one
        let error = '';
        for (const model of rankModels(models).slice(0, 3)) {
            try {
                // ~3 chars per token, keep room for the answer
                const max = model.maxInputTokens ? (model.maxInputTokens - 1000) * 3 : Infinity;
                const p = prompt.length > max ? prompt.slice(0, max) + '\n... (truncated)' : prompt;
                const resp = await model.sendRequest([vscode.LanguageModelChatMessage.User(p)], { justification: 'JetVCS uses a language model to write the commit message from your changes.' }, new vscode.CancellationTokenSource().token);
                let text = '';
                for await (const chunk of resp.text)
                    text += chunk;
                if (text.trim())
                    return text;
            }
            catch (e) {
                error = firstLine(String(e?.message || e));
                if (e?.code === 'NoPermissions')
                    break; // the user declined access; asking another model would prompt again
            }
        }
        onError?.(error || 'the model returned an empty answer');
        return undefined;
    }
    catch (e) {
        onError?.(firstLine(String(e?.message || e)));
        return undefined;
    }
}
/** Right after VS Code starts, model providers (Copilot etc.) register their models late, one batch at a time:
 *  wait until the list stops growing instead of taking the first, possibly empty or small-models-only, answer. */
async function chatModels(lm) {
    let models = await lm.selectChatModels({});
    if (!lm.onDidChangeChatModels)
        return models;
    const deadline = Date.now() + (models.length ? 1500 : 15000);
    while (Date.now() < deadline) {
        const changed = await new Promise(res => {
            const sub = lm.onDidChangeChatModels(() => { clearTimeout(t); sub.dispose(); res(true); });
            const t = setTimeout(() => { sub.dispose(); res(false); }, Math.min(models.length ? 1500 : 3000, deadline - Date.now()));
        });
        const next = await lm.selectChatModels({});
        if (!changed && next.length && next.length === models.length)
            return next;
        models = next;
    }
    return models;
}
/** The first listed model is often a small, fast one; understanding a diff needs a stronger one. */
function rankModels(models) {
    const score = (m) => {
        const id = `${m.family || ''} ${m.id || ''} ${m.name || ''}`.toLowerCase();
        if (/mini|nano|haiku|flash|lite|small/.test(id))
            return 0;
        if (/opus|sonnet|gpt-5|gpt-4\.1|\bo[34]\b|gemini-[\d.]+-pro|claude/.test(id))
            return 2;
        return 1;
    };
    return models.map((m, i) => ({ m, s: score(m), i })).sort((a, b) => b.s - a.s || a.i - b.i).map(x => x.m);
}
async function generateCommitMessage(git) {
    // staged changes if any; otherwise everything (what "Commit" would stage and commit)
    const { staged, files } = await git.commitScope();
    if (!files.length)
        throw new Error('No changes to describe.');
    const { stat, diff } = await git.stagedDiff(40000, staged);
    const recent = (0, message_1.styleExamples)(((await git.tryRun(['log', '-15', '--format=%s'])) || '').split('\n')).slice(0, 8);
    const branch = ((await git.tryRun(['branch', '--show-current'])) || '').trim();
    let reason = '';
    const ai = await askModel((0, message_1.PROMPT)(stat, diff, recent, branch), r => { reason = r; });
    if (ai && ai.trim())
        return (0, message_1.cleanMessage)(ai);
    vscode.window.showWarningMessage(`AI commit message unavailable${reason ? `: ${reason}` : ''}. Filled in a basic template instead; please describe the change yourself.`);
    return (0, message_1.heuristicMessage)(files);
}
/** Non-fast-forward rejection: the remote branch has commits that are not in the local branch. */
function isPushRejected(e) {
    const m = `${e?.stderr || ''}\n${e?.message || ''}`;
    return /\[rejected\]/.test(m) && /(fetch first|non-fast-forward|tip of your current branch is behind)/i.test(m);
}
