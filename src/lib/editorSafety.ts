import * as fs from 'node:fs';
import * as path from 'node:path';

// A workspace may use a symlink to the repository. Compare dirty editor paths
// against the canonical root as well as the literal path, including deleted files.
export function assertSaved(vscode: typeof import('vscode'), git: { root: string }, names: readonly string[]) {
    const dirty = vscode.workspace.textDocuments.filter(doc => doc.isDirty && doc.uri.scheme === 'file');
    if (!dirty.length) return;
    const canonical = (file: string) => {
        try { return fs.realpathSync.native(file); }
        catch { return path.resolve(file); }
    };
    const root = canonical(git.root);
    const selected = new Set(names.map(name => path.join(root, name)));
    for (const doc of dirty) {
        const file = doc.uri.fsPath;
        const normalized = path.join(canonical(path.dirname(file)), path.basename(file));
        if (selected.has(file) || selected.has(normalized) || selected.has(canonical(file)))
            throw Object.assign(new Error('Save or revert unsaved editor changes in ' + path.basename(file) + ' and retry.'), { code: 'DIRTY_EDITOR' });
    }
}
