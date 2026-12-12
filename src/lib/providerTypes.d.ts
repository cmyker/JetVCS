import type { Branch, BranchComparison, CurrentBranch, FileChange, LogFilters, MergeOptions, RebaseEntry, Status } from './git';
import type { ReviewRequest } from './commitReview';
import type { ShareOptions } from './github';

export interface LogFilter extends LogFilters {
    branch: string | null;
    search: string;
    author: string;
    hashes?: string[] | null;
    label?: string;
    comparison?: BranchComparison;
}

export type BranchTarget = Pick<Branch, 'name' | 'remote' | 'current' | 'hash'>;
export type Resolution = 'merge' | 'ours' | 'theirs' | 'markResolved';
export interface DraftTarget { head: CurrentBranch; revision: number }

export interface ModalResults {
    share: ShareOptions;
    merge: MergeOptions & { branch: string };
    text: { message: string };
    rebase: { entries: RebaseEntry[] };
}

// The view adds the current root at send time. Startup and no-repository
// actions may omit it. Repository actions still verify it in the handler.
export type WebviewMessage = { root?: string } & (
    | { type: 'ready' | 'refresh' | 'loadMore' | 'clearHistory' | 'share' | 'revealActiveFile' | 'messageHistory' | 'amendMessage' }
    | ({ type: 'generate' } & DraftTarget)
    | { type: 'setFilter'; filter: Partial<LogFilter> }
    | { type: 'selectRepo'; targetRoot?: string; index?: number }
    | { type: 'modalResult'; id: number; value: ModalResults[keyof ModalResults] | null }
    | { type: 'favorite'; ref: string; add: boolean }
    | { type: 'stash' | 'toolbar' | 'op'; action: string }
    | { type: 'reviewPreview'; id: number; file: string; staged: boolean }
    | ({ type: 'reviewAction' } & (ReviewRequest | { action: 'inclusion'; index?: never; entries: Status[]; include: boolean }))
    | { type: 'select'; id: number; hashes: string[] }
    | { type: 'openCommitFile' | 'openSource'; hash: string; file: FileChange; parent?: string }
    | { type: 'commitAction'; action: string; hashes: string[] }
    | { type: 'compareBranches'; refs: string[]; keepDirection?: boolean }
    | { type: 'branchFilesDiff'; id: string; refs: string[]; mode: 'changes' | 'tips' }
    | { type: 'openBranchDiffFile'; id: string; index: number }
    | { type: 'closeBranchFiles'; id: string }
    | { type: 'updateSelected'; refs: string[] }
    | { type: 'branchAction'; action: string; branch: BranchTarget; full?: string }
    | { type: 'tagAction'; action: string; name: string }
    | { type: 'openConflict'; path: string }
    | { type: 'resolve'; action: Resolution; paths: string[] }
    | { type: 'mergeDialog'; branch?: string }
    | { type: 'stage' | 'unstage' | 'discard'; entries: Status[] }
    | { type: 'markResolved'; entry: Status }
    | { type: 'openChange'; entry: Status; staged: boolean }
    | ({ type: 'commit'; message: string; amend: boolean; push: boolean } & DraftTarget)
);
