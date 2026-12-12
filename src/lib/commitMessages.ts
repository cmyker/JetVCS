import type { Git } from './git';

const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export async function commitMessages(git: Pick<Git, 'run'>, hashes: string[]) {
    if (!Array.isArray(hashes) || hashes.some(h => typeof h !== 'string' || !objectId.test(h)))
        throw new Error('Expected full commit IDs.');
    if (!hashes.length) return [];

    // Preserve the Log's order and avoid the command-line length limit on large selections.
    const selected = [...new Set(hashes)];
    const output = await git.run(['log', '--no-walk=unsorted', '--no-show-signature', '--no-notes',
        '-z', '--format=%H%x00%B', '--stdin'], { input: selected.join('\n') + '\n' });
    const fields = output.split('\0');
    return selected.map((hash, i) => {
        if (fields[2 * i] !== hash || fields.length !== 2 * selected.length + 1)
            throw new Error('A selected commit is unavailable.');
        return { hash, body: fields[2 * i + 1].replace(/\r?\n$/, '') };
    });
}
