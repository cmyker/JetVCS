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
exports.activate = activate;
exports.deactivate = deactivate;
const vscode = __importStar(require("vscode"));
const path = require('node:path');
const fs = require('node:fs/promises');
const provider_1 = require("./provider");
const git_1 = require("./git");
function activate(ctx) {
    const provider = new provider_1.JetVCSProvider(ctx);
    const views = { webviewOptions: { retainContextWhenHidden: true } };
    const revisions = new provider_1.RevFileSystem();
    const readonly = { isReadonly: true, isCaseSensitive: true };
    const command = (name, handler) => vscode.commands.registerCommand('cmykerJetVCS.' + name, handler);
    const focus = () => vscode.commands.executeCommand('cmykerJetVCS.log.focus');
    ctx.subscriptions.push(
        vscode.window.registerWebviewViewProvider('cmykerJetVCS.commit', provider, views),
        vscode.window.registerWebviewViewProvider(provider_1.JetVCSProvider.viewType, provider, views),
        vscode.window.registerWebviewViewProvider('cmykerJetVCS.side', provider, views),
        vscode.workspace.registerFileSystemProvider('cmyker-jetvcs', revisions, readonly),
        command('openCommit', () => vscode.commands.executeCommand('cmykerJetVCS.commit.focus')),
        command('focus', focus),
        command('refresh', () => provider.refresh()),
        command('fetch', () => run(provider, g => provider.toolbar(g, 'fetch'))),
        command('pull', () => run(provider, g => provider.pull(g))),
        command('push', () => run(provider, g => provider.push(g, false))),
        command('share', async () => { await focus(); return provider.share(); }),
        command('merge', async () => { await focus(); return run(provider, g => provider.toolbar(g, 'merge')); }),
        command('resolveConflicts', arg => conflicts(provider, arg, true)),
        command('openMergeEditor', arg => conflicts(provider, arg, false)),
        command('openDiffEditor', (commit, file) => openDiffEditor(provider, commit, file)),
        command('openRevFile', u => provider.openRevFile(u)),
        command('historyForSelection', () => provider.historyForEditor('selection')),
        command('historyForFile', () => provider.historyForEditor('file')),
        command('revealInFinder', u => {
            const uri = u instanceof vscode.Uri ? u : vscode.window.activeTextEditor?.document.uri;
            if (uri) return vscode.commands.executeCommand('revealFileInOS', uri);
        }),
        command('localHistoryForSelection', () => provider.localHistoryForSelection()),
        command('generateCommitMessage', async () => {
            await vscode.commands.executeCommand('cmykerJetVCS.openCommit');
            return provider.generate();
        }),
        vscode.window.onDidChangeActiveTextEditor(ed => provider.updateRevContext(ed)),
        vscode.workspace.onDidChangeWorkspaceFolders(() => provider.refresh()),
        vscode.window.onDidChangeWindowState(s => { if (s.focused) provider.scheduleRefresh(); }),
        vscode.workspace.onDidSaveTextDocument(() => provider.scheduleRefresh())
    );
    // Restore pre-rename diff tabs and custom keyboard shortcuts on upgrade.
    if (!vscode.extensions.getExtension('cmyker.jetgit')) {
        ctx.subscriptions.push(vscode.workspace.registerFileSystemProvider('cmyker-jetgit', revisions, readonly));
        for (const { command: id } of ctx.extension.packageJSON.contributes.commands) {
            ctx.subscriptions.push(vscode.commands.registerCommand(id.replace('cmykerJetVCS.', 'cmykerJetGit.'),
                (...args) => vscode.commands.executeCommand(id, ...args)));
        }
    }
    const w = vscode.workspace.createFileSystemWatcher('**/*');
    const ignore = (u) => /[\\/](node_modules|\.git[\\/](objects|logs))[\\/]/.test(u.fsPath);
    w.onDidChange(u => { if (!ignore(u))
        provider.scheduleRefresh(); });
    w.onDidCreate(u => { if (!ignore(u))
        provider.scheduleRefresh(); });
    w.onDidDelete(u => { if (!ignore(u))
        provider.scheduleRefresh(); });
    ctx.subscriptions.push(w);
    provider.updateRevContext(vscode.window.activeTextEditor);
}
// The SCM title supplies a SourceControl, a file action a SourceControlResourceState.
// Resolve against that repository even when the Log is displaying another root.
async function conflicts(provider, arg, showList) {
    await provider.discoverRepos();
    const resource = typeof arg === 'string' && path.isAbsolute(arg) ? vscode.Uri.file(arg)
        : arg instanceof vscode.Uri ? arg : arg?.resourceUri || arg?.sourceUri;
    const active = vscode.window.activeTextEditor?.document.uri;
    const file = resource || (!arg && active?.scheme === 'file' ? active : undefined);
    const dir = arg?.rootUri?.fsPath || (file && path.dirname(file.fsPath));
    let root = dir && await git_1.Git.findRoot(dir);
    if (!arg && !provider.roots.includes(root)) root = undefined;
    if ((resource || arg?.rootUri) && !root)
        return vscode.window.showWarningMessage('JetVCS could not identify the Git repository for this item.');
    const git = root ? new git_1.Git(root) : provider.git;
    if (!git) return vscode.window.showWarningMessage('No Git repository found.');
    const entries = await git.conflicts();
    if (!entries.length) return vscode.window.showInformationMessage('No unresolved conflicts in ' + path.basename(git.root) + '.');
    if (showList && provider.roots.includes(git.root))
        return provider.showConflicts(git.root);
    let name = typeof arg === 'string' ? arg : '';
    if (!showList && root && file) {
        const parent = await fs.realpath(path.dirname(file.fsPath));
        name = path.relative(root, path.join(parent, path.basename(file.fsPath))).split(path.sep).join('/');
    }
    let choice = entries.find(e => e.path === name);
    if (!showList && !choice && (resource || typeof arg === 'string'))
        return vscode.window.showWarningMessage('This file no longer has a merge conflict.');
    if (!choice) choice = entries.length === 1 ? entries[0] :
        await vscode.window.showQuickPick(entries.map(e => ({ label: e.path, path: e.path })),
            { title: 'JetVCS · Resolve Conflicts', placeHolder: 'Choose a file to merge' });
    if (choice) return provider.resolve(git, 'merge', [choice.path]);
}

// For commands and other extensions that already have a revision and repository-relative path.
async function openDiffEditor(provider, commit, file) {
    if (typeof commit !== 'string' || !/^[0-9a-f]{4,64}$/i.test(commit) || typeof file !== 'string')
        throw new Error('Provide a commit hash and repository-relative file path.');
    await provider.discoverRepos();
    const git = provider.git;
    if (!git) throw new Error('No Git repository found.');
    const hash = (await git.run(['rev-parse', '--verify', '--end-of-options', commit + '^{commit}'])).trim();
    const entry = (await git.changedFiles(hash)).find(f => f.path === file || f.oldPath === file);
    if (!entry) throw new Error('This file did not change in the specified commit.');
    return provider.openCommitFile(git, hash, entry);
}

async function run(provider, fn) {
    const f = vscode.workspace.workspaceFolders?.[0];
    const root = f && await git_1.Git.findRoot(f.uri.fsPath);
    if (!root)
        return vscode.window.showErrorMessage('No git repository found.');
    const git = new git_1.Git(root);
    try {
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'JetVCS' }, () => fn(git));
    }
    catch (e) {
        await provider.reportError(git, e);
    }
    provider.refresh();
}
function deactivate() { }
