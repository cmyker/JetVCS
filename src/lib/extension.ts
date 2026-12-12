import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { JetVCSProvider, RevFileSystem } from './provider';
import { Git } from './git';

type Resource = string | vscode.Uri | { resourceUri?: vscode.Uri; sourceUri?: vscode.Uri; rootUri?: vscode.Uri };
type Action = 'fetch' | 'pull' | 'push' | 'merge' | 'share';

export function activate(ctx: vscode.ExtensionContext) {
    const provider = new JetVCSProvider(ctx);
    const views = { webviewOptions: { retainContextWhenHidden: true } };
    const revisions = new RevFileSystem();
    const readonly = { isReadonly: true, isCaseSensitive: true };
    const command = <Args extends unknown[]>(name: string, handler: (...args: Args) => unknown) => vscode.commands.registerCommand('cmykerJetVCS.' + name, handler);
    const focus = () => vscode.commands.executeCommand('cmykerJetVCS.log.focus');
    ctx.subscriptions.push(
        vscode.window.registerWebviewViewProvider('cmykerJetVCS.commit', provider, views),
        vscode.window.registerWebviewViewProvider(JetVCSProvider.viewType, provider, views),
        vscode.window.registerWebviewViewProvider('cmykerJetVCS.side', provider, views),
        vscode.workspace.registerFileSystemProvider('cmyker-jetvcs', revisions, readonly),
        command('openCommit', () => vscode.commands.executeCommand('cmykerJetVCS.commit.focus')),
        command('focus', focus),
        command('refresh', () => provider.refresh()),
        ...(['fetch', 'pull', 'push', 'merge', 'share'] as const).map(action => command(action, () => run(provider, action, focus))),
        command('resolveConflicts', (arg?: Resource) => conflicts(provider, arg, true)),
        command('openMergeEditor', (arg?: Resource) => conflicts(provider, arg, false)),
        command('openDiffEditor', (commit, file) => openDiffEditor(provider, commit, file)),
        command('openRevFile', (u?: vscode.Uri) => provider.openRevFile(u)),
        command('historyForSelection', () => provider.historyForEditor('selection')),
        command('historyForFile', () => provider.historyForEditor('file')),
        command('revealInFinder', u => {
            const uri = u instanceof vscode.Uri ? u : vscode.window.activeTextEditor?.document.uri;
            if (uri) return vscode.commands.executeCommand('revealFileInOS', uri);
        }),
        command('localHistoryForSelection', () => provider.localHistoryForSelection()),
        command('generateCommitMessage', async () => {
            await vscode.commands.executeCommand('cmykerJetVCS.openCommit');
            await provider.discoverRepos();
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
    const ignore = (u: vscode.Uri) => /[\\/](node_modules|\.git[\\/](objects|logs))[\\/]/.test(u.fsPath);
    const refresh = (uri: vscode.Uri) => {
        if (!ignore(uri)) provider.scheduleRefresh();
    };
    w.onDidChange(refresh);
    w.onDidCreate(refresh);
    w.onDidDelete(refresh);
    ctx.subscriptions.push(w);
    provider.updateRevContext(vscode.window.activeTextEditor);
}
// The SCM title supplies a SourceControl, a file action a SourceControlResourceState.
// Resolve against that repository even when the Log is displaying another root.
async function conflicts(provider: JetVCSProvider, arg: Resource | undefined, showList: boolean) {
    await provider.discoverRepos();
    const scm = arg && typeof arg !== 'string' && !(arg instanceof vscode.Uri) ? arg : undefined;
    const resource = typeof arg === 'string' && path.isAbsolute(arg) ? vscode.Uri.file(arg)
        : arg instanceof vscode.Uri ? arg : scm?.resourceUri || scm?.sourceUri;
    const active = vscode.window.activeTextEditor?.document.uri;
    const file = resource || (!arg && active?.scheme === 'file' ? active : undefined);
    const dir = scm?.rootUri?.fsPath || (file && path.dirname(file.fsPath));
    let root = dir && await Git.findRoot(dir);
    if (!arg && root && !provider.roots.includes(root)) root = undefined;
    if ((resource || scm?.rootUri) && !root)
        return vscode.window.showWarningMessage('JetVCS could not identify the Git repository for this item.');
    const git = root ? new Git(root) : provider.git;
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
    let choice: { path: string } | undefined = entries.find(e => e.path === name);
    if (!showList && !choice && (resource || typeof arg === 'string'))
        return vscode.window.showWarningMessage('This file no longer has a merge conflict.');
    if (!choice) choice = entries.length === 1 ? entries[0] :
        await vscode.window.showQuickPick(entries.map(e => ({ label: e.path, path: e.path })),
            { title: 'JetVCS · Resolve Conflicts', placeHolder: 'Choose a file to merge' });
    if (choice) return provider.resolve(git, 'merge', [choice.path]);
}

// For commands and other extensions that already have a revision and repository-relative path.
async function openDiffEditor(provider: JetVCSProvider, commit: unknown, file: unknown) {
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

// Palette commands can run before a view opens. Discover the workspace, but
// never silently switch a selected operation to another root during discovery.
async function run(provider: JetVCSProvider, action: Action, focus: () => Thenable<unknown>) {
    const selected = provider.git?.root;
    if (action === 'merge' || action === 'share') await focus();
    await provider.discoverRepos();
    const git = provider.git;
    if (selected && git?.root !== selected)
        return vscode.window.showWarningMessage('The selected repository changed. Check the selection in JetVCS and try again.');
    // Share handles its own guard and offers to initialize a new project.
    if (action === 'share') return provider.share(git);
    if (!git) return vscode.window.showErrorMessage('No Git repository found.');
    return provider.guard(git, 'JetVCS: ' + action, () => provider.toolbar(git, action));
}

export function deactivate() { /* VS Code disposes registered subscriptions. */ }
