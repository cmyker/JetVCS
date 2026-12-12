import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { assertSaved as assertEditorsSaved } from './editorSafety';
import { Git, type Branch, type Commit, type FileChange, type MergeOptions, type RebaseEntry, type Status } from './git';
import { MergeTool } from './mergetool';
import { computeGraph } from './graph';
import { diffLines, mapRange, splitText } from './diff3';
import { cleanMessage, heuristicMessage, PROMPT, styleExamples } from './message';
import { shareOnGitHub } from './github';
import { updateSelected } from './updateSelected';
import { updateBranch } from './updateBranch';
import { reviewEntry, reviewPatch, applyReviewHunk, setReviewInclusion, workingSnapshot, rollbackReviewFile } from './commitReview';
import { commitRangeFiles } from './commitRange';
import { commitMessages } from './commitMessages';
import type { BranchTarget, DraftTarget, LogFilter, ModalResults, Resolution, WebviewMessage } from './providerTypes';

type ComparisonSession = { id: string; root: string } & (
    { files?: undefined } | { files: FileChange[]; leftHash: string; leftLabel: string; tip: Branch }
);
type SyncButton = 'pull' | 'push';
interface PendingDialog {
    view: vscode.WebviewView;
    resolve(value?: ModalResults[keyof ModalResults] | null): void;
    send(): Promise<void>;
}

interface GitExtension {
    enabled: boolean;
    getAPI(version: 1): { repositories: { rootUri: vscode.Uri; status(): Promise<void> }[] };
}

function sendToView(view: vscode.WebviewView, message: HostMessage): Thenable<boolean> {
    return view.webview.postMessage(message);
}

const PAGE = 400;
const assertSaved = assertEditorsSaved.bind(null, vscode);
const isStaged = (s: Status) => s.index !== '.' && s.index !== ' ' && s.index !== '?' && !s.conflicted;
const isChanged = (s: Status) => s.work !== '.' && s.work !== ' ';

// Read pre-rename user settings until they are explicitly set under JetVCS.
function setting<T>(key: string, fallback: T): T {
    const current = vscode.workspace.getConfiguration('cmykerJetVCS');
    const config = current.inspect(key);
    if ([config?.workspaceFolderValue, config?.workspaceValue, config?.globalValue].some(v => v !== undefined))
        return current.get(key, fallback);
    return vscode.workspace.getConfiguration('cmykerJetGit').get(key, current.get(key, fallback));
}
const SCHEME = 'cmyker-jetvcs';
const isRevision = (uri?: vscode.Uri): uri is vscode.Uri => uri?.scheme === SCHEME || uri?.scheme === 'cmyker-jetgit';
export function revUri(root: string, ref: string, file: string) {
    // ref '' = index, 'EMPTY' = empty document
    return vscode.Uri.from({ scheme: SCHEME, path: '/' + file, query: JSON.stringify({ root, ref }) });
}
// A path alone would reuse an open editor's stale index after staging or committing.
function blobUri(root: string, blob: string | undefined, file: string) {
    if (!blob || /^0+$/.test(blob)) return revUri(root, 'EMPTY', file);
    return vscode.Uri.from({ scheme: SCHEME, path: '/' + file, query: JSON.stringify({ root, blob }) });
}
/**
 * Read-only file system for `cmyker-jetvcs:` revision URIs. Serving bytes (not text) lets VS Code open any file type
 * from history in its proper viewer: images, PDFs, media — and image diffs side by side.
 */
