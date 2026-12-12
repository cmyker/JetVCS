import type { Git } from './git';
import { readTarget, updateBranch, type UpdateTarget } from './updateBranch';

type PendingUpdate = { ref: string; name: string } & (
    { target: UpdateTarget } | { error: unknown }
);

export interface UpdateProgress {
    name: string;
    index: number;
    total: number;
}

export interface UpdateResult {
    ref: string;
    name: string;
    ok: boolean;
    message: string;
}

/** Update local branches in selection order, reporting a result even for skipped targets. */
export async function updateSelected(
    git: Git, refs: string[], progress?: (event: UpdateProgress) => void | PromiseLike<unknown>
): Promise<UpdateResult[]> {
    if (!Array.isArray(refs) || !refs.length || refs.some(ref => typeof ref !== 'string'))
        throw new Error('Select local branches to update.');

    // Pin each target and its upstream before starting any network operation.
    // A branch checked out or missing at selection time must stay out of the batch.
    const queue: PendingUpdate[] = [];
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
    for (const item of queue) {
        const { ref, name } = item;
        await progress?.({ name, index: results.length + 1, total: queue.length });
        try {
            if ('error' in item) throw item.error;
            const message = await updateBranch(git, ref, item.target);
            results.push({ ref, name, ok: true, message });
        } catch (failure) {
            const message = failure instanceof Error && failure.message ? failure.message : String(failure);
            results.push({ ref, name, ok: false, message });
        }
    }
    return results;
}
