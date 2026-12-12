'use strict';

const { randomUUID } = require('node:crypto');

const localPrefix = 'refs/heads/';
const targetFormat = ['refname', 'objectname', 'symref', 'worktreepath', 'upstream',
    'upstream:remotename', 'upstream:remoteref'].map(field => '%(' + field + ')').join('%00');
const fetchArgs = ['fetch', '--no-tags', '--no-prune', '--no-recurse-submodules', '--no-write-fetch-head'];

async function readTarget(git, ref) {
    if (typeof ref !== 'string' || !ref.startsWith(localPrefix))
        throw new Error('Select a local branch to update.');
    await git.run(['check-ref-format', ref]);
    const row = await git.run(['for-each-ref', '--count=1', '--format=' + targetFormat, ref]);
    const [full, oid, symbolic, worktree, tracking, remote, source] = row.replace(/\n$/, '').split('\0');
    if (full !== ref || symbolic)
        throw new Error('The selected branch was removed or is a symbolic reference. Refresh the branch list.');
    if (worktree)
        throw new Error(`Open the worktree at ${worktree} to update ${ref.slice(localPrefix.length)}.`);
    if (!remote || !source || !tracking)
        throw new Error(`Configure an upstream for ${ref.slice(localPrefix.length)} before updating it.`);
    return { oid, remote, source, tracking };
}

async function isAncestor(git, older, newer) {
    try {
        await git.run(['merge-base', '--is-ancestor', older, newer]);
        return true;
    } catch (error) {
        if (error.code === 1) return false;
        throw error;
    }
}

function sameTarget(a, b) {
    return a.oid === b.oid && a.remote === b.remote && a.source === b.source && a.tracking === b.tracking;
}

async function updateBranch(git, ref, expected) {
    const original = await readTarget(git, ref);
    const name = ref.slice(localPrefix.length);
    if (expected && !sameTarget(original, expected))
        throw new Error(`${name} changed while waiting to update. Refresh and retry.`);
    const { remote, source, tracking } = original;
    const upstream = remote === '.' ? source : remote + '/' + source.replace(/^refs\/heads\//, '');
    // Pin this fetch's result independently of concurrent fetches and FETCH_HEAD.
    const snapshot = 'refs/jetvcs/fetch/' + randomUUID();
    try {
        let refmap = '';
        if (tracking.startsWith('refs/remotes/') && !(await git.tryRun(['symbolic-ref', '-q', tracking]))) {
            refmap = '+' + source + ':' + tracking;
        }
        await git.run([...fetchArgs, '--refmap=' + refmap, '--', remote, source + ':' + snapshot]);
        const tip = (await git.run(['rev-parse', '--verify', snapshot + '^{commit}'])).trim();
        const current = await readTarget(git, ref);
        if (!sameTarget(current, original))
            throw new Error(`${name} changed during fetch. Refresh and retry.`);
        if (tip === current.oid) return `${name} is up to date with ${upstream}.`;
        if (await isAncestor(git, tip, current.oid)) return `${name} is ahead of ${upstream}.`;
        if (!(await isAncestor(git, current.oid, tip)))
            throw new Error(`${name} and ${upstream} have diverged. Open ${name} to merge or rebase.`);
        // Native fetch enforces branch occupancy and fast-forward checks again at promotion.
        await git.run([...fetchArgs, '--refmap=', '--', '.', tip + ':' + ref]);
        return `Updated ${name} from ${upstream}.`;
    } finally {
        await git.run(['update-ref', '--no-deref', '-d', snapshot]);
    }
}

module.exports = { readTarget, updateBranch };
