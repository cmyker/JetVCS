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
class MergeTool {
    git;
    file;
    onDone;
    key;
    static open = new Map();
    /** Opens the merge window for one conflicted file. Resolves when the file is resolved or the window closes. */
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
        const [base, ours, theirs, labels] = await Promise.all([git.stage(file.path, 1), git.stage(file.path, 2), git.stage(file.path, 3), git.conflictLabels()]);
        if ([base, ours, theirs].some(t => t !== undefined && t.slice(0, 8000).includes('\0'))) {
            const pick = await vscode.window.showWarningMessage(`${file.path} is a binary file and can't be merged line by line.`, { modal: true }, 'Accept Yours', 'Accept Theirs');
            if (!pick)
                return;
            await git.acceptSide([file], pick === 'Accept Yours' ? 'ours' : 'theirs');
            onDone();
            return;
        }
        new MergeTool(ctx, git, file, base || '', ours || '', theirs || '', labels, onDone, key);
    }
    panel;
    constructor(ctx, git, file, base, ours, theirs, labels, onDone, key) {
        this.git = git;
        this.file = file;
        this.onDone = onDone;
        this.key = key;
        MergeTool.open.set(key, this);
        const o = (0, diff3_1.splitText)(ours), t = (0, diff3_1.splitText)(theirs), b = (0, diff3_1.splitText)(base);
        const chunks = (0, diff3_1.merge3)(b.lines, o.lines, t.lines);
        this.eol = o.lines.length ? o.eol : t.eol;
        this.finalNewline = o.lines.length ? o.finalNewline : t.finalNewline;
        this.panel = vscode.window.createWebviewPanel('jetGit.merge', `Merge: ${path.basename(file.path)}`, vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')] });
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
            case 'cancel': return this.panel.dispose();
            case 'accept': {
                await this.git.acceptSide([this.file], m.side);
                return this.finish();
            }
            case 'apply': {
                if (m.unresolved > 0) {
                    const ok = await vscode.window.showWarningMessage(`${m.unresolved} change(s) are not resolved yet. Save the result and mark ${path.basename(this.file.path)} as resolved?`, { modal: true }, 'Apply');
                    if (ok !== 'Apply')
                        return;
                }
                const lines = m.lines;
                const text = lines.join(this.eol) + (lines.length && this.finalNewline ? this.eol : '');
                fs.writeFileSync(path.join(this.git.root, this.file.path), text);
                await this.git.run(['add', '--', this.file.path]);
                return this.finish();
            }
        }
    }
    finish() { this.panel.dispose(); this.onDone(); }
}
exports.MergeTool = MergeTool;
//# sourceMappingURL=mergetool.js.map