// Classic webview scripts share these types, without loading host modules in the browser.
type WebviewRequest = import('../lib/providerTypes').WebviewMessage;
type ViewFilter = import('../lib/providerTypes').LogFilter;
type ViewBranch = import('../lib/git').Branch;
type ViewFile = import('../lib/git').FileChange;
type ViewEntry = import('../lib/git').Status & { staged: boolean; changed: boolean };
type ViewCommit = import('../lib/git').Commit & {
  graph: import('../lib/graph').GraphRow;
  inHead: boolean;
  pushed: boolean;
};

interface CommitState {
  noRepo?: false;
  repo: number;
  repos: { root: string; name: string }[];
  current: import('../lib/git').CurrentBranch;
  status: ViewEntry[];
  op: import('../lib/git').Operation | null | undefined;
  labels: { ours: string; theirs: string } | null;
  conflicts: import('../lib/git').Conflict[];
}

interface LogState extends CommitState {
  branches: ViewBranch[];
  commits: ViewCommit[];
  tags: string[];
  favorites: string[];
  authors: string[];
  remotes: string[];
  upstream?: string | null;
  sync: { ahead: number; behind: number; hasUpstream: boolean; canPush: boolean; canShare: boolean };
  filter: ViewFilter;
  filterError?: string;
  focus: string;
  filtered: boolean;
  hasMore: boolean;
  missingBranch: boolean;
}

interface ViewMessage { hash: string; body: string; committer?: string }
type DetailFile = ViewFile & { hash?: string; parent?: string; exists?: boolean };
type CommitDetails =
  | (ViewMessage & { files: DetailFile[]; messages?: never })
  | { files: DetailFile[]; messages: ViewMessage[]; hash?: never };

type HostDialog = { type: 'modal'; id: number } & (
  | { kind: 'merge'; data: { current: string; branch?: string; names: string[] } }
  | { kind: 'share'; data: { name: string; owners: string[]; remote: string; remotes: string[] } }
  | { kind: 'text'; data: { title: string; ok: string; value: string; hint?: string } }
  | { kind: 'rebase'; data: { entries: (import('../lib/git').RebaseEntry & { subject: string; body?: string })[] } }
);
interface SyncProgress { button: 'pull' | 'push'; label: string }
interface PreviewMessage { type: 'reviewPreview'; id: number; preview: import('../lib/commitReview').ReviewPatch }
type HostMessage =
  | { type: 'state'; state: { noRepo: true } | CommitState | LogState }
  | { type: 'revealFile'; root: string; file: string }
  | PreviewMessage
  | { type: 'reviewDone' | 'showLogTab' }
  | { type: 'branchFiles'; id: string; files?: ViewFile[]; error?: string }
  | { type: 'details'; id: number; root: string; details: CommitDetails | { error: string } }
  | { type: 'requestGeneration'; root: string }
  | ({ type: 'setMessage'; message: string; amend?: boolean; force?: boolean } &
      ({ root?: string; revision?: never; head?: never } | ({ root: string } & import('../lib/providerTypes').DraftTarget)))
  | { type: 'syncing'; progress: SyncProgress | null }
  | { type: 'generating'; on: boolean }
  | { type: 'modal'; id: number; kind: 'conflicts'; data: object }
  | HostDialog
  | { type: 'error'; message: string };

type PanelTab = 'log' | 'commit';
type TreeLayout = 'list' | 'tree';
type Toggles = Record<string, boolean>;
interface PanelPreferences {
  tab: PanelTab;
  message: string;
  wBranches: number;
  wDetails: number;
  hideBranches: boolean;
  dRatio: number;
  collapsed: Toggles;
  fileView: TreeLayout;
  chgView: TreeLayout;
  reviewView: TreeLayout;
  reviewRatio: number;
  compareView: TreeLayout;
}
interface PanelUI extends PanelPreferences {
  amend: boolean;
  bodyOpen: boolean;
  showBranches: boolean;
  branchFilter: string;
  treeClosed: Toggles;
  showAll: Toggles;
}
declare function acquireVsCodeApi<Message = WebviewRequest>(): {
  getState(): Partial<PanelPreferences> | undefined;
  setState(state: PanelPreferences): void;
  postMessage(message: Message): void;
};

type ViewChild = Node | string | number | false | undefined | null;
type ViewChildren = (ViewChild | ViewChild[])[];
type ViewEvent<E extends Event, T extends HTMLElement> = E & { currentTarget: T; target: T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement ? T : HTMLElement };
type ViewAttrs<T extends HTMLElement> = {
  [K in keyof HTMLElementEventMap as `on${K}`]?: (event: ViewEvent<HTMLElementEventMap[K], T>) => void;
} & {
  [key: string]: unknown;
};
type CreateElement = <K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs?: ViewAttrs<HTMLElementTagNameMap[K]> | null, ...kids: ViewChildren
) => HTMLElementTagNameMap[K];

interface MenuPosition { clientX: number; clientY: number; currentTarget?: EventTarget | null }
type MenuItem = '-' | { label: string; k?: string; icon?: string; off?: boolean; title?: string; run: () => void };
type Menu = (event: MenuPosition, items: MenuItem[], above?: boolean) => void;

interface FileTreeNode<F> { dirs: Map<string, FileTreeNode<F>>; files: F[] }
interface FileTreeOptions<F> {
  row: (file: F, depth: number) => HTMLElement;
  rerender: (key: string) => void;
  dirActs?: (files: F[]) => HTMLElement[];
  ns?: string;
  indent?: number;
  folderButtons?: boolean;
  closedDirs?: Toggles;
}
interface ViewHelpers {
  h: CreateElement;
  post: (message: WebviewRequest) => void;
}
