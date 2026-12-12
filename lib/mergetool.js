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
exports.MergeTool = void 0;
// JetBrains-style three-pane merge window: Yours | Result | Theirs.
const vscode = __importStar(require("vscode"));
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const diff3_1 = require("./diff3");
const conflictStages = (git, file) => git.run(['--literal-pathspecs', 'ls-files', '-u', '-z', '--', file]);
function workingCopy(file) {
    if (!fs.lstatSync(file).isFile())
        throw new Error('Merge only supports regular text files.');
    return fs.readFileSync(file);
}
class MergeTool {
    git;
    file;
    onDone;
    key;
    static open = new Map();
    /** Opens the merge window for one conflicted file, reusing any in-progress resolution. */
    static async show(ctx, git, file, onDone) {
        const key = path.join(git.root, file.path);
        const existing = MergeTool.open.get(key);
        if (existing) {
            existing.panel.reveal();
            return;
        }
        if (file.ours === 'Deleted' || file.theirs === 'Deleted') {
            const who = file.ours === 'Deleted' ? 'You deleted' : 'They deleted';
            const keepSide = file.ours === 'Deleted' ? 'theirs' : 'ours';
            const pick = await vscode.window.showWarningMessage(`${file.path}\n\n${who} this file, the other side modified it.`, { modal: true }, 'Keep Modified File', 'Delete File');
            if (!pick)
                return;
            await git.acceptSide([file], pick === 'Delete File' ? (keepSide === 'ours' ? 'theirs' : 'ours') : keepSide);
            onDone();
            return;
        }
        const stages = await conflictStages(git, file.path);
        const [base, ours, theirs, labels] = await Promise.all([git.stage(file.path, 1), git.stage(file.path, 2), git.stage(file.path, 3), git.conflictLabels()]);
        if (!stages || ours === undefined || theirs === undefined || (base === undefined && file.ours !== 'Added'))
            throw new Error('Could not read the conflict versions. Refresh the list and try again.');
        if ([base, ours, theirs].some(t => t !== undefined && /[\0\uFFFD]/.test(t))) {
            const pick = await vscode.window.showWarningMessage(`${file.path} is a binary file and can't be merged line by line.`, { modal: true }, 'Accept Yours', 'Accept Theirs');
            if (!pick)
                return;
            await git.acceptSide([file], pick === 'Accept Yours' ? 'ours' : 'theirs');
            onDone();
            return;
        }
        if (MergeTool.open.has(key)) return MergeTool.open.get(key).panel.reveal();
        new MergeTool(ctx, git, file, base || '', ours, theirs, labels, onDone, key, stages);
    }
    panel;
    constructor(ctx, git, file, base, ours, theirs, labels, onDone, key, stages) {
        this.git = git;
        this.file = file;
        this.onDone = onDone;
        this.key = key;
        this.stages = stages;
        this.original = workingCopy(key);
        const o = (0, diff3_1.splitText)(ours), t = (0, diff3_1.splitText)(theirs), b = (0, diff3_1.splitText)(base);
        const chunks = (0, diff3_1.merge3)(b.lines, o.lines, t.lines);
        this.eol = o.lines.length ? o.eol : t.eol;
        this.finalNewline = o.lines.length ? o.finalNewline : t.finalNewline;
        this.panel = vscode.window.createWebviewPanel('cmykerJetVCS.merge', `JetVCS Merge: ${path.basename(file.path)}`, vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')] });
        this.panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, 'media', 'jetvcs.png');
        MergeTool.open.set(key, this);
        const w = this.panel.webview;
        const nonce = [...Array(24)].map(() => Math.random().toString(36)[2]).join('');
        const u = (f) => w.asWebviewUri(vscode.Uri.joinPath(ctx.extensionUri, 'media', f));
        w.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${u('main.css')}"><link rel="stylesheet" href="${u('merge.css')}"></head><body><div id="merge"></div>
<script nonce="${nonce}" src="${u('merge.js')}"></script></body></html>`;
        w.onDidReceiveMessage(m => this.onMessage(m).catch(e => vscode.window.showErrorMessage(String(e?.message || e))));
        this.panel.onDidDispose(() => MergeTool.open.delete(this.key));
        this.init = { type: 'init', file: file.path, labels, chunks };
    }
    eol;
    finalNewline;
    init;
    async onMessage(m) {
        switch (m.type) {
            case 'ready': return this.panel.webview.postMessage(this.init);
            case 'cancel': {
                if (m.dirty && await vscode.window.showWarningMessage('Discard your changes to the merge result for ' + this.file.path + '?',
                    { modal: true }, 'Discard') !== 'Discard')
                    return this.panel.webview.postMessage({ type: 'resume' });
                return this.panel.dispose();
            }
            case 'replaceEdit': {
                const pick = await vscode.window.showWarningMessage('Replace the manual edits in this block?',
                    { modal: true }, 'Replace');
                return this.panel.webview.postMessage({ type: 'resume', replace: pick === 'Replace' });
            }
            case 'apply': {
                try {
                    if (m.unresolved !== 0) throw new Error('Resolve every change before applying.');
                    const stages = await conflictStages(this.git, this.file.path);
                    if (MergeTool.open.get(this.key) !== this) return;
                    if (stages !== this.stages || !this.original.equals(workingCopy(this.key)))
                        throw new Error('The conflict or working file changed. Review it again before applying.');
                    if (vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.scheme === 'file' && doc.uri.fsPath === this.key))
                        throw new Error('Save or revert the unsaved editor changes before applying the merge.');
                    const text = m.lines.join(this.eol) + (m.lines.length && this.finalNewline ? this.eol : '');
                    fs.writeFileSync(this.key, text);
                    this.original = Buffer.from(text);
                    await this.git.run(['--literal-pathspecs', 'add', '--', this.file.path]);
                } catch (error) {
                    this.panel.webview.postMessage({ type: 'resume' });
                    throw error;
                }
                this.panel.dispose();
                await this.onDone();
                return vscode.window.showTextDocument(vscode.Uri.file(this.key));
            }
        }
    }
}
exports.MergeTool = MergeTool;