export class RevFileSystem implements vscode.FileSystemProvider {
    cache = new Map<string, Uint8Array>();
    emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
    onDidChangeFile = this.emitter.event;
    cachedBytes = 0;
    constructor(private readonly byteLimit = 32 * 1024 * 1024) {}
    async bytes(uri: vscode.Uri) {
        const key = uri.toString();
        const hit = this.cache.get(key);
        if (hit) return hit;
        let request: { root?: unknown; ref?: unknown; blob?: unknown } | null;
        try {
            request = JSON.parse(uri.query);
        } catch {
            throw vscode.FileSystemError.FileNotFound(uri);
        }
        const { root, ref, blob } = request || {};
        const file = uri.path.slice(1);
        const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
        if (typeof root !== 'string' || !path.isAbsolute(root) || root.includes('\0')
            || !uri.path.startsWith('/') || file.includes('\0') || file.split('/').some(p => !p || p === '.' || p === '..')
            || (path.sep === '\\' && file.includes('\\'))
            || (blob === undefined ? typeof ref !== 'string' || /^-|\0/.test(ref)
                : typeof blob !== 'string' || !objectId.test(blob) || ref !== undefined)) {
            throw vscode.FileSystemError.FileNotFound(uri);
        }
        if (ref === 'EMPTY') return new Uint8Array(0);
        const git = new Git(root);
        const data = typeof blob === 'string'
            ? await git.runBuffer(['cat-file', 'blob', blob])
            : await git.showBytes(ref as string, file);

        // HEAD, named branches and the index can change while a diff is open.
        // Concurrent stat/read requests for the same object must count its size only once.
        if ((blob || (typeof ref === 'string' && objectId.test(ref))) && data.byteLength <= this.byteLimit && !this.cache.has(key)) {
            this.cache.set(key, data);
            this.cachedBytes += data.byteLength;
            while (this.cache.size > 200 || this.cachedBytes > this.byteLimit) {
                const [oldest, bytes] = this.cache.entries().next().value!;
                this.cachedBytes -= bytes.byteLength;
                this.cache.delete(oldest);
            }
        }
        return data;
    }
    async stat(uri: vscode.Uri) {
        return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: (await this.bytes(uri)).byteLength, permissions: vscode.FilePermission.Readonly };
    }
    readFile(uri: vscode.Uri) { return this.bytes(uri); }
    watch() { return new vscode.Disposable(() => { }); }
    readDirectory() { return []; }
    createDirectory() { throw vscode.FileSystemError.NoPermissions(); }
    writeFile() { throw vscode.FileSystemError.NoPermissions(); }
    delete() { throw vscode.FileSystemError.NoPermissions(); }
    rename() { throw vscode.FileSystemError.NoPermissions(); }
}
/** True when the file looks binary (a NUL byte in its first 8 KB), like git's own check. */
function isBinaryFile(file: string) {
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
export class JetVCSProvider implements vscode.WebviewViewProvider {
    static readonly viewType = 'cmykerJetVCS.log';
    views = new Set<vscode.WebviewView>();
    active?: vscode.WebviewView;
    commitView?: vscode.WebviewView;
    pendingMerge?: { root: string; message: string };
    private pendingGeneration?: string;
    private readonly generating = new WeakSet<vscode.WebviewView>();
    pendingConflictRoot?: string;
    logView?: vscode.WebviewView;
    roots: string[] = [];
    private editorRoot?: string;
    repoIdx = 0;
    limit = PAGE;
    filter: LogFilter = { branch: null, search: '', author: '' };
    pendingFocus = '';
    pending = new Map<number, PendingDialog>();
    starting = new WeakSet<vscode.WebviewView>();
    modalId = 0;
    fileComparisons = new WeakMap<vscode.WebviewView, ComparisonSession>();
    busy = false;
    activeSyncs: { button: SyncButton; label: string }[] = [];
    refreshTimer?: NodeJS.Timeout;
    refreshing?: Promise<void>;
    refreshAgain = false;
    authorsCache = new Map<string, { at: number; list: string[] }>();
    badge?: vscode.ViewBadge;
    constructor(readonly ctx: vscode.ExtensionContext) {}
    get git() {
        return this.roots[this.repoIdx] ? new Git(this.roots[this.repoIdx]) : undefined;
    }
    get scriptDir() {
        return vscode.Uri.joinPath(this.ctx.extensionUri, 'dist', 'media');
    }
    get iconDir() {
        return vscode.Uri.joinPath(this.ctx.extensionUri, 'node_modules', '@vscode', 'codicons', 'dist');
    }
    resolveWebviewView(view: vscode.WebviewView) {
        this.views.add(view);
        this.starting.add(view);
        this.active = view;
        if (view.viewType !== JetVCSProvider.viewType) view.badge = this.badge;
        view.onDidDispose(() => {
            this.views.delete(view);
            for (const dialog of this.pending.values()) {
                if (dialog.view === view) dialog.resolve();
            }
            if (this.commitView === view) this.commitView = undefined;
            if (this.logView === view) this.logView = undefined;
        });
        view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.ctx.extensionUri, 'media'), this.scriptDir, this.iconDir] };
        view.webview.html = this.html(view.webview, view.viewType === 'cmykerJetVCS.commit' ? 'commit' : view.viewType === 'cmykerJetVCS.side' ? 'side' : 'panel');
        view.webview.onDidReceiveMessage(async (m: WebviewMessage) => {
            this.active = view;
            try {
                await this.onMessage(m, view);
            } catch (e) {
                const message = errorMessage(e);
                if (m.type === 'branchFilesDiff')
                    return sendToView(view, { type: 'branchFiles', id: m.id, error: message });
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
    html(w: vscode.Webview, mode: 'commit' | 'side' | 'panel') {
        const nonce = [...Array(24)].map(() => Math.random().toString(36)[2]).join('');
        const style = (file: string) => w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', file));
        const script = (file: string) => w.asWebviewUri(vscode.Uri.joinPath(this.scriptDir, file));
        return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src ${w.cspSource}; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${w.asWebviewUri(vscode.Uri.joinPath(this.iconDir, 'codicon.css'))}">
<link rel="stylesheet" href="${style('main.css')}">
<link rel="stylesheet" href="${style('logFilters.css')}">
${mode === 'commit' ? '<link rel="stylesheet" href="' + style('commitReview.css') + '">' : ''}
</head><body><div id="app" data-mode="${mode}"></div>
<script nonce="${nonce}" src="${script('logFilters.js')}"></script>
<script nonce="${nonce}" src="${script('draft.js')}"></script>
${mode === 'commit' ? `<script nonce="${nonce}" src="${script('commitReview.js')}"></script>` : ''}
<script nonce="${nonce}" src="${script('main.js')}"></script></body></html>`;
    }
    post(msg: HostMessage) {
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
        const found = new Set<string>();
        for (const f of vscode.workspace.workspaceFolders || []) {
            const r = await Git.findRoot(f.uri.fsPath);
            if (r)
                found.add(r);
        }
        // File history may have selected a nested or external repository. Keep
        // it only while selected and never substitute an enclosing repository.
        const editorRoot = this.editorRoot;
        const valid = editorRoot && !found.has(editorRoot) && await Git.findRoot(editorRoot) === editorRoot;
        if (editorRoot !== this.editorRoot) return;
        const previous = this.roots[this.repoIdx];
        if (valid && previous === editorRoot) found.add(previous);
        else this.editorRoot = undefined;
        if (previous && !found.has(previous)) {
            this.filter = { branch: null, search: '', author: '' };
            this.pendingFocus = '';
            this.limit = PAGE;
        }
        this.roots = [...found];
        this.repoIdx = Math.max(0, this.roots.indexOf(previous));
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
                if (git.root !== this.git?.root) return;
                const state = { repos: this.roots.map(root => ({ root, name: path.basename(root) })),
                    repo: this.repoIdx, current, conflicts, op, labels: conflicts.length ? await git.conflictLabels() : null,
                    status: entries.map(e => ({ ...e, staged: isStaged(e), changed: isChanged(e) })) };
                this.setBadge(state.status);
                for (const view of visible) sendToView(view, { type: 'state', state });
                return;
            }
            const state = await this.buildState(git);
            if (git.root !== this.git?.root) return;
            this.setBadge(state.status);
            this.post({ type: 'state', state });
            if (this.logView?.visible && this.pendingConflictRoot === git.root && git.root === this.git?.root) {
                this.pendingConflictRoot = undefined;
                sendToView(this.logView, { type: 'modal', id: 0, kind: 'conflicts', data: {} });
            }
        }
        catch (e) {
            this.post({ type: 'error', message: errorMessage(e) });
        }
    }
    /** Number of files in Changes / Staged Changes on the JetVCS icon (activity bar and panel tab). */
    setBadge(status: Status[]) {
        const n = status.length;
        const staged = status.filter(s => isStaged(s)).length;
        const changed = status.filter(s => isChanged(s) || s.conflicted).length;
        this.badge = n ? { value: n, tooltip: `${n} changed file${n === 1 ? '' : 's'} (${changed} in Changes, ${staged} staged)` } : undefined;
        for (const v of this.views)
            if (v.viewType !== JetVCSProvider.viewType) v.badge = this.badge;
    }
    /** `shortlog --all` walks the whole history: serve it from cache and revalidate in the background. */
    async authors(git: Git) {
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
    async buildState(git: Git): Promise<LogState> {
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
            if (base && tip && !missingBranch) {
                if (base.hash !== comparison.hashes[0] || tip.hash !== comparison.hashes[1])
                    f.comparison = await git.compareBranches(base, tip);
                revs = [base.hash + '..' + tip.hash];
            }
        }
        if (f.hashes)
            revs = f.hashes.length ? f.hashes : ['--no-walk'];
        let commits: Commit[] = [], filterError: string | undefined;
        if (!missingBranch && (!f.hashes || f.hashes.length)) {
            try {
                commits = await git.log({ limit: this.limit + 1, revs, search, author: f.author, noWalk: !!f.hashes, filters: f });
            } catch (e) {
                if (errorCode(e) !== 'LOG_FILTER') throw e;
                filterError = errorMessage(e);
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
        const graph = filtered ? null : computeGraph(commits);
        // reachability from HEAD within the loaded window
        const byHash = new Map(commits.map(c => [c.hash, c]));
        const reach = new Set<string>();
        const stack = cur.hash ? [cur.hash] : [];
        while (stack.length) {
            const h = stack.pop()!;
            if (reach.has(h))
                continue;
            reach.add(h);
            const c = byHash.get(h);
            if (c)
                stack.push(...c.parents);
        }
        // Filters can hide HEAD or intermediate commits. Ask Git which of the
        // remaining rows are outside HEAD, without sending long argv lists or
        // loading the full history of unrelated branches into the extension.
        if (cur.hash && (filtered || f.branch)) {
            const candidates = new Set(commits.map(c => c.hash).filter(hash => !reach.has(hash)));
            const limit = Math.max(1024, candidates.size);
            while (candidates.size) {
                const out = await git.run(['rev-list', '--stdin', '^' + cur.hash, '-n' + limit],
                    { input: [...candidates].join('\n') + '\n' });
                const outside = out.trim().split(/\s+/);
                for (const hash of outside) candidates.delete(hash);
                // At the limit, retry without the tips already classified. Their
                // hidden ancestors may have filled the entire previous batch.
                if (outside.length < limit) break;
            }
            for (const hash of candidates) reach.add(hash);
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
            favorites: this.ctx.workspaceState.get<string[]>('jetvcs.favorites:' + git.root, []),
            status: status.map(s => ({ ...s, staged: isStaged(s), changed: isChanged(s) }))
        };
    }
    // ---------- message handling ----------
    async onMessage(m: WebviewMessage, view: vscode.WebviewView) {
        const git = this.git;
        const dedicated = view.viewType === 'cmykerJetVCS.commit';
        // Modal replies must reach the operation holding the guard. All repository
        // actions below are tied to the state displayed in the originating view.
        switch (m.type) {
            case 'ready':
                this.starting.delete(view);
                for (const dialog of this.pending.values()) {
                    if (dialog.view === view) dialog.send();
                }
                if (view.viewType === JetVCSProvider.viewType) this.logView = view;
                if (dedicated) {
                    this.commitView = view;
                    this.deliverMergeMessage();
                }
                this.showSyncProgress();
                await this.refresh();
                if (dedicated) this.deliverGenerationRequest();
                return;
            case 'refresh': return this.refresh();
            case 'loadMore':
                this.limit += PAGE;
                return this.refresh();
            case 'setFilter':
                this.filter = { ...this.filter, ...m.filter };
                if ('branch' in m.filter) delete this.filter.comparison;
                this.limit = PAGE;
                return this.refresh();
            case 'selectRepo': {
                const index = m.targetRoot === undefined ? m.index : this.roots.indexOf(m.targetRoot);
                if (this.busy || index === undefined || !Number.isInteger(index) || !this.roots[index] || (m.root && m.root !== git?.root))
                    return this.refresh();
                this.repoIdx = index;
                this.limit = PAGE;
                this.filter = { branch: null, search: '', author: '' };
                return this.refresh();
            }
            case 'clearHistory':
                this.filter = { ...this.filter, hashes: null, label: '' };
                this.limit = PAGE;
                return this.refresh();
            case 'modalResult': {
                const p = this.pending.get(m.id);
                if (p?.view === view) p.resolve(m.value);
                return;
            }
            case 'closeBranchFiles':
                if (this.fileComparisons.get(view)?.id === m.id) this.fileComparisons.delete(view);
                return;
            case 'share':
                if (!this.busy && m.root === git?.root) return this.share();
                return;
        }
        if (!git || m.root !== git.root) {
            if (dedicated && (m.type === 'reviewAction' || m.type === 'commit'))
                sendToView(view, { type: 'reviewDone' });
            return this.refresh();
        }
        switch (m.type) {
            case 'favorite': {
                if (m.root !== git.root || typeof m.ref !== 'string' || !/^refs\/(heads|remotes)\//.test(m.ref)) return;
                const key = 'jetvcs.favorites:' + git.root;
                const favorites = new Set(this.ctx.workspaceState.get<string[]>(key, []));
                if (m.add) favorites.add(m.ref);
                else favorites.delete(m.ref);
                await this.ctx.workspaceState.update(key, [...favorites]);
                return this.refresh();
            }
            case 'revealActiveFile': {
                // A focused webview can leave activeTextEditor unset. A diff tab still
                // identifies its working copy, even when focus was on the original.
                const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as { modified?: vscode.Uri; uri?: vscode.Uri } | undefined;
                const uri = input?.modified || vscode.window.activeTextEditor?.document.uri || input?.uri;
                let file;
                if (uri?.scheme === 'file') {
                    const inside = (p: string) => p !== '..' && !p.startsWith('..' + path.sep) && !path.isAbsolute(p);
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
                return sendToView(view, { type: 'revealFile', root: git.root, file });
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
                const ext = vscode.extensions.getExtension<GitExtension>('vscode.git');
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
                    return sendToView(view, { type: 'setMessage', force: true, message: picked.message });
                return;
            }
            case 'reviewPreview': {
                let preview;
                try {
                    preview = await reviewPatch(git, m.file, m.staged);
                } catch (e) {
                    preview = { notice: errorMessage(e) };
                }
                return sendToView(view, { type: 'reviewPreview', id: m.id, preview });
            }
            case 'reviewAction': return this.guard(git, 'Commit review', async () => {
                if (m.action === 'rollback') {
                    await this.confirm(`Roll back ${m.index === undefined ? 'all unstaged changes' : 'this change'} in ${m.file}?`, 'Roll Back');
                    assertSaved(git, [m.file]);
                }
                if (m.root !== this.git?.root) return;
                if (m.index !== undefined) return applyReviewHunk(git, m);
                if (m.action === 'inclusion') return setReviewInclusion(git, m.entries, m.include);
                if (m.action === 'rollback') return rollbackReviewFile(git, m);
            }).finally(() => sendToView(view, { type: 'reviewDone' }));
            case 'select': {
                if (m.root !== git.root || !m.hashes.length) return;
                // Reply to the requesting view only. Log and sidebar have independent selections.
                const respond = (details: Extract<HostMessage, { type: 'details' }>['details']) => sendToView(view, { type: 'details', id: m.id, root: git.root, details });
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
                    return respond({ error: errorMessage(e) });
                }
            }
            case 'openCommitFile':
                if (m.root === git.root) return this.openCommitFile(git, m.hash, m.file, m.parent);
                return;
            case 'openSource': return this.openSource(git, m.hash, m.file);
            case 'commitAction': return this.guard(git, `JetVCS: ${m.action}`, () => this.commitAction(git, m.action, m.hashes));
            case 'openBranchDiffFile': {
                const session = this.fileComparisons.get(view);
                if (!session || session.id !== m.id || session.root !== git.root || !Number.isInteger(m.index)) return;
                if (!session.files) return;
                const file = session.files[m.index];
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
                const [base, tip] = pair;
                if (!base || !tip)
                    throw new Error('A selected branch no longer exists. Refresh the branch list.');
                if (this.git?.root !== git.root) return;
                if (filesRequested) {
                    const { leftHash, files } = await git.branchFileComparison(base.hash, tip.hash, m.mode);
                    const session = this.fileComparisons.get(view);
                    if (session?.id !== m.id || this.git?.root !== git.root) return;
                    const leftLabel = m.mode === 'changes' ? `common ancestor ${leftHash.slice(0, 8)}` : base.name;
                    Object.assign(session, { leftHash, leftLabel, tip, files });
                    return sendToView(view, { type: 'branchFiles', id: m.id, files });
                }
                const comparison = await git.compareBranches(base, tip, !m.keepDirection);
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
                            const result = await this.syncing('pull', () => updateBranch(git, m.full ?? ''), label);
                            vscode.window.showInformationMessage(result);
                        } catch (error) {
                            vscode.window.showErrorMessage('Branch update failed: ' + errorMessage(error));
                        }
                    });
                }
                return this.guard(git, `JetVCS: ${m.action}`, () => this.branchAction(git, m.action, m.branch, m.full));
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
            case 'stage': return this.guard(git, 'Stage', () => setReviewInclusion(git, m.entries, true));
            case 'unstage': return this.guard(git, 'Unstage', () => setReviewInclusion(git, m.entries, false));
            case 'markResolved':
                if (!m.entry?.conflicted) return;
                return this.resolve(git, 'markResolved', [m.entry.path]);
            case 'discard': return this.guard(git, 'Discard', () => this.discard(git, m.entries));
            case 'openChange': return this.openChange(git, m.entry, m.staged, dedicated);
            case 'commit': {
                try {
                    return await this.guard(git, 'Commit', async () => {
                        const current = await git.currentBranch();
                        if (git.root !== m.root || current.name !== m.head?.name || current.hash !== m.head?.hash)
                            throw new Error('The active branch or commit changed. Review the current changes and retry.');
                        return this.commit(git, m.message, !!m.amend, !!m.push, dedicated, { view, head: current, revision: m.revision });
                    });
                } finally {
                    if (dedicated) sendToView(view, { type: 'reviewDone' });
                }
            }
            case 'generate': return this.generateForView(git, view, m);
            case 'amendMessage': {
                const c = await git.tryRun(['log', '-1', '--format=%B']);
                return sendToView(view, { type: 'setMessage', message: (c || '').trim(), force: true, amend: true, root: git.root });
            }
        }
    }
    async guard(git: Git, title: string, fn: () => Thenable<unknown>) {
        if (this.busy) return;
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
    async reportError(git: Git, e: unknown) {
        if (e && typeof e === 'object' && 'cancelled' in e && e.cancelled)
            return;
        if (errorCode(e) === 'DIRTY_EDITOR') return vscode.window.showErrorMessage(errorMessage(e));
        const conflicts = await git.conflicts().catch(() => []);
        if (conflicts.length) {
            this.post({ type: 'modal', id: 0, kind: 'conflicts', data: {} });
            return;
        }
        const op = await git.opState().catch(() => null);
        if (op)
            vscode.window.showWarningMessage(`${op} stopped: ${firstLine(errorMessage(e))}. Continue or Abort in JetVCS.`);
        else
            vscode.window.showErrorMessage(errorMessage(e));
    }
    // ---------- merge / conflicts ----------
    async mergeDialog(git: Git, branch?: string) {
        const cur = await git.currentBranch();
        const sources = (await git.branches()).filter(b => !b.current);
        const names = sources.map(b => b.name);
        const res = await this.askModal('merge', { current: cur.name, branch, names });
        if (!res || !res.branch) return;
        const source = sources.find(b => b.name === res.branch);
        if (!source) throw new Error('The source branch changed. Open Merge again.');
        let message = res.message;
        if (!message?.trim() && res.mode !== 'squash' && res.mode !== 'ff-only') {
            // Merging the verified ID directly would lose the branch name. Give
            // Git the same description it reads from FETCH_HEAD for a named ref.
            const kind = source.remote ? 'remote-tracking branch' : 'branch';
            const name = source.full.replace(/^refs\/(heads|remotes)\//, '');
            const input = `${source.hash}\t\t${kind} '${name}' of .\n`;
            message = (await git.run(['fmt-merge-msg'], { input })).trimEnd();
        }
        const now = await git.currentBranch();
        if (!(await git.branches()).some(b => b.full === source.full && b.hash === source.hash) ||
            this.git?.root !== git.root || now.name !== cur.name || now.hash !== cur.hash)
            throw new Error('The target or source branch changed. Open Merge again.');
        await this.doMerge(git, source.hash, { ...res, message });
    }
    async doMerge(git: Git, ref: string, o: MergeOptions) {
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
            sendToView(this.commitView, { type: 'setMessage', message });
    }
    async showConflicts(root: string) {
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
    async resolve(git: Git, action: Resolution, paths: string[]) {
        if (!Array.isArray(paths) || !paths.length || !['merge', 'ours', 'theirs', 'markResolved'].includes(action)) return;
        if (action === 'merge') {
            const done = () => this.afterResolve(git);
            for (const f of await git.conflicts())
                if (paths.includes(f.path)) await MergeTool.show(this.ctx, git, f, done, vscode);
            return;
        }
        await this.guard(git, 'Resolve conflicts', async () => {
            const files = (await git.conflicts()).filter(c => paths.includes(c.path));
            if (files.length !== paths.length || this.git?.root !== git.root) return;
            for (const file of files) await workingSnapshot(git, file.path);
            assertSaved(git, paths);
            if (action === 'markResolved') await git.runPaths(['add', '-A'], paths);
            else await git.acceptSide(files, action);
            await this.afterResolve(git, true);
        });
    }
    async afterResolve(git: Git, refreshed = false) {
        if (!refreshed)
            await this.refresh();
        if ((await git.conflicts()).length)
            return;
        // the Conflicts dialog switches to "All conflicts resolved — Continue"
        if (git.root === this.git?.root && await git.opState())
            this.post({ type: 'modal', id: 0, kind: 'conflicts', data: {} });
    }
    cancel(): never { throw Object.assign(new Error('cancelled'), { cancelled: true }); }
    async askModal<K extends keyof ModalResults>(kind: K, data: Extract<HostDialog, { kind: K }>['data']): Promise<ModalResults[K] | undefined> {
        const visible = () => this.active?.visible && this.views.has(this.active)
            ? this.active : [...this.views].find(view => view.visible);
        if (!visible()) await vscode.commands.executeCommand('cmykerJetVCS.log.focus');
        const view = visible();
        if (!view) throw new Error('Open a JetVCS view and try again.');
        return new Promise((resolve, reject) => {
            const id = ++this.modalId;
            // Do not time out a user reading a dialog. Bound only the initial delivery.
            const timeout = setTimeout(() => finish(undefined, new Error('The JetVCS view did not respond.')), 15000);
            const finish = (value?: ModalResults[keyof ModalResults] | null, error?: unknown) => {
                clearTimeout(timeout);
                this.pending.delete(id);
                if (error) reject(error);
                else resolve((value ?? undefined) as ModalResults[K] | undefined);
            };
            const send = async () => {
                try {
                    const delivered = await view.webview.postMessage({ type: 'modal', id, kind, data });
                    clearTimeout(timeout);
                    if (delivered === false) finish();
                } catch (error) {
                    finish(undefined, error);
                }
            };
            this.pending.set(id, { view, resolve: finish, send });
            if (!this.starting.has(view)) send();
        });
    }
    async confirm(msg: string, ok: string) {
        const r = await vscode.window.showWarningMessage(msg, { modal: true }, ok);
        if (r !== ok)
            this.cancel();
    }
    /** Opens a file in its default editor: text editor, or image / PDF / media preview for binaries. */
    async open(file: string) {
        try {
            await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file));
        }
        catch (e) {
            vscode.window.showErrorMessage(errorMessage(e));
        }
    }
    // ---------- files / diffs ----------
    async openCommitFile(git: Git, hash: string, f: FileChange, parent?: string) {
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
    async openSource(git: Git, hash: string, f: FileChange) {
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
            const then = splitText(await git.show(hash, f.path)).lines, now = splitText(doc.getText()).lines;
            const r = mapRange(diffLines(then, now), a, b, 'A');
            const last = Math.max(r.a, Math.min(r.b, now.length) - 1);
            range = new vscode.Range(Math.min(r.a, Math.max(0, now.length - 1)), 0, last, doc.lineAt(Math.min(last, doc.lineCount - 1)).text.length);
        }
        const ed = await vscode.window.showTextDocument(doc, { selection: range, preview: false });
        ed.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }
    /** Context key for the editor-title "Open File" button: the revision's file exists in the working tree. */
    updateRevContext(ed?: vscode.TextEditor) {
        let ok = false;
        if (ed && isRevision(ed.document.uri)) {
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
    async openRevFile(arg?: vscode.Uri) {
        const ed = vscode.window.activeTextEditor;
        const uri = ed && isRevision(ed.document.uri) ? ed.document.uri : arg;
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
            const r = mapRange(diffLines(splitText(ed.document.getText()).lines, splitText(doc.getText()).lines), from, from + 1, 'A');
            line = Math.min(r.a, Math.max(0, doc.lineCount - 1));
        }
        const pos = new vscode.Position(line, 0);
        const out = await vscode.window.showTextDocument(doc, { selection: new vscode.Range(pos, pos), preview: false });
        out.revealRange(new vscode.Range(pos, pos), atTop ? vscode.TextEditorRevealType.AtTop : vscode.TextEditorRevealType.InCenter);
    }
    // ---------- history for selection / file (editor context menu) ----------
    /** Filters the log to `hashes` and focuses the first one. */
    async showHistory(root: string, hashes: string[], label: string) {
        await this.discoverRepos();
        let idx = this.roots.indexOf(root);
        if (idx < 0) {
            this.editorRoot = root;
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
    async historyForEditor(kind: 'file' | 'selection') {
        const ed = vscode.window.activeTextEditor;
        if (!ed || ed.document.uri.scheme !== 'file') {
            vscode.window.showWarningMessage('Open a file from the repository first.');
            return;
        }
        const file = ed.document.uri.fsPath;
        const root = await Git.findRoot(path.dirname(file));
        if (!root) {
            vscode.window.showWarningMessage('This file is not inside a Git repository.');
            return;
        }
        const git = new Git(root);
        try {
            // Git reports a physical root. Resolve the parent but preserve the
            // tracked entry itself when it is a symbolic link.
            const parent = await fs.promises.realpath(path.dirname(file));
            const rel = path.relative(root, path.join(parent, path.basename(file))).split(path.sep).join('/');
            if (kind === 'file')
                return this.showHistory(root, await git.fileHistory(rel), path.basename(rel));
            const { s, e } = selLines(ed);
            if (await git.tryRun(['ls-files', '--error-unmatch', '--', rel]) === undefined) {
                vscode.window.showWarningMessage(`${rel} is not tracked by Git yet.`);
                return;
            }
            // git log -L reads the committed file: map the selection from the (possibly edited) buffer to HEAD's version
            const head = splitText(await git.show('HEAD', rel)).lines, now = splitText(ed.document.getText()).lines;
            const r = mapRange(diffLines(head, now), s - 1, e, 'B');
            if (r.b <= r.a || !head.length) {
                vscode.window.showInformationMessage('The selected lines are not committed yet.');
                return;
            }
            await this.showHistory(root, await git.lineHistory(rel, r.a + 1, Math.min(r.b, head.length)), `${path.basename(rel)}:${s}-${e}`);
        }
        catch (err) {
            vscode.window.showErrorMessage(firstLine(errorMessage(err)));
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
        let folder = '', entries: { timestamp: number; id: string; source?: string }[] = [];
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
        const { s, e } = selLines(ed);
        let a = s - 1, b = e;
        let newer = { lines: splitText(ed.document.getText()).lines, uri: ed.document.uri, time: 0, source: 'Current' };
        const items = [];
        for (const en of [...entries].sort((x, y) => y.timestamp - x.timestamp)) {
            const f = path.join(folder, en.id);
            if (!fs.existsSync(f))
                continue;
            const older = splitText(fs.readFileSync(f, 'utf8')).lines;
            const r = mapRange(diffLines(older, newer.lines), a, b, 'B');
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
    async openChange(git: Git, entry: Status, staged: boolean, dedicated: boolean) {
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
    /** Discard only working changes. Recheck the whole group after the confirmation
     * so edits or replacements made while the user was deciding survive intact. */
    async discard(git: Git, entries: Status[]) {
        if (!Array.isArray(entries) || !entries.length) return;
        const names = entries.map(e => e.path);
        const snapshot = async () => {
            const current = new Map((await git.status()).filter(e => !e.conflicted && isChanged(e)).map(e => [e.path, e]));
            const stamps = [];
            for (const entry of entries) {
                const actual = current.get(entry.path);
                if (!actual || (Object.keys(actual) as (keyof Status)[]).some(key => actual[key] !== entry[key]) || actual.oldPath !== entry.oldPath)
                    throw new Error('The selected files changed. Check the refreshed list and try again.');
                stamps.push(await workingSnapshot(git, entry.path));
            }
            assertSaved(git, names);
            return stamps;
        };
        const before = await snapshot();
        const tracked = entries.filter(e => !e.untracked).map(e => e.path);
        const untracked = entries.filter(e => e.untracked).map(e => e.path);
        const label = names.length === 1 ? "'" + names[0] + "'" : names.length + ' files';
        const deletion = untracked.length ? ' This deletes ' + untracked.length + ' untracked ' +
            (untracked.length === 1 ? 'file' : 'files') + ' from disk.' : '';
        await this.confirm('Discard changes in ' + label + '?' + deletion + ' This cannot be undone.', tracked.length ? 'Discard' : 'Delete');
        const after = await snapshot();
        if (this.git?.root !== git.root || before.some((stamp, i) => stamp !== after[i]))
            throw new Error('The selection changed during confirmation. Review the files and retry.');
        await git.runPaths(['restore', '--worktree'], tracked);
        await git.runPaths(['clean', '-f'], untracked, false);
    }
    // ---------- commit panel ----------
    async commit(git: Git, message: string, amend: boolean, push: boolean, stagedOnly = false,
        draft?: DraftTarget & { view: vscode.WebviewView }) {
        if (!message.trim() && !amend) {
            vscode.window.showWarningMessage('Enter a commit message.');
            this.cancel();
        }
        if (!amend && !(await git.hasStaged())) {
            if (stagedOnly) throw new Error('Include a file or a change before committing.');
            const entries = await git.status();
            if (!entries.some(e => !e.conflicted)) {
                vscode.window.showInformationMessage('There are no changes to commit.');
                this.cancel();
            }
            if (entries.some(e => e.conflicted || isStaged(e)))
                throw new Error('The index changed. Review the current selection before committing.');
            if (!setting('smartCommit', false)) {
                const head = await git.currentBranch();
                const stamps = async () => {
                    const result = [];
                    for (const entry of entries) result.push(await workingSnapshot(git, entry.path));
                    return result;
                };
                const before = await stamps();
                const r = await vscode.window.showWarningMessage('There are no staged changes to commit.\n\nWould you like to stage all your changes and commit them directly?', { modal: true }, 'Yes', 'Always');
                if (!r)
                    this.cancel();
                const current = await git.currentBranch();
                if (this.git?.root !== git.root || current.name !== head.name || current.hash !== head.hash ||
                    JSON.stringify(await git.status()) !== JSON.stringify(entries) ||
                    JSON.stringify(await stamps()) !== JSON.stringify(before))
                    throw new Error('The branch or files changed during confirmation. Review the changes and retry.');
                if (r === 'Always')
                    await vscode.workspace.getConfiguration('cmykerJetVCS').update('smartCommit', true, vscode.ConfigurationTarget.Global);
            }
            await setReviewInclusion(git, entries, true);
        }
        const args = ['commit'];
        if (amend)
            args.push('--amend');
        if (message.trim())
            args.push('-m', message);
        else
            args.push('--no-edit');
        await git.run(args);
        if (draft && this.views.has(draft.view) && this.git?.root === git.root && Number.isSafeInteger(draft.revision))
            sendToView(draft.view, { type: 'setMessage', message: '', force: true, root: git.root,
                head: draft.head, revision: draft.revision });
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
        const committed = await git.currentBranch();
        vscode.window.showInformationMessage(`Committed: ${subject}`, action).then(pick => {
            if (pick !== action) return;
            return this.guard(git, 'JetVCS: ' + action, async () => {
                const current = await git.currentBranch();
                if (this.git?.root !== git.root || current.name !== committed.name || current.hash !== committed.hash)
                    return vscode.window.showWarningMessage('The repository or branch changed. Review it before publishing.');
                return hasRemote ? this.push(git, amend) : this.shareFlow(git);
            });
        });
    }
    // The palette can focus Commit before its webview is ready. Ask that view
    // for the same draft snapshot the Generate button would have sent.
    async generate() {
        this.pendingGeneration = this.git?.root;
        if (!this.pendingGeneration || !this.commitView) return;
        await this.refresh();
        this.deliverGenerationRequest();
    }
    private deliverGenerationRequest() {
        const root = this.pendingGeneration;
        this.pendingGeneration = undefined;
        if (root && root === this.git?.root && this.commitView)
            sendToView(this.commitView, { type: 'requestGeneration', root });
    }
    private async generateForView(git: Git, view: vscode.WebviewView, { head, revision }: DraftTarget) {
        if (!Number.isSafeInteger(revision) || this.generating.has(view) || !this.views.has(view)) return;
        const current = async () => {
            const branch = await git.currentBranch();
            return this.views.has(view) && this.git?.root === git.root && branch.name === head?.name &&
                branch.hash === head.hash && branch.detached === head.detached;
        };
        this.generating.add(view);
        sendToView(view, { type: 'generating', on: true });
        try {
            if (!await current()) return;
            const msg = await generateCommitMessage(git);
            if (await current())
                sendToView(view, { type: 'setMessage', message: msg, force: true, root: git.root, head, revision });
        }
        catch (e) {
            vscode.window.showWarningMessage(errorMessage(e));
        }
        finally {
            this.generating.delete(view);
            if (this.views.has(view)) sendToView(view, { type: 'generating', on: false });
        }
    }
    // ---------- toolbar / push / pull ----------
    async toolbar(git: Git, action: string) {
        switch (action) {
            case 'fetch':
                await git.run(['fetch', '--all', '--prune']);
                break;
            case 'pull': return this.pull(git);
            case 'push': return this.push(git, false);
            case 'share': return this.shareFlow(git);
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
    async pull(git: Git, strategy = setting<string>('pullStrategy', 'merge')) {
        const args = ['pull', '--no-edit', '--autostash'];
        args.push(strategy === 'rebase' ? '--rebase' : strategy === 'ff-only' ? '--ff-only' : '--no-rebase');
        await this.syncing('pull', () => git.run(args));
    }
    showSyncProgress() {
        this.post({ type: 'syncing', progress: this.activeSyncs.at(-1) ?? null });
    }
    async syncing<T>(button: SyncButton, fn: (report: (label: string) => void) => Promise<T>, label = button === 'pull' ? 'Pulling…' : 'Pushing…') {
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
    private async pushRemote(git: Git, configured?: string) {
        const remotes = await git.remotes();
        if (configured) {
            if (!remotes.includes(configured)) throw new Error('The configured push remote is unavailable.');
            return configured;
        }
        if (!remotes.length) throw new Error('No remote configured.');
        if (remotes.length === 1) return remotes[0];
        const remote = await vscode.window.showQuickPick(remotes, { title: 'Choose a remote to push to' });
        if (!remote) this.cancel();
        return remote;
    }
    // Branch and tag menu actions can target an inactive ref. Never let HEAD
    // or an alphabetically earlier remote choose what is published.
    private async pushDestination(git: Git, ref: string, expected?: Branch) {
        await git.run(['check-ref-format', ref]);
        const read = async () => {
            const format = '%(refname)%00%(objectname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(push:remotename)%00%(push:remoteref)%00%(upstream)';
            return (await git.run(['for-each-ref', '--count=1', '--format=' + format, ref])).trimEnd();
        };
        const snapshot = await read();
        const [full, hash, trackingRemote, trackingRef, pushRemote, pushRef, upstream] = snapshot.split('\0');
        if (full !== ref || (expected && expected.hash !== hash))
            throw new Error('The selected branch or tag changed. Refresh and retry.');
        const remote = await this.pushRemote(git, pushRemote || trackingRemote);
        const dest = pushRef || (remote === trackingRemote && trackingRef) || ref;
        const branch = ref.startsWith('refs/heads/');
        if (branch && !dest.startsWith('refs/heads/')) throw new Error('Choose a branch as the push destination.');
        const urls = () => git.run(['remote', 'get-url', '--push', '--all', '--', remote]);
        const before = await urls();
        const verify = async () => {
            if (await read() !== snapshot || await urls() !== before || this.git?.root !== git.root)
                throw new Error('The selected ref or push destination changed. Review it before pushing.');
        };
        const tracking = (remote === trackingRemote && dest === trackingRef && upstream) ||
            'refs/remotes/' + remote + '/' + dest.slice('refs/heads/'.length);
        return { remote, dest, tracking, verify, setUpstream: branch && !trackingRemote };
    }
    private async pushRef(git: Git, ref: string, force = false, expected?: Branch) {
        const target = force ? await this.historyTarget(git) : undefined;
        const { remote, dest, tracking, verify, setUpstream } = await this.pushDestination(git, ref, expected);
        // A background fetch during the prompt must never expand the lease.
        // An empty expected value only permits creating a missing remote ref.
        const lease = force ? (await git.tryRun(['show-ref', '--verify', '--hash', tracking]))?.trim() || '' : '';
        const action = force ? 'Force Push' : 'Push';
        const branch = ref.startsWith('refs/heads/');
        const label = dest.replace(/^refs\/(heads|tags)\//, '');
        await this.confirm(`${action} ${branch ? 'branch' : 'tag'} '${ref.replace(/^refs\/(heads|tags)\//, '')}' to ${remote}/${label}${force ? ' with lease' : ''}?`, action);
        await verify();
        await target?.verify();
        const flags = force ? ['--force-with-lease=' + dest + ':' + lease] : [];
        if (setUpstream) flags.push('-u');
        await this.syncing('push', () => git.run(['push', ...flags, '--', remote, `${ref}:${dest}`]));
    }
    async push(git: Git, force: boolean) {
        if (force) {
            if (!(await git.remotes()).length) return this.shareFlow(git);
            const current = (await git.branches()).find(b => b.current);
            if (!current) throw new Error('Check out a branch before force pushing.');
            return this.pushRef(git, current.full, true, current);
        }
        const target = await this.historyTarget(git);
        const up = await git.upstream();
        let args;
        if (up)
            args = ['push'];
        else {
            const remotes = await git.remotes();
            if (!remotes.length) {
                await this.shareFlow(git);
                return;
            }
            const ref = (await git.run(['symbolic-ref', '--quiet', 'HEAD'])).trim();
            const { remote, dest, verify, setUpstream } = await this.pushDestination(git, ref);
            await verify();
            args = ['push', ...(setUpstream ? ['-u'] : []), '--', remote, ref + ':' + dest];
        }
        await target.verify();
        try {
            await this.syncing('push', () => git.run(args));
        }
        catch (e) {
            if (!up || !isPushRejected(e))
                throw e;
            // JetBrains-style "Push Rejected": integrate the remote commits, then push again
            const cur = await git.currentBranch();
            const merge = 'Merge', rebase = 'Rebase';
            const pref = setting<string>('pullStrategy', 'merge');
            const r = await vscode.window.showWarningMessage(`Push of '${cur.name}' was rejected: the remote has commits you don't have locally.`, { modal: true, detail: 'Update the branch with the remote changes, then push again?' }, ...(pref === 'rebase' ? [rebase, merge] : [merge, rebase]));
            if (!r)
                this.cancel();
            await target.verify();
            if (await git.upstream() !== up) throw new Error('The upstream changed. Review it before updating.', { cause: e });
            await this.pull(git, r === rebase ? 'rebase' : 'merge');
            if (this.git?.root !== git.root || (await git.currentBranch()).name !== cur.name || await git.upstream() !== up)
                throw new Error('The branch or upstream changed. Review it before pushing.', { cause: e });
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
        const g = new Git(folder.uri.fsPath);
        await this.confirm(`'${path.basename(g.root)}' is not a Git repository yet. Create one and share it on GitHub?`, 'Create Repository');
        await g.run(['init']);
        await this.discoverRepos();
        this.repoIdx = Math.max(0, this.roots.indexOf((await Git.findRoot(g.root)) || g.root));
        return this.guard(g, 'Share on GitHub', () => this.shareFlow(g));
    }
    async shareFlow(git: Git) {
        if (!(await shareOnGitHub(git, data => this.askModal('share', data), vscode)))
            this.cancel();
    }
    async input(prompt: string, value: string, validate?: vscode.InputBoxOptions['validateInput']) {
        const v = await vscode.window.showInputBox({ prompt, value, validateInput: validate || (x => x.trim() ? undefined : 'Required') });
        if (v === undefined)
            this.cancel();
        return v.trim();
    }
    // ---------- branch / tag actions ----------
    async branchAction(git: Git, action: string, b: BranchTarget, full?: string) {
        const resolve = async () => {
            const target = (await git.branches()).find(candidate => candidate.full === full);
            if (!target || target.name !== b.name || target.remote !== b.remote || target.hash !== b.hash ||
                target.current !== b.current || this.git?.root !== git.root)
                throw new Error('The selected branch changed. Refresh the branch list and try again.');
            return target;
        };
        const target = await resolve();
        const name = target.full.slice((target.remote ? 'refs/remotes/' : 'refs/heads/').length);
        switch (action) {
            case 'checkout': {
                // Plain checkout can silently restore a same-named file if a branch vanishes.
                const local = b.remote ? name.replace(/^[^/]+\//, '') : name;
                if (b.remote && !await git.tryRun(['show-ref', '--verify', 'refs/heads/' + local]))
                    await git.run(['switch', '-c', local, '--track', '--', target.full]);
                else
                    await git.run(['switch', '--no-guess', '--', local]);
                break;
            }
            case 'newFrom': {
                const n = await this.input(`New branch from ${name}`, '');
                await resolve();
                await git.run(['switch', '-c', n, '--', target.full]);
                break;
            }
            case 'merge':
                await this.mergeDialog(git, target.name);
                break;
            case 'rebase':
                await git.run(['rebase', '--autostash', target.full]);
                break;
            case 'delete': {
                if (b.remote) {
                    const [remote, ...rest] = name.split('/');
                    await this.confirm(`Delete remote branch ${name}?`, 'Delete');
                    await resolve();
                    const dest = 'refs/heads/' + rest.join('/');
                    await git.run(['push', '--force-with-lease=' + dest + ':' + target.hash, '--', remote, ':' + dest]);
                }
                else {
                    try {
                        await git.run(['branch', '-d', name]);
                    }
                    catch (e) {
                        await this.confirm(`${firstLine(errorMessage(e))}\n\nForce delete '${name}'?`, 'Force Delete');
                        await resolve();
                        await git.run(['branch', '-D', name]);
                    }
                }
                break;
            }
            case 'rename': {
                const n = await this.input(`Rename ${name} to`, name);
                await resolve();
                await git.run(['branch', '-m', name, n]);
                break;
            }
            case 'push':
            case 'forcePush':
                if (b.remote || (action === 'forcePush' && !target.current))
                    throw new Error('Select a local branch to push. Force push requires the active branch.');
                return this.pushRef(git, target.full, action === 'forcePush', target);
            case 'pull':
                await this.pull(git);
                break;
            case 'fetch':
                await git.run(['fetch', '--all', '--prune']);
                break;
            case 'showLog':
                this.filter = { ...this.filter, comparison: undefined, branch: target.name };
                this.limit = PAGE;
                break;
        }
    }
    async tagAction(git: Git, action: string, name: string) {
        const ref = 'refs/tags/' + name;
        await git.run(['check-ref-format', ref]);
        const resolve = () => git.tryRun(['show-ref', '--verify', '--hash', ref]);
        const tag = await resolve();
        if (!tag) throw new Error('The selected tag no longer exists. Refresh the tag list.');
        if (action === 'checkout')
            await git.run(['switch', '--detach', '--', tag.trim()]);
        else if (action === 'delete') {
            await this.confirm(`Delete tag ${name}?`, 'Delete');
            if (this.git?.root !== git.root || await resolve() !== tag)
                throw new Error('The selected tag changed. Refresh the tag list.');
            await git.run(['tag', '-d', '--', name]);
        }
        else if (action === 'push')
            await this.pushRef(git, ref);
    }
    // ---------- commit actions ----------
    async rewriteGuard(git: Git, hashes: string[], check?: () => Promise<void>) {
        const verify = check ?? (await this.historyTarget(git)).verify;
        const fp = (await git.run(['rev-list', '--first-parent', 'HEAD'])).split('\n').filter(Boolean);
        const idx = hashes.map(h => fp.indexOf(h));
        if (idx.some(i => i < 0))
            throw new Error('Commit is not on the first-parent line of the current branch.');
        const oldest = Math.max(...idx);
        const base = fp[oldest + 1] || '';
        if (await git.hasMerges(base))
            throw new Error('Range contains merge commits; cannot rewrite non-interactively.');
        // All selected commits descend from the oldest one. A new local branch
        // may have no upstream yet still share that parent with a remote.
        const published = await git.run(['for-each-ref', '--count=1', '--format=%(refname)',
            '--contains=' + fp[oldest], 'refs/remotes']);
        if (published || (await git.upstream() && await git.isAncestor(fp[oldest], '@{u}')))
            await this.confirm('Some of these commits are already pushed. Updating a published branch after rewriting them may require a force push. Continue?', 'Rewrite');
        await verify();
        const range = await git.rangeFromBase(base);
        const apply = async (entries: RebaseEntry[]) => {
            await verify();
            await git.rebaseTodo(base, entries);
        };
        return { range, apply };
    }
    // A rebase plan can still match every commit after checkout of a different
    // branch at the same tip. Pin the branch as well as HEAD across all dialogs.
    private async historyTarget(git: Git) {
        const start = await git.currentBranch();
        const verify = async () => {
            const current = await git.currentBranch();
            if (this.git?.root !== git.root || current.name !== start.name ||
                current.detached !== start.detached || current.hash !== start.hash)
                throw new Error('The repository, branch or commit changed. Review the current history and retry.');
        };
        return { hash: start.hash, verify };
    }
    async commitAction(git: Git, action: string, hashes: string[]) {
        if (!Array.isArray(hashes) || !hashes.length ||
            hashes.some(hash => typeof hash !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)))
            throw new Error('Select one or more full commit IDs.');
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
                const target = await this.historyTarget(git);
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
                await target.verify();
                await git.run(['reset', `--${mode.m}`, h, '--']);
                return;
            }
            case 'revert':
                // Log selections are newest first. Undo dependent changes in that order.
                await git.revert(hashes);
                return;
            case 'undo': {
                const target = await this.historyTarget(git);
                if (target.hash !== h)
                    throw new Error('Only the HEAD commit can be undone.');
                const msg = (await git.run(['log', '-1', '--format=%B', h, '--'])).trim();
                const up = await git.unpushed();
                if (await git.upstream() && !up.has(h))
                    throw new Error('This commit is already pushed.');
                await this.confirm(`Undo commit ${short}? Its changes stay staged.`, 'Undo Commit');
                await target.verify();
                await git.run(['reset', '--soft', h + '^', '--']);
                this.post({ type: 'setMessage', message: msg, force: true });
                return;
            }
            case 'editMessage': {
                const target = await this.historyTarget(git);
                const full = (await git.run(['log', '-1', '--format=%B', h, '--'])).trim();
                const res = await this.askModal('text', { title: 'Edit Commit Message', ok: 'Save', value: full, hint: short });
                if (!res || !res.message.trim())
                    return;
                await target.verify();
                if (target.hash === h) {
                    const up = await git.upstream();
                    if (up && !(await git.unpushed()).has(h))
                        await this.confirm('This commit is already pushed. Amending requires a force push. Continue?', 'Amend');
                    await target.verify();
                    await git.run(['commit', '--amend', '--only', '--no-verify', '-m', res.message]);
                    return;
                }
                const { range, apply } = await this.rewriteGuard(git, [h], target.verify);
                await apply(range.map(c => ({ action: 'pick', hash: c.hash, message: c.hash === h ? res.message : undefined })));
                return;
            }
            case 'fixup':
            case 'squashInto': {
                const target = await this.historyTarget(git);
                const parent = (await git.run(['rev-parse', '--verify', h + '^'])).trim();
                const { range, apply } = await this.rewriteGuard(git, [h, parent], target.verify);
                const kind = action === 'fixup' ? 'fixup' : 'squash';
                let message;
                if (kind === 'squash') {
                    const p = range.find(c => c.hash === parent)!, c = range.find(c => c.hash === h)!;
                    const res = await this.askModal('text', { title: 'Squash Into Parent', ok: 'Squash', value: `${p.body}\n\n${c.body}` });
                    if (!res || !res.message.trim())
                        return;
                    message = res.message;
                } else {
                    await this.confirm(`Fixup ${short} into ${parent.slice(0, 8)}? Only the parent commit message will be kept.`, 'Fixup');
                }
                const entries: RebaseEntry[] = [];
                for (const c of range) {
                    if (c.hash === h)
                        continue;
                    entries.push({ action: 'pick', hash: c.hash });
                    if (c.hash === parent)
                        entries.push({ action: kind, hash: h, message });
                }
                await apply(entries);
                return;
            }
            case 'squash': {
                const { range, apply } = await this.rewriteGuard(git, hashes);
                const sel = new Set(hashes);
                const members = range.filter(c => sel.has(c.hash));
                const res = await this.askModal('text', { title: `Squash ${members.length} Commits`, ok: 'Squash', value: members.map(c => c.body).join('\n\n') });
                if (!res || !res.message.trim())
                    return;
                const entries: RebaseEntry[] = [];
                const lead = members[0];
                for (const c of range) {
                    if (c.hash === lead.hash) {
                        entries.push({ action: 'pick', hash: c.hash });
                        members.slice(1).forEach((m, i, arr) => entries.push({ action: 'squash', hash: m.hash, message: i === arr.length - 1 ? res.message : undefined }));
                    }
                    else if (!sel.has(c.hash))
                        entries.push({ action: 'pick', hash: c.hash });
                }
                await apply(entries);
                return;
            }
            case 'drop': {
                const target = await this.historyTarget(git);
                await this.confirm(`Drop ${hashes.length} commit(s)? Their changes are removed from this branch.`, 'Drop');
                const { range, apply } = await this.rewriteGuard(git, hashes, target.verify);
                const sel = new Set(hashes);
                await apply(range.map(c => ({ action: sel.has(c.hash) ? 'drop' : 'pick', hash: c.hash })));
                return;
            }
            case 'rebaseFrom': {
                const { range, apply } = await this.rewriteGuard(git, [h]);
                const res = await this.askModal('rebase', { entries: range.map(c => ({ hash: c.hash, subject: c.subject, body: c.body, action: 'pick' as const })).reverse() });
                if (!res)
                    return;
                const entries = res.entries.slice().reverse();
                // normalize: first kept commit can't be squash/fixup
                const first = entries.find(e => e.action !== 'drop');
                if (first && (first.action === 'squash' || first.action === 'fixup'))
                    throw new Error('The oldest remaining commit cannot be squash/fixup.');
                await apply(entries);
                return;
            }
            case 'pushUpTo': {
                const head = await this.historyTarget(git);
                const ref = (await git.tryRun(['symbolic-ref', '--quiet', 'HEAD']))?.trim();
                const plan = ref ? await this.pushDestination(git, ref) : undefined;
                const remote = plan?.remote ?? await this.pushRemote(git);
                const branch = await this.input(`Push commits up to ${short} to ${remote}/…`, plan?.dest.slice('refs/heads/'.length) ?? '');
                await git.run(['check-ref-format', 'refs/heads/' + branch]);
                await plan?.verify();
                await head.verify();
                await this.syncing('push', () => git.run(['push', '--', remote, `${h}:refs/heads/${branch}`]));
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
function selLines(ed: vscode.TextEditor) {
    const sel = ed.selection;
    let end = sel.end.line;
    if (sel.end.character === 0 && end > sel.start.line)
        end--; // a selection ending at column 0 doesn't include that line
    return { s: sel.start.line + 1, e: end + 1 };
}
function ago(t: number) {
    const m = Math.round((Date.now() - t) / 60000);
    return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
}
function errorMessage(error: unknown): string {
    return error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);
}
function errorCode(error: unknown) {
    return error && typeof error === 'object' && 'code' in error ? error.code : undefined;
}
function firstLine(s: string) { return (s || '').split('\n').find(l => l.trim()) || ''; }
async function askModel(prompt: string, onError?: (error: string) => void) {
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
                error = firstLine(errorMessage(e));
                if (errorCode(e) === 'NoPermissions')
                    break; // the user declined access; asking another model would prompt again
            }
        }
        onError?.(error || 'the model returned an empty answer');
        return undefined;
    }
    catch (e) {
        onError?.(firstLine(errorMessage(e)));
        return undefined;
    }
}
/** Right after VS Code starts, model providers (Copilot etc.) register their models late, one batch at a time:
 *  wait until the list stops growing instead of taking the first, possibly empty or small-models-only, answer. */
