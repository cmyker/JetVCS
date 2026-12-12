import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { ExtensionContext, WebviewPanel } from 'vscode';
import type { Conflict, ConflictSide, Git } from './git';
import { splitText, merge3, type MergeChunk } from './diff3';
import { workingSnapshot } from './commitReview';
import { assertSaved } from './editorSafety';

type VSCode = typeof import('vscode');
type ConflictLabels = Awaited<ReturnType<Git['conflictLabels']>>;
type Side = ReturnType<typeof splitText> & { text: string };
type Snapshot = { key: string; stages: string; original: Buffer | null };
type ApplyRequest = { type: 'apply'; unresolved: number; lines: unknown };
type MergeRequest = ApplyRequest | { type: 'ready' | 'replaceEdit' } | { type: 'cancel'; dirty: boolean };

interface MergeOptions {
    ctx: ExtensionContext;
    git: Git;
    file: Conflict;
    base?: string;
    ours: string;
    theirs: string;
    labels: ConflictLabels;
    onDone: () => unknown;
    snapshot: Snapshot & { original: Buffer };
    vscode: VSCode;
}

const conflictStages = (git: Git, file: string) => git.run(['--literal-pathspecs', 'ls-files', '-u', '-z', '--', file]);

async function workingCopy(git: Git, name: string) {
    // Check every component after the asynchronous index read, including
    // when an unsuccessful git add requires restoring the original bytes.
    await workingSnapshot(git, name);
    const file = path.join(git.root, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile() || stat.nlink !== 1)
        throw new Error('Merge only supports regular files without symbolic or hard links.');
    return fs.readFileSync(file);
}

// Every resolution path, including a binary or delete/modify prompt, can
// stay open while the index, working copy or an unsaved editor changes.
async function assertCurrent(git: Git, file: string, snapshot: Snapshot, vscode: VSCode) {
    const stages = await conflictStages(git, file);
    const current = await workingCopy(git, file);
    if (stages !== snapshot.stages || (current ? !snapshot.original?.equals(current) : snapshot.original))
        throw new Error('The conflict or working file changed. Review it again before applying.');
    assertSaved(vscode, git, [file]);
}

