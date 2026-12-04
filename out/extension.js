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
const provider_1 = require("./provider");
const git_1 = require("./git");
function activate(ctx) {
    const provider = new provider_1.JetGitProvider(ctx);
    ctx.subscriptions.push(vscode.window.registerWebviewViewProvider(provider_1.JetGitProvider.viewType, provider, { webviewOptions: { retainContextWhenHidden: true } }), vscode.window.registerWebviewViewProvider('jetGit.side', provider, { webviewOptions: { retainContextWhenHidden: true } }), vscode.workspace.registerFileSystemProvider('jetgit', new provider_1.RevFileSystem(), { isReadonly: true, isCaseSensitive: true }), vscode.commands.registerCommand('jetGit.focus', () => vscode.commands.executeCommand('jetGit.log.focus')), vscode.commands.registerCommand('jetGit.refresh', () => provider.refresh()), vscode.commands.registerCommand('jetGit.fetch', () => run(provider, g => provider.toolbar(g, 'fetch'))), vscode.commands.registerCommand('jetGit.pull', () => run(provider, g => provider.pull(g))), vscode.commands.registerCommand('jetGit.push', () => run(provider, g => provider.push(g, false))), vscode.commands.registerCommand('jetGit.share', async () => { await vscode.commands.executeCommand('jetGit.log.focus'); return provider.share(); }), vscode.commands.registerCommand('jetGit.merge', async () => { await vscode.commands.executeCommand('jetGit.log.focus'); run(provider, g => provider.toolbar(g, 'merge')); }), vscode.commands.registerCommand('jetGit.resolveConflicts', async () => { await vscode.commands.executeCommand('jetGit.log.focus'); run(provider, g => provider.toolbar(g, 'conflicts')); }), vscode.commands.registerCommand('jetGit.openRevFile', (u) => provider.openRevFile(u)), vscode.window.onDidChangeActiveTextEditor(ed => provider.updateRevContext(ed)), vscode.commands.registerCommand('jetGit.historyForSelection', () => provider.historyForEditor('selection')), vscode.commands.registerCommand('jetGit.historyForFile', () => provider.historyForEditor('file')), vscode.commands.registerCommand('jetGit.revealInFinder', (u) => {
        const uri = u instanceof vscode.Uri ? u : vscode.window.activeTextEditor?.document.uri;
        if (uri)
            vscode.commands.executeCommand('revealFileInOS', uri);
    }), vscode.commands.registerCommand('jetGit.localHistoryForSelection', () => provider.localHistoryForSelection()), vscode.commands.registerCommand('jetGit.generateCommitMessage', async () => {
        await vscode.commands.executeCommand('jetGit.log.focus');
        provider.post({ type: 'showCommitTab' });
        provider.generate();
    }), vscode.workspace.onDidChangeWorkspaceFolders(() => provider.refresh()), vscode.window.onDidChangeWindowState(s => { if (s.focused)
        provider.scheduleRefresh(); }), vscode.workspace.onDidSaveTextDocument(() => provider.scheduleRefresh()));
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
async function run(provider, fn) {
    const f = vscode.workspace.workspaceFolders?.[0];
    const root = f && await git_1.Git.findRoot(f.uri.fsPath);
    if (!root)
        return vscode.window.showErrorMessage('No git repository found.');
    const git = new git_1.Git(root);
    try {
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Git' }, () => fn(git));
    }
    catch (e) {
        await provider.reportError(git, e);
    }
    provider.refresh();
}
function deactivate() { }
//# sourceMappingURL=extension.js.map