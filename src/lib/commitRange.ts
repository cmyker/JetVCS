import type { FileChange, Git } from './git';

type Reader = Pick<Git, 'run'>;
interface CommitRange {
    hash: string;
    parent: string;
}
export interface CommitRangeFile extends CommitRange, FileChange {}

const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// Adjacent rows in a filtered log can be many commits apart. Only combine
// actual first-parent chains, stopping at forks so shared history appears once.
async function selectedRanges(git: Reader, hashes: string[]): Promise<CommitRange[]> {
    const output = await git.run(['rev-list', '--parents', '--no-walk=unsorted', '--stdin'],
        { input: hashes.join('\n') + '\n' });
    const parents = new Map<string, string | undefined>(), children = new Map<string, number>();
    for (const line of output.trim().split('\n')) {
        const [hash, parent] = line.split(' ');
        parents.set(hash, parent);
        if (parent) children.set(parent, (children.get(parent) || 0) + 1);
    }
    const ranges = [];
    for (const hash of hashes) {
        if (!parents.has(hash)) throw new Error('A selected commit is unavailable.');
        if (children.get(hash) === 1) continue;
        let parent = parents.get(hash);
        while (parent && parents.has(parent) && children.get(parent) === 1) parent = parents.get(parent);
        ranges.push({ hash, parent: parent || 'EMPTY' });
    }
    return ranges;
}

// Read all tree pairs in one diff-tree invocation, even for a sparse selection.
// Each pair starts with a newline-terminated header. Only look for it at a
// status boundary, because file names can also contain newlines and tabs.
async function diffRanges(git: Reader, ranges: CommitRange[]): Promise<CommitRangeFile[]> {
    const refs = [...new Set(ranges.flatMap(r => [r.parent, r.hash]))].filter(ref => ref !== 'EMPTY');
    const output = await git.run(['cat-file', '--batch-check=%(objectname)'],
        { input: refs.map(ref => ref + '^{tree}\n').join('') });
    const ids = output.trim().split('\n');
    if (ids.length !== refs.length || !ids.every(id => objectId.test(id)))
        throw new Error('A selected tree is unavailable.');
    const trees = new Map(refs.map((ref, i) => [ref, ids[i]]));
    if (ranges.some(r => r.parent === 'EMPTY'))
        trees.set('EMPTY', (await git.run(['hash-object', '-t', 'tree', '--stdin'], { input: '' })).trim());

    const pairs = ranges.map(r => trees.get(r.parent) + ' ' + trees.get(r.hash));
    const diff = await git.run(['diff-tree', '--stdin', '-r', '-M', '--name-status', '-z', '--no-color'],
        { input: pairs.join('\n') + '\n' });
    const fields = diff.split('\0'), files = [];
    let range = -1;
    for (let i = 0; i < fields.length; i++) {
        const lines = fields[i].split('\n');
        const status = lines.pop()?.[0];
        for (const header of lines) {
            if (header !== pairs[++range]) throw new Error('Unexpected Git tree comparison.');
        }
        if (!status) continue;
        const oldPath = status === 'R' || status === 'C' ? { oldPath: fields[++i] } : {};
        files.push({ ...ranges[range], status, ...oldPath, path: fields[++i] });
    }
    if (range !== ranges.length - 1) throw new Error('Incomplete Git tree comparison.');
    return files;
}

/** Net changes for each selected chain. Keep disconnected edits of the same
 * path distinct so opening a diff never includes an intervening commit. */
export async function commitRangeFiles(git: Reader, hashes: string[]) {
    if (!Array.isArray(hashes) || hashes.some(h => typeof h !== 'string' || !objectId.test(h)))
        throw new Error('Expected full commit IDs.');
    if (!hashes.length) return [];
    const ranges = await selectedRanges(git, [...new Set(hashes)]);
    return diffRanges(git, ranges);
}
