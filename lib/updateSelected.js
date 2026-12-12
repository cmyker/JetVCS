'use strict';

const { readTarget, updateBranch } = require('./updateBranch');

/** Update local branches in selection order, reporting a result even for skipped targets. */
async function updateSelected(git, refs, progress) {
    if (!Array.isArray(refs) || !refs.length || refs.some(ref => typeof ref !== 'string'))
        throw new Error('Select local branches to update.');

    // Pin each target and its upstream before starting any network operation.
    // A branch checked out or missing at selection time must stay out of the batch.
    const queue = [];
    for (const ref of new Set(refs)) {
        const name = ref.replace(/^refs\/heads\//, '');
        try {
            queue.push({ ref, name, target: await readTarget(git, ref) });
        } catch (error) {
            queue.push({ ref, name, error });
        }
    }

    // One fetch per branch keeps independent failures isolated, even on the same
    // remote. Run them serially so two updates never compete for the same ref.
    const results = [];
    for (const { ref, name, target, error } of queue) {
        await progress?.({ name, index: results.length + 1, total: queue.length });
        try {
            if (error) throw error;
            const message = await updateBranch(git, ref, target);
            results.push({ ref, name, ok: true, message });
        } catch (failure) {
            results.push({ ref, name, ok: false, message: failure.message || String(failure) });
        }
    }
    return results;
}

module.exports = { updateSelected };