async function chatModels(lm: typeof vscode.lm) {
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
function rankModels(models: vscode.LanguageModelChat[]) {
    const score = (m: vscode.LanguageModelChat) => {
        const id = `${m.family || ''} ${m.id || ''} ${m.name || ''}`.toLowerCase();
        if (/mini|nano|haiku|flash|lite|small/.test(id))
            return 0;
        if (/opus|sonnet|gpt-5|gpt-4\.1|\bo[34]\b|gemini-[\d.]+-pro|claude/.test(id))
            return 2;
        return 1;
    };
    return models.map((m, i) => ({ m, s: score(m), i })).sort((a, b) => b.s - a.s || a.i - b.i).map(x => x.m);
}
export async function generateCommitMessage(git: Git) {
    // staged changes if any; otherwise everything (what "Commit" would stage and commit)
    const { staged, files } = await git.commitScope();
    if (!files.length)
        throw new Error('No changes to describe.');
    const { stat, diff } = await git.stagedDiff(40000, staged);
    const recent = styleExamples(((await git.tryRun(['log', '-15', '--format=%s'])) || '').split('\n')).slice(0, 8);
    const branch = ((await git.tryRun(['branch', '--show-current'])) || '').trim();
    let reason = '';
    const ai = await askModel(PROMPT(stat, diff, recent, branch), r => { reason = r; });
    if (ai && ai.trim())
        return cleanMessage(ai);
    vscode.window.showWarningMessage(`AI commit message unavailable${reason ? `: ${reason}` : ''}. Filled in a basic template instead; please describe the change yourself.`);
    return heuristicMessage(files);
}
/** Non-fast-forward rejection: the remote branch has commits that are not in the local branch. */
function isPushRejected(e: unknown) {
    const stderr = e && typeof e === 'object' && 'stderr' in e ? e.stderr : '';
    const m = `${stderr}\n${errorMessage(e)}`;
    return /\[rejected\]/.test(m) && /(fetch first|non-fast-forward|tip of your current branch is behind)/i.test(m);
}