export class MergeTool {
    private readonly git: Git;
    private readonly file: Conflict;
    private readonly onDone: () => unknown;
    private readonly key: string;
    private readonly vscode: VSCode;
    private readonly snapshot: MergeOptions['snapshot'];
    private readonly sides: Side[];
    private readonly init: { type: 'init'; file: string; labels: ConflictLabels; chunks: MergeChunk[] };
    private readonly panel: WebviewPanel;
    private static readonly open = new Map<string, MergeTool>();
    /** Opens the merge window for one conflicted file, reusing any in-progress resolution. */
    static async show(ctx: ExtensionContext, git: Git, file: Conflict, onDone: () => unknown, vscode: VSCode) {
        const key = path.join(git.root, file.path);
        const existing = MergeTool.open.get(key);
        if (existing) {
            existing.panel.reveal();
            return;
        }
        const stages = await conflictStages(git, file.path);
        if (!stages) throw new Error('This file no longer has a conflict.');
        const snapshot = { key, stages, original: await workingCopy(git, file.path) };
        const accept = async (side: ConflictSide) => {
            await assertCurrent(git, file.path, snapshot, vscode);
            await git.acceptSide([file], side);
            return onDone();
        };
        if (file.ours === 'Deleted' || file.theirs === 'Deleted') {
            const who = file.ours === 'Deleted' ? 'You deleted' : 'They deleted';
            const keepSide = file.ours === 'Deleted' ? 'theirs' : 'ours';
            const pick = await vscode.window.showWarningMessage(`${file.path}\n\n${who} this file, the other side modified it.`, { modal: true }, 'Keep Modified File', 'Delete File');
            if (!pick)
                return;
            return accept(pick === 'Delete File' ? (keepSide === 'ours' ? 'theirs' : 'ours') : keepSide);
        }
        const [base, ours, theirs, labels] = await Promise.all([git.stage(file.path, 1), git.stage(file.path, 2), git.stage(file.path, 3), git.conflictLabels()]);
        if (ours === undefined || theirs === undefined || (base === undefined && file.ours !== 'Added'))
            throw new Error('Could not read the conflict versions. Refresh the list and try again.');
        const binary = [base, ours, theirs].some(t => t !== undefined && /[\0\uFFFD]/.test(t));
        const normalized = (text: string) => text.replace(/\r\n/g, '\n').replace(/\n$/, '');
        if (binary || (ours !== theirs && normalized(ours) === normalized(theirs))) {
            const endings = (text: string) => {
                const style = /\r\n/.test(text) ? (/(?<!\r)\n/.test(text) ? 'mixed' : 'CRLF') : 'LF';
                return style + (text.endsWith('\n') ? ', final newline' : ', no final newline');
            };
            const message = binary ? file.path + ' is a binary file and cannot be merged line by line.'
                : file.path + ' differs only in line endings.\nYours (' + endings(ours) + ')\nTheirs (' + endings(theirs) + ')';
            const pick = await vscode.window.showWarningMessage(message, { modal: true }, 'Accept Yours', 'Accept Theirs');
            if (!pick)
                return;
            return accept(pick === 'Accept Yours' ? 'ours' : 'theirs');
        }
        if (!snapshot.original) throw new Error('The working file is missing. Refresh the conflict list.');
        const pending = MergeTool.open.get(key);
        if (pending) return pending.panel.reveal();
        new MergeTool({ ctx, git, file, base, ours, theirs, labels, onDone, snapshot: { ...snapshot, original: snapshot.original }, vscode });
    }
    private constructor({ ctx, git, file, base = '', ours, theirs, labels, onDone, snapshot, vscode }: MergeOptions) {
        this.vscode = vscode;
        this.git = git;
        this.file = file;
        this.onDone = onDone;
        this.snapshot = snapshot;
        this.key = snapshot.key;
        const o = splitText(ours), t = splitText(theirs), b = splitText(base);
        const chunks = merge3(b.lines, o.lines, t.lines);
        this.sides = [{ ...o, text: ours }, { ...t, text: theirs }];
        this.panel = vscode.window.createWebviewPanel('cmykerJetVCS.merge', `JetVCS Merge: ${path.basename(file.path)}`, vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media'), vscode.Uri.joinPath(ctx.extensionUri, 'dist', 'media')] });
        this.panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, 'media', 'jetvcs.png');
        MergeTool.open.set(this.key, this);
        const w = this.panel.webview;
        const nonce = randomBytes(18).toString('base64');
        const u = (file: string) => w.asWebviewUri(vscode.Uri.joinPath(ctx.extensionUri, 'media', file));
        const script = w.asWebviewUri(vscode.Uri.joinPath(ctx.extensionUri, 'dist', 'media', 'merge.js'));
        w.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${u('main.css')}"><link rel="stylesheet" href="${u('merge.css')}"></head><body><div id="merge"></div>
<script nonce="${nonce}" src="${script}"></script></body></html>`;
        w.onDidReceiveMessage(m => this.onMessage(m).catch(e => vscode.window.showErrorMessage(String(e?.message || e))));
        this.panel.onDidDispose(() => MergeTool.open.delete(this.key));
        this.init = { type: 'init', file: file.path, labels, chunks };
    }
    private applying = false;
    private mergedText(lines: unknown) {
        if (!Array.isArray(lines) || lines.some(line => typeof line !== 'string' || line.includes('\n') || line.includes('\0')))
            throw new Error('Invalid merge result.');
        // Whole-side resolutions must preserve the selected bytes, even if
        // the other version has a different or missing final newline.
        const match = this.sides.find(side => side.lines.length === lines.length &&
            side.lines.every((line, i) => line === lines[i]));
        if (match) return match.text;
        const format = this.sides.find(side => side.lines.length) || this.sides[0];
        return lines.join(format.eol) + (lines.length && format.finalNewline ? format.eol : '');
    }
    private async apply(m: ApplyRequest) {
        if (m.unresolved !== 0) throw new Error('Resolve every change before applying.');
        const merged = Buffer.from(this.mergedText(m.lines));
        await assertCurrent(this.git, this.file.path, this.snapshot, this.vscode);
        if (MergeTool.open.get(this.key) !== this) return;
        fs.writeFileSync(this.key, merged);
        try {
            await this.git.run(['--literal-pathspecs', 'add', '--', this.file.path]);
        } catch (error) {
            // If staging failed, only reverse our own write. Never replace
            // another process's intervening edit with the old conflict.
            if ((await workingCopy(this.git, this.file.path))?.equals(merged)) fs.writeFileSync(this.key, this.snapshot.original);
            throw error;
        }
        this.panel.dispose();
        await this.onDone();
        return this.vscode.window.showTextDocument(this.vscode.Uri.file(this.key));
    }
    private async onMessage(m: MergeRequest) {
        const vscode = this.vscode;
        if (this.applying) return;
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
                this.applying = true;
                try {
                    return await this.apply(m);
                } catch (error) {
                    if (MergeTool.open.get(this.key) === this)
                        this.panel.webview.postMessage({ type: 'resume' });
                    throw error;
                } finally {
                    this.applying = false;
                }
            }
        }
    }
}
