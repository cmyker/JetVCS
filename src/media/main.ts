/* global createCommitReview, createLogFilters, matchesDraft */
(function () {
  const vscode = acquireVsCodeApi();
  const saved = vscode.getState() || {};
  const app = document.getElementById('app')!;
  const REVIEW = app.dataset.mode === 'commit';
  const SIDE = app.dataset.mode === 'side';
  const ui: PanelUI = { tab: saved.tab || (SIDE ? 'commit' : 'log'), message: saved.message || '', amend: false, wBranches: saved.wBranches || 200, wDetails: saved.wDetails || 360, hideBranches: !!saved.hideBranches, bodyOpen: false, dRatio: saved.dRatio || 0.75, showBranches: false, branchFilter: '', collapsed: saved.collapsed || {}, fileView: saved.fileView || 'list', chgView: saved.chgView || 'list', reviewView: saved.reviewView || 'tree', reviewRatio: saved.reviewRatio || 0.32, compareView: saved.compareView || 'tree', treeClosed: Object.create(null), showAll: {} };
  let lastSig = '';
  let branchPicks: string[] | null = null; // null follows the Log branch filter
  let branchRoot: string | undefined;
  type IndexedFile = ViewFile & { index: number };
  interface FileComparison {
    root: string;
    refs: string[];
    mode: 'changes' | 'tips';
    id: string;
    selected: number | null;
    files?: IndexedFile[] | null;
    error?: string | null;
    closed: Toggles;
    filteredClosed: Toggles;
  }
  let fileComparison: FileComparison | null = null;
  let active: CommitState | undefined; // common state in both panels
  let draftRevision = 0;
  let logState: LogState | undefined; // log-specific fields are only sent to the log and sidebar
  let syncProgress: SyncProgress | null = null;
  let selected: string[] = [];       // selected commit hashes (display order)
  let anchor: string | null = null;
  let details: CommitDetails | { error: string } | null = null, detailRequest = 0;
  let selFile: DetailFile | null = null;
  let selChg: string | null = null;       // selected row in the commit tab: 'merge:path' | 'staged:path' | 'changes:path'
  let lastRowsScroll = 0;
  const COLORS = ['#4e9bf5', '#e5a04b', '#b072d1', '#58b86c', '#e5646a', '#2bb5b8', '#d1c24a', '#d96fa5', '#8c8cf0', '#7cb342'];
  const LANE_W = 14, RH = 24;

  // ----- utility -----
  // ----- file type chips: short label + language color (GitHub linguist-like) -----
  const FT: Record<string, [string, string]> = {};
  const ft = (exts: string, label: string, color: string) => exts.split(' ').forEach(x => { FT[x] = [label, color]; });
  ft('ts mts cts', 'TS', '#3178c6'); ft('tsx', 'TSX', '#3178c6'); ft('d.ts', 'DTS', '#3178c6');
  ft('js mjs cjs', 'JS', '#e8d44d'); ft('jsx', 'JSX', '#61dafb');
  ft('json jsonc json5', '{}', '#cbcb41'); ft('md mdx markdown', 'MD', '#519aba'); ft('rst txt', 'TXT', '#9da5b4');
  ft('html htm', '<>', '#e34c26'); ft('css', 'CSS', '#42a5f5'); ft('scss sass', 'SCSS', '#c6538c'); ft('less', 'LESS', '#2a6db0');
  ft('vue', 'VUE', '#41b883'); ft('svelte', 'SVL', '#ff3e00'); ft('astro', 'AST', '#ff5a03');
  ft('py pyi', 'PY', '#3572a5'); ft('ipynb', 'NB', '#da5b0b'); ft('java', 'JAVA', '#b07219'); ft('kt kts', 'KT', '#a97bff');
  ft('groovy gradle', 'GRD', '#4298b8'); ft('scala', 'SC', '#c22d40'); ft('go', 'GO', '#00add8'); ft('rs', 'RS', '#dea584');
  ft('rb erb', 'RB', '#cc342d'); ft('php', 'PHP', '#777bb4'); ft('cs', 'C#', '#178600'); ft('fs', 'F#', '#b845fc');
  ft('c h', 'C', '#a8b9cc'); ft('cpp cc cxx hpp hh hxx', 'C++', '#f34b7d'); ft('m mm', 'OBJC', '#438eff');
  ft('swift', 'SWFT', '#f05138'); ft('dart', 'DART', '#00b4ab'); ft('lua', 'LUA', '#4c6ef5'); ft('r', 'R', '#198ce7');
  ft('ex exs', 'EX', '#6e4a7e'); ft('erl', 'ERL', '#b83998'); ft('hs', 'HS', '#5e5086'); ft('clj cljs', 'CLJ', '#db5855');
  ft('sh bash zsh fish', 'SH', '#89e051'); ft('ps1 psm1', 'PS', '#5391fe'); ft('bat cmd', 'BAT', '#c1f12e');
  ft('yml yaml', 'YML', '#cb171e'); ft('toml', 'TOML', '#9c4221'); ft('ini cfg conf properties', 'CFG', '#d1dbe0');
  ft('env', 'ENV', '#e5c07b'); ft('xml plist xsd', 'XML', '#e37933'); ft('svg', 'SVG', '#ffb13b');
  ft('png jpg jpeg gif webp bmp ico avif', 'IMG', '#a074c4'); ft('mp4 mov webm mp3 wav', 'MED', '#d16d9e');
  ft('pdf', 'PDF', '#e5252a'); ft('zip gz tgz tar rar 7z vsix jar', 'ZIP', '#afb42b');
  ft('ttf otf woff woff2', 'FNT', '#ef5350'); ft('sql', 'SQL', '#e38c00'); ft('prisma', 'PRS', '#5a67d8');
  ft('graphql gql', 'GQL', '#e10098'); ft('proto', 'PB', '#4a90d9'); ft('tf hcl', 'TF', '#7b42bc');
  ft('lock', 'LOCK', '#8a8a8a'); ft('log', 'LOG', '#8a8a8a'); ft('csv tsv', 'CSV', '#237346'); ft('xlsx xls', 'XLS', '#1d6f42');
  const FT_NAMES: Record<string, [string, string]> = { dockerfile: ['DOCK', '#2496ed'], makefile: ['MAKE', '#427819'], license: ['LIC', '#d0b344'], '.gitignore': ['GIT', '#f05032'],
    '.gitattributes': ['GIT', '#f05032'], '.gitmodules': ['GIT', '#f05032'], '.editorconfig': ['CFG', '#d1dbe0'], '.npmrc': ['NPM', '#cb3837'],
    '.vscodeignore': ['VSC', '#007acc'], '.prettierrc': ['PRT', '#56b3b4'], '.eslintrc': ['ESL', '#4b32c3'], 'package.json': ['NPM', '#cb3837'], 'package-lock.json': ['NPM', '#cb3837'] };
  function fileType(p: string) {
    const name = p.slice(p.lastIndexOf('/') + 1).toLowerCase();
    if (FT_NAMES[name]) return FT_NAMES[name];
    if (/^dockerfile|\.dockerfile$/.test(name)) return FT_NAMES.dockerfile;
    if (name.startsWith('.env')) return FT.env;
    if (name.endsWith('.d.ts')) return FT['d.ts'];
    const i = name.lastIndexOf('.');
    if (i <= 0) return ['', '#8a8a8a'];
    const ext = name.slice(i + 1);
    if (FT[ext]) return FT[ext];
    // unknown extension: stable color picked from the graph palette
    let hsh = 0; for (const ch of ext) hsh = (hsh * 31 + ch.charCodeAt(0)) | 0;
    return [ext.slice(0, 4).toUpperCase(), COLORS[Math.abs(hsh) % COLORS.length]];
  }
  function fileChip(p: string) {
    const [label, color] = fileType(p);
    return h('span', { class: 'fic', style: `--fc:${color}`, title: label ? label + ' file' : 'File' }, label || '·');
  }

  const save = () => vscode.setState({ tab: ui.tab, message: ui.message, wBranches: ui.wBranches, wDetails: ui.wDetails, hideBranches: ui.hideBranches, dRatio: ui.dRatio, collapsed: ui.collapsed, fileView: ui.fileView, chgView: ui.chgView, reviewView: ui.reviewView, reviewRatio: ui.reviewRatio, compareView: ui.compareView });
  const post = (m: WebviewRequest) => vscode.postMessage({ root: active?.repos[active.repo]?.root, ...m });

  function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: ViewAttrs<HTMLElementTagNameMap[K]> | null, ...kids: ViewChildren) {
    const e = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') e.className = String(v);
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v as EventListener);
      else if (k === 'text') e.textContent = String(v);
      else if (k === 'value') Object.assign(e, { value: v });
      else if (k === 'checked' || k === 'disabled' || k === 'selected') Object.assign(e, { [k]: !!v });
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat()) if (c !== undefined && c !== null && c !== false) e.append(typeof c === 'object' ? c : document.createTextNode(String(c)));
    return e;
  }
  // replaceChildren() turns null into the text "null": drop empty slots first
  const put = (node: HTMLElement, ...kids: (Node | string | null | undefined | false | (Node | string)[])[]) => node.replaceChildren(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
  const NS = 'http://www.w3.org/2000/svg';
  function s(tag: keyof SVGElementTagNameMap, attrs: Record<string, string | number>) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, String(attrs[k])); return e; }

  // ---------- skeleton ----------
  interface PanelElements {
    repoSel: HTMLSelectElement;
    pullBtn: HTMLButtonElement;
    pushBtn: HTMLButtonElement;
    branchSel: HTMLSelectElement & { _key?: string };
    userSel: HTMLSelectElement & { _key?: string };
    brToggle: HTMLButtonElement;
    histChip: HTMLSpanElement;
    toolbar: HTMLDivElement;
    comparison: HTMLDivElement;
    banner: HTMLDivElement;
    branches: HTMLDivElement;
    rows: HTMLDivElement;
    logHead: HTMLDivElement;
    log: HTMLDivElement;
    details: HTMLDivElement;
    sp1: HTMLDivElement;
    sp2: HTMLDivElement;
    sp3: HTMLDivElement;
    main: HTMLDivElement;
    fileHeading: HTMLElement;
    diffBasis: HTMLSelectElement;
    swapFiles: HTMLButtonElement;
    fileFilter: HTMLInputElement;
    fileModes: HTMLDivElement;
    fileList: HTMLDivElement;
    filePane: HTMLElement;
    logTab: HTMLDivElement;
    changes: HTMLDivElement;
    msg: HTMLTextAreaElement;
    gen: HTMLButtonElement;
    btnCommit: HTMLButtonElement;
    btnMore: HTMLButtonElement;
    amendChip: HTMLSpanElement;
    commitForm: HTMLDivElement;
    commitTab: HTMLDivElement;
    reviewAmend: HTMLInputElement;
    reviewPush: HTMLButtonElement;
    reviewBranch: HTMLElement;
    tabLog: HTMLDivElement;
    tabCommit: HTMLDivElement;
  }
  const el = {} as PanelElements;
  const glyph = (name: string) => h('span', { class: 'codicon codicon-' + name, 'aria-hidden': 'true' });
  el.repoSel = h('select', { class: 'hidden', onchange: (e) => {
    if (!active) return;
    const targetRoot = active.repos[+e.target.value].root;
    // Keep the label in sync with the displayed files until the host switches.
    e.target.value = String(active.repo);
    post({ type: 'selectRepo', targetRoot });
  } });
  el.pullBtn = h('button', { class: 'icon-btn sync', title: 'Pull', onclick: () => post({ type: 'toolbar', action: 'pull' }) }, glyph('repo-pull'), ' Pull');
  el.pushBtn = h('button', { class: 'icon-btn sync', title: 'Push', onclick: () => post({ type: 'toolbar', action: logState?.sync.canShare ? 'share' : 'push' }) }, glyph('repo-push'), ' Push');
  const logFilters = createLogFilters({ h, post });
  el.branchSel = h('select', { title: 'Branch', onchange: (e) => filterBranch(e.target.value || null) });
  el.userSel = h('select', { title: 'User', onchange: (e) => post({ type: 'setFilter', filter: { author: e.target.value } }) });
  // icon + label; the label is hidden in the narrow (side bar) layout
  const tb = (icon: string, label: string, title: string, action: string) => h('button', { class: 'icon-btn', title, 'aria-label': label, onclick: () => post({ type: 'toolbar', action }) }, glyph(icon), h('span', { class: 'lbl' }, ' ' + label));
  el.brToggle = h('button', { class: 'icon-btn br-toggle', title: 'Show / hide branches', 'aria-label': 'Branches', onclick: toggleBranches }, glyph('git-branch'), h('span', { class: 'lbl' }, ' Branches'));
  el.histChip = h('span', { class: 'hist-chip hidden', title: 'Showing commits that changed this selection / file' }, h('span', { class: 'hl' }), h('button', { title: 'Show all commits', onclick: () => post({ type: 'clearHistory' }) }, '✕'));
  el.toolbar = h('div', { class: 'toolbar' }, el.histChip, logFilters.search, h('div', { class: 'filters' }, el.brToggle, el.branchSel, el.userSel), logFilters.tools, h('div', { class: 'spacer' }),
    h('div', { class: 'acts' }, tb('repo-fetch', 'Fetch', 'Fetch all remotes', 'fetch'), tb('git-merge', 'Merge…', 'Merge a branch into the current branch', 'merge'), tb('add', 'Branch', 'New branch from HEAD', 'newBranch'),
      h('button', { class: 'icon-btn', title: 'Refresh', 'aria-label': 'Refresh', onclick: () => post({ type: 'refresh' }) }, glyph('refresh'))));
  el.comparison = h('div', { class: 'comparison hidden' });
  el.banner = h('div', { class: 'banner hidden' });
  el.branches = h('div', { class: 'pane', id: 'branches' });
  el.rows = h('div', { id: 'rows', tabindex: '0', onscroll: onRowsScroll, onkeydown: onRowsKey });
  el.logHead = h('div', { class: 'head' });
  el.log = h('div', { id: 'log' }, el.logHead, el.rows);
  el.details = h('div', { class: 'pane', id: 'details' });
  el.sp1 = splitter((dx) => { ui.wBranches = clamp(ui.wBranches + dx, 140, 480); layout(); save(); });
  el.sp1.classList.add('sp-b');
  el.sp2 = splitter((dx) => { ui.wDetails = clamp(detailsW() - dx, 240, maxDetailsW()); layout(); save(); });
  // vertical split: details height is a fraction of the log+details area (default 3/4)
  el.sp3 = splitter((dy) => { const H = el.main.clientHeight || 1; ui.dRatio = clamp((detailsH() - dy) / H, 0.2, 0.9); applyWidths(); save(); }, true);
  el.sp2.classList.add('sp-d');
  el.main = h('div', { class: 'main' }, el.branches, el.sp1, el.log, el.sp2, el.sp3, el.details);
  el.fileHeading = h('strong');
  el.diffBasis = h('select', { 'aria-label': 'Comparison basis', onchange: () => {
    if (!fileComparison) return;
    fileComparison.mode = el.diffBasis.value === 'tips' ? 'tips' : 'changes';
    loadBranchFiles(fileComparison);
  } }, h('option', { value: 'changes' }, 'Branch changes'), h('option', { value: 'tips' }, 'Branch tips'));
  el.swapFiles = h('button', { onclick: () => {
    if (!fileComparison) return;
    fileComparison.refs.reverse();
    loadBranchFiles(fileComparison);
  } }, 'Swap Branches');
  el.fileFilter = h('input', { type: 'text', placeholder: 'Filter changed files', 'aria-label': 'Filter changed files', oninput: () => {
    if (!fileComparison) return;
    fileComparison.filteredClosed = Object.create(null);
    renderBranchFiles();
  } });
  el.fileModes = h('div', { class: 'seg', role: 'group', 'aria-label': 'Changed file layout' },
    ...(['list', 'tree'] as const).map(mode => h('button', { 'data-mode': mode, onclick: () => {
      ui.compareView = mode;
      save();
      renderBranchFiles();
    } }, mode === 'tree' ? 'Tree' : 'List')));
  el.fileList = h('div', { class: 'branch-file-list' });
  el.filePane = h('section', { class: 'branch-files', 'aria-label': 'Branch file comparison', onkeydown: onBranchFilesKey },
    h('div', { class: 'branch-files-bar' },
      h('button', { 'aria-label': 'Back to Log', onclick: () => closeBranchFiles(true) }, '← Log'),
      el.fileHeading, el.diffBasis, el.swapFiles, el.fileModes, el.fileFilter), el.fileList);
  el.logTab = h('div', { style: 'display:flex;flex-direction:column;flex:1;min-height:0' }, el.toolbar, logFilters.panel, el.comparison, el.banner, el.main, el.filePane);

  el.changes = h('div', { id: 'changes' });
  el.msg = h('textarea', { id: 'msg', 'aria-label': 'Commit message', rows: REVIEW ? 2 : 3, placeholder: 'Commit message', oninput: () => {
    draftRevision++;
    ui.message = el.msg.value; save(); updateCommitButtons(); fitMsg();
  } });
  // the message box grows with its content (CSS caps it)
  function fitMsg() {
    el.msg.style.height = 'auto'; el.msg.style.height = el.msg.scrollHeight + 2 + 'px';
  }
  // compact, VS Code-like: ✨ inside the message box, one split Commit button (▾ = push / amend)
  function generateMessage() {
    if (active && !el.gen.classList.contains('busy'))
      post({ type: 'generate', head: active.current, revision: draftRevision });
  }
  el.gen = h('button', { class: 'gen', title: 'Generate commit message from staged changes', onclick: generateMessage }, glyph('sparkle'));
  el.btnCommit = h('button', { class: 'primary main', onclick: () => doCommit(false) }, 'Commit');
  el.btnMore = h('button', { class: 'primary more', title: 'More commit actions', onclick: commitMore }, '▾');
  el.amendChip = h('span', { class: 'chip hidden', title: 'Amending the last commit — click to cancel', onclick: () => setAmend(false) }, 'Amend ✕');
  el.commitForm = h('div', { id: 'commitForm' }, h('div', { class: 'msgwrap' }, el.msg, el.gen),
    h('div', { class: 'split' }, el.btnCommit, el.btnMore), el.amendChip);
  el.commitTab = h('div', { id: 'commitTab', class: 'hidden' }, el.changes, el.commitForm);

  const review = REVIEW ? createCommitReview({ h, post, menu, ui, save, buildTree, changes: el.changes }) : null;
  if (review) {
    el.reviewAmend = h('input', { type: 'checkbox', onchange: e => setAmend(e.target.checked) });
    el.reviewPush = h('button', { class: 'secondary', onclick: () => doCommit(true) }, 'Commit and Push…');
    el.btnMore.replaceWith(el.reviewPush);
    const history = h('button', { class: 'review-tool', title: 'Recent Commit Messages', 'aria-label': 'Recent Commit Messages',
      onclick: () => post({ type: 'messageHistory' }) }, glyph('history'));
    el.commitForm.prepend(h('div', { class: 'review-options' }, h('label', {}, el.reviewAmend, ' Amend last commit'), history));
    const sidebar = h('section', { class: 'review-sidebar' }, el.changes, el.commitForm);
    const resize = (dx: number) => {
      ui.reviewRatio = dx === 0 ? 0.32 : clamp((sidebar.offsetWidth + dx) / app.clientWidth, 0.18, 0.65);
      applyReviewWidth();
      save();
    };
    const sash = splitter(dx => { if (dx) resize(dx); });
    function applyReviewWidth() {
      const percent = Math.round(ui.reviewRatio * 10000) / 100;
      sidebar.style.setProperty('--review-width', percent + '%');
      sash.setAttribute('aria-valuenow', String(percent));
    }
    sash.tabIndex = 0;
    sash.setAttribute('role', 'separator');
    sash.setAttribute('aria-label', 'Resize changes list');
    sash.setAttribute('aria-orientation', 'vertical');
    sash.setAttribute('aria-valuemin', '18');
    sash.setAttribute('aria-valuemax', '65');
    sash.title = 'Drag to resize the changes list. Double-click to reset.';
    sash.ondblclick = () => resize(0);
    sash.onkeydown = e => {
      if (!['ArrowLeft', 'ArrowRight', 'Enter'].includes(e.key)) return;
      e.preventDefault();
      resize(e.key === 'Enter' ? 0 : e.key === 'ArrowLeft' ? -20 : 20);
    };
    applyReviewWidth();
    el.commitTab.replaceChildren(sidebar, sash, review.pane);
    el.reviewBranch = h('strong');
    const stash = h('button', { class: 'icon-btn', title: 'Git stash actions', 'aria-haspopup': 'menu', onclick: () => {
      const S = active;
      if (!S) return;
      const root = S.repos[S.repo].root;
      const rect = stash.getBoundingClientRect();
      const entry = (label: string, action: string, off?: boolean): MenuItem => ({ label, off, run: () => post({ type: 'stash', action, root }) });
      const blocked = !S.current.hash || S.conflicts.length > 0;
      menu({ currentTarget: stash, clientX: rect.left, clientY: rect.bottom }, [
        entry('View Stash…', 'view'),
        '-',
        entry('Stash Tracked Changes…', 'tracked', blocked || !S.status.some(e => !e.untracked)),
        entry('Stash Including Untracked…', 'all', blocked || !S.status.length),
        entry('Stash Staged Changes…', 'staged', blocked || !S.status.some(e => e.staged)),
        '-',
        entry('Apply Stash…', 'apply', blocked),
        entry('Pop Stash…', 'pop', blocked)
      ]);
    } }, glyph('git-stash'), 'Stash', glyph('chevron-down'));
    app.append(h('div', { class: 'tabs' }, el.reviewBranch, h('div', { class: 'spacer' }), el.repoSel, stash,
      h('button', { class: 'review-tool', title: 'Refresh', 'aria-label': 'Refresh', onclick: () => post({ type: 'refresh' }) }, glyph('refresh'))), el.commitTab);
  } else if (SIDE) {
    el.tabLog = h('div', { class: 'tab', onclick: () => setTab('log') }, 'Log');
    el.tabCommit = h('div', { class: 'tab', onclick: () => setTab('commit') }, 'Commit', h('span', { class: 'count hidden' }));
    app.append(h('div', { class: 'tabs' }, el.tabLog, el.tabCommit, h('div', { class: 'spacer' }),
      el.pullBtn, el.pushBtn, el.repoSel), el.logTab, el.commitTab);
  } else {
    el.toolbar.append(el.pullBtn, el.pushBtn, el.repoSel);
    app.append(el.logTab);
  }
  // close the branch drawer when clicking outside it
  el.main.addEventListener('mousedown', (e) => { if (ui.showBranches && overlay() && !el.branches.contains(e.target as Node | null)) { ui.showBranches = false; layout(); } });
  el.msg.value = ui.message;
  applyWidths();

  function clamp(v: number, a: number, b: number) { return Math.max(a, Math.min(b, v)); }
  function debounce<T extends unknown[]>(fn: (...args: T) => void, ms: number) { let t: ReturnType<typeof setTimeout>; return (...a: T) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
  function applyWidths() {
    const narrow = app.classList.contains('narrow');
    el.branches.style.width = overlay() ? '' : ui.wBranches + 'px';
    el.details.style.width = narrow ? '' : detailsW() + 'px';
    el.details.style.height = narrow ? detailsH() + 'px' : '';
  }
  // details can be dragged wide, but always leave the log a usable column
  function maxDetailsW() { return Math.max(240, app.clientWidth - 320); }
  function detailsW() { return clamp(ui.wDetails, 240, maxDetailsW()); }
  // branches slide over the log (drawer) instead of taking a column
  function overlay() { return app.classList.contains('narrow') || app.classList.contains('drawer'); }
  function toggleBranches() {
    if (overlay()) ui.showBranches = !ui.showBranches;
    else { ui.hideBranches = !ui.hideBranches; save(); }
    layout();
  }
  function detailsH() {
    const H = el.main.clientHeight;
    // leave the log its CSS min-height (120px) so the column never overflows
    return Math.round(H ? clamp(H * ui.dRatio, 100, Math.max(100, H - 124)) : 260);
  }
  // three layouts, picked so the commit list always keeps a readable width:
  //  wide   — branches | log | details (branches can be hidden with ⎇)
  //  drawer — not enough room for three columns: branches slide over the log
  //  narrow — side bar: log on top, details below, branches as a drawer
  const LOG_MIN = 460;
  function layout() {
    if (REVIEW) { fitMsg(); return; }
    const W = app.clientWidth;
    const narrow = W > 0 && W < 640;
    const drawer = !narrow && W > 0 && W - ui.wBranches - (selected.length ? detailsW() : 0) - 8 < LOG_MIN;
    const was = app.classList.contains('narrow');
    app.classList.toggle('narrow', narrow);
    app.classList.toggle('drawer', drawer);
    app.classList.toggle('no-branches', !narrow && !drawer && ui.hideBranches);
    el.main.classList.toggle('show-branches', overlay() && ui.showBranches);
    el.brToggle.classList.toggle('on', overlay() ? ui.showBranches : !ui.hideBranches);
    const had = el.main.classList.contains('has-details');
    el.main.classList.toggle('has-details', selected.length > 0);
    applyWidths();
    if (was !== narrow) { fitMsg(); if (logState && !REVIEW) renderRows(logState); }
    // details just opened under the log: keep the selected commit visible in the shrunken list
    if (narrow && !had && selected.length) { const r = el.rows.querySelector<HTMLElement>(`.row[data-h="${selected[0]}"]`); if (r) r.scrollIntoView({ block: 'nearest' }); }
  }
  if (window.ResizeObserver) new ResizeObserver(() => layout()).observe(app);
  window.addEventListener('resize', layout);
  function splitter(onMove: (delta: number) => void, vertical = false) {
    const sp = h('div', { class: 'splitter' + (vertical ? ' h' : '') });
    sp.addEventListener('mousedown', (e) => {
      const P = (ev: MouseEvent) => vertical ? ev.clientY : ev.clientX;
      let x = P(e); sp.classList.add('drag'); e.preventDefault();
      const mv = (ev: MouseEvent) => { onMove(P(ev) - x); x = P(ev); };
      const up = () => { sp.classList.remove('drag'); window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up); };
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
    });
    return sp;
  }
  function setTab(t: PanelTab) {
    // Only the sidebar has tabs. Ignore saved tab state from older panel layouts.
    if (!SIDE) t = REVIEW ? 'commit' : 'log';
    ui.tab = t; save();
    if (SIDE) {
      el.tabLog.classList.toggle('active', t === 'log');
      el.tabCommit.classList.toggle('active', t === 'commit');
    }
    if (t === 'commit') requestAnimationFrame(fitMsg);   // textarea had no height while the tab was hidden
    el.logTab.classList.toggle('hidden', t !== 'log');
    el.commitTab.classList.toggle('hidden', t !== 'commit');
  }
  setTab(ui.tab);

  // ---------- messages from extension ----------
  window.addEventListener('message', (ev) => {
    const m: HostMessage = ev.data;
    switch (m.type) {
      case 'state': {
        const next = m.state.noRepo ? undefined : m.state;
        const sig = JSON.stringify(m.state);
        if (sig === lastSig) { if (active) review?.refreshPreview(); break; }
        if (active?.repos[active.repo]?.root !== next?.repos[next.repo]?.root ||
            active?.current.name !== next?.current.name || active?.current.hash !== next?.current.hash) {
          draftRevision++;
          ui.amend = false;
        }
        if (active?.repos[active.repo]?.root !== next?.repos[next.repo]?.root) {
          closeMenu();
          closeConflicts();
          selected = []; anchor = null; details = null; selFile = null; detailRequest++;
        }
        lastSig = sig;
        active = next;
        logState = 'commits' in m.state ? m.state : undefined;
        render();
        break;
      }
      case 'revealFile':
        if (review && m.root === active?.repos[active.repo]?.root && !review.reveal(m.file))
          toast('The active file has no changes in this repository.');
        break;
      case 'reviewPreview': review?.receive(m); break;
      case 'reviewDone': review?.done(); break;
      case 'branchFiles':
        if (fileComparison && fileComparison.id === m.id) {
          fileComparison.files = m.files?.map((file, index) => ({ ...file, index }));
          fileComparison.error = m.error;
          renderBranchFiles();
        }
        break;
      case 'details':
        if (m.id === detailRequest && m.root === active?.repos[active.repo]?.root) {
          details = m.details;
          renderDetails();
        }
        break;
      case 'requestGeneration':
        if (REVIEW && m.root === active?.repos[active.repo]?.root) generateMessage();
        break;
      case 'setMessage':
        if (!matchesDraft(active, draftRevision, m) || (m.amend && (!ui.amend || el.msg.value.trim()))) break;
        if (m.force || !el.msg.value.trim()) {
          draftRevision++;
          if (REVIEW && m.force && m.message === '') ui.amend = false;
          el.msg.value = ui.message = m.message;
          save();
          updateCommitButtons();
          fitMsg();
        }
        break;
      case 'syncing': syncProgress = m.progress; if (!REVIEW && logState) renderToolbar(logState); else renderSync(); break;
      case 'generating': el.gen.disabled = m.on; el.gen.classList.toggle('busy', m.on); if (m.on) el.gen.title = 'Generating…'; else updateCommitButtons(); break;
      case 'showLogTab': closeBranchFiles(); setTab('log'); break;
      case 'modal': if (m.kind === 'conflicts') showConflicts(); else showModal(m); break;
      case 'error': toast(m.message); break;
    }
  });
  post({ type: 'ready' });

  function toast(t: string) { const e = h('div', { class: 'toast' }, t); document.body.append(e); setTimeout(() => e.remove(), 4000); }

  // ---------- render ----------
  function render() {
    if (fileComparison && active?.repos[active.repo].root !== fileComparison.root) closeBranchFiles();
    if (!active) {
      review?.reset();
      el.logTab.classList.add('hidden'); el.commitTab.classList.add('hidden');
      let e = document.getElementById('norepo');
      if (!e) {
        e = h('div', { id: 'norepo', class: 'empty' }, h('div', null, 'No Git repository found in the workspace.'),
          h('button', { class: 'primary', style: 'margin-top:10px', onclick: () => post({ type: 'share' }) }, 'Share Project on GitHub…'));
        app.append(e);
      }
      return;
    }
    const nr = document.getElementById('norepo'); if (nr) nr.remove();
    setTab(ui.tab);
    if (review) {
      el.reviewBranch.textContent = 'Commit to ' + active.current.name;
      renderRepos(); review.render(active); updateCommitButtons(); renderConflicts();
      return;
    }
    const S = logState;
    if (!S) return;
    renderComparison(S); renderRepos(); renderToolbar(S); renderBanner(S); renderBranches(); renderRows(S);
    if (SIDE) renderChanges();
    // keep selection valid
    const have = new Set(S.commits.map(c => c.hash));
    if (anchor && !have.has(anchor)) anchor = null;
    if (S.focus && have.has(S.focus)) { anchor = S.focus; select([S.focus], true); }
    else if (selected.some(hash => !have.has(hash))) select(selected.filter(hash => have.has(hash)));
    else renderDetails();
    renderConflicts();
    layout();
  }

  function renderComparison(S: LogState) {
    const pair = S.filter.comparison;
    el.comparison.classList.toggle('hidden', !pair);
    el.branchSel.classList.toggle('hidden', !!pair);
    if (!pair) return;
    const [base, tip] = pair.names;
    const [baseCount, tipCount] = pair.counts;
    const heading = S.missingBranch ? `${tip} and ${base}` : `${tipCount} commit${tipCount === 1 ? '' : 's'} only in ${tip}`;
    put(el.comparison, h('strong', null, heading),
      h('button', { disabled: S.missingBranch, title: `Show commits in ${base} but not in ${tip}`,
        onclick: () => post({ type: 'compareBranches', root: pair.root, refs: [...pair.refs].reverse(), keepDirection: true }) },
        S.missingBranch ? 'Swap Branches' : `Swap Branches · ${baseCount} only in ${base}`),
      h('button', { 'data-files': true, disabled: S.missingBranch, onclick: () => showBranchFiles(pair.root, pair.refs) }, 'Show Files Diff'),
      h('button', { title: 'Close comparison', 'aria-label': 'Close comparison', onclick: () => filterBranch(null) }, '×'));
  }

  function showBranchFiles(root: string, refs: string[]) {
    loadBranchFiles({ root, refs: [...refs], mode: 'changes' });
    el.diffBasis.value = 'changes';
    el.fileFilter.value = '';
    el.logTab.classList.add('browsing-files');
    el.fileFilter.focus();
  }

  function loadBranchFiles(comparison: Pick<FileComparison, 'root' | 'refs' | 'mode'>) {
    const { root, refs, mode } = comparison;
    const [base, tip] = refs.map(ref => logState?.branches.find(b => b.full === ref)?.name || ref);
    el.fileHeading.textContent = mode === 'changes'
      ? `Changes on ${tip} since its common ancestor with ${base}`
      : `${base} → ${tip}`;
    fileComparison = { root, refs, mode, id: crypto.randomUUID(), selected: null,
      closed: Object.create(null), filteredClosed: Object.create(null) };
    renderBranchFiles();
    post({ type: 'branchFilesDiff', id: fileComparison.id, root, refs, mode });
  }

  function closeBranchFiles(restoreFocus = false) {
    if (!fileComparison) return;
    post({ type: 'closeBranchFiles', id: fileComparison.id });
    fileComparison = null;
    el.logTab.classList.remove('browsing-files');
    el.fileList.replaceChildren();
    if (restoreFocus) (logState?.filter.comparison && el.comparison.querySelector<HTMLElement>('button[data-files]') || el.rows).focus();
  }

  function renderBranchFiles() {
    if (!fileComparison) return;
    const comparison = fileComparison;
    const { files, selected, error, id } = comparison;
    const query = el.fileFilter.value.trim().toLowerCase();
    const tree = ui.compareView === 'tree';
    for (const button of Array.from(el.fileModes.children) as HTMLElement[]) {
      const active = button.dataset.mode === ui.compareView;
      button.classList.toggle('on', active);
      button.setAttribute('aria-pressed', String(active));
    }
    const matching = (files || []).filter(file => file.path.toLowerCase().includes(query) || file.oldPath?.toLowerCase().includes(query));
    function row(file: IndexedFile, depth = 0) {
      const name = tree ? file.path.slice(file.path.lastIndexOf('/') + 1) : file.path;
      const title = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
      return h('button', { class: 'file' + (file.index === selected ? ' sel' : ''), title,
        style: tree ? `padding-left:${4 + depth * 14}px` : undefined,
        onclick: (event) => {
          comparison.selected = file.index;
          el.fileList.querySelector<HTMLElement>('.sel')?.classList.remove('sel');
          event.currentTarget.classList.add('sel');
          post({ type: 'openBranchDiffFile', id, index: file.index });
        } }, h('span', { class: 'st st-' + file.status }, file.status),
        h('span', { class: 'fn' }, file.oldPath ? `${file.oldPath} → ${name}` : name));
    }
    const rows = tree ? fileTree(matching, {
      row, folderButtons: true, closedDirs: query ? fileComparison.filteredClosed : fileComparison.closed,
      rerender: key => {
        const top = el.fileList.scrollTop;
        renderBranchFiles();
        el.fileList.scrollTop = top;
        el.fileList.querySelector<HTMLElement>(`.dirrow[title="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
      }
    }) : matching.map(file => row(file));
    const message = error || (!files ? 'Loading changed files…' : files.length ? 'No matching files.' : 'No file differences between these revisions.');
    put(el.fileList, rows.length ? rows : h('div', { class: 'empty', role: 'status' }, message));
    el.fileList.scrollTop = 0;
  }

  function onBranchFilesKey(e: ViewEvent<KeyboardEvent, HTMLElement>) {
    const first = el.fileList.querySelector('button');
    if (e.key === 'Escape') closeBranchFiles(true);
    else if (e.target === el.fileFilter && e.key === 'Enter') el.fileList.querySelector<HTMLElement>('button:not(.dirrow)')?.click();
    else if (e.target === el.fileFilter && e.key === 'ArrowDown') first?.focus();
    else if (el.fileList.contains(e.target as Node | null) && e.key === 'ArrowDown') (e.target.nextElementSibling as HTMLElement | null)?.focus();
    else if (el.fileList.contains(e.target as Node | null) && e.key === 'ArrowUp') (e.target.previousElementSibling as HTMLElement | null || el.fileFilter).focus();
    else return;
    e.preventDefault();
  }

  function renderRepos() {
    const S = active;
    if (!S) return;
    el.repoSel.classList.toggle('hidden', S.repos.length < 2);
    el.repoSel.replaceChildren(...S.repos.map((r, i) => h('option', { value: i, selected: i === S.repo }, r.name)));
  }

  function renderToolbar(S: LogState) {
    logFilters.render(S.filter, S.filterError);
    const hist = !!S.filter.hashes;
    el.histChip.classList.toggle('hidden', !hist);
    if (S.filter.hashes) el.histChip.querySelector<HTMLElement>('.hl')!.textContent = `History: ${S.filter.label} · ${S.filter.hashes.length} commit${S.filter.hashes.length === 1 ? '' : 's'}`;
    const cur = S.filter.branch || '';
    const opts = [h('option', { value: '' }, 'Branch: All'), h('option', { value: 'HEAD' }, 'HEAD (Current Branch)')];
    S.branches.filter(b => !b.remote).forEach(b => opts.push(h('option', { value: b.name }, b.name)));
    S.branches.filter(b => b.remote).forEach(b => opts.push(h('option', { value: b.name }, b.name)));
    const bKey = JSON.stringify(S.branches.map(b => b.name));
    if (el.branchSel._key !== bKey) { el.branchSel.replaceChildren(...opts); el.branchSel._key = bKey; }
    el.branchSel.value = cur;
    const uKey = JSON.stringify(S.authors);
    if (el.userSel._key !== uKey) { el.userSel.replaceChildren(h('option', { value: '' }, 'User: All'), ...S.authors.map(a => h('option', { value: a }, a))); el.userSel._key = uKey; }
    el.userSel.value = S.filter.author || '';
    const sy = S.sync || { ahead: 0, behind: 0, hasUpstream: false, canPush: false, canShare: false };
    if (sy.canShare) {
      put(el.pushBtn, glyph('cloud-upload'), ' Share');
      el.pushBtn.title = 'No remote yet — share this project on GitHub (public or private)…';
      el.pushBtn.classList.add('primary');
      el.pushBtn.disabled = false;
    } else {
      put(el.pushBtn, glyph('repo-push'), ' Push' + (sy.ahead ? ' ' + sy.ahead : ''));
      el.pushBtn.title = sy.ahead ? `Push ${sy.ahead} commit${sy.ahead === 1 ? '' : 's'}` + (sy.hasUpstream ? ` to ${S.upstream}` : ' (publish branch)') : 'Nothing to push';
      el.pushBtn.classList.toggle('primary', sy.ahead > 0);
      el.pushBtn.disabled = !sy.canPush;
    }
    put(el.pullBtn, glyph('repo-pull'), ' Pull' + (sy.behind ? ' ' + sy.behind : ''));
    el.pullBtn.title = sy.behind ? `Pull ${sy.behind} incoming commit${sy.behind === 1 ? '' : 's'} from ${S.upstream}` : 'Pull';
    el.pullBtn.disabled = !sy.hasUpstream;
    renderSync();
    if (SIDE) {
      const n = S.status.length;
      const cnt = el.tabCommit.querySelector<HTMLElement>('.count')!;
      cnt.textContent = String(n); cnt.classList.toggle('hidden', !n);
    }
  }

  function renderSync() {
    for (const [op, btn] of [['pull', el.pullBtn], ['push', el.pushBtn]] as const) {
      const on = syncProgress?.button === op;
      btn.classList.toggle('busy', on);
      if (on && syncProgress) {
        btn.replaceChildren(h('span', { class: 'spin' }), ' ' + syncProgress.label);
        btn.title = syncProgress.label;
      }
      if (syncProgress) btn.disabled = true;
    }
  }

  function renderBanner(S: LogState) {
    if (!S.op && !S.conflicts.length) { el.banner.classList.add('hidden'); return; }
    const label = S.op ? { rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', merge: 'Merge', revert: 'Revert' }[S.op] + ' in progress' : 'Unresolved conflicts';
    const act = (a: string, t: string) => h('button', { class: a === 'continue' ? 'primary' : 'secondary', disabled: a === 'continue' && S.conflicts.length > 0, onclick: () => post({ type: 'op', action: a }) }, t);
    const files = S.conflicts.length ? h('span', { class: 'files' }, `${S.conflicts.length} conflict${S.conflicts.length === 1 ? '' : 's'}: `, ...S.conflicts.slice(0, 5).map(f => h('a', { title: 'Open in merge tool', onclick: () => post({ type: 'resolve', action: 'merge', paths: [f.path] }) }, f.path)), S.conflicts.length > 5 ? '…' : null) : h('span', { class: 'files' }, 'No conflicts left — you can continue.');
    put(el.banner, h('b', null, `⚠ ${label}`), files, h('div', { class: 'spacer' }),
      S.conflicts.length ? h('button', { class: 'primary', onclick: showConflicts }, 'Resolve…') : null,
      S.op ? act('continue', 'Continue') : null, S.op && S.op !== 'merge' ? act('skip', 'Skip') : null, S.op ? act('abort', 'Abort') : null);
    el.banner.classList.remove('hidden');
  }

  // ----- branches -----
  function filterBranch(branch: string | null) {
    branchPicks = null;
    post({ type: 'setFilter', filter: { branch } });
  }
  function clickBranch(e: KeyboardEvent | MouseEvent, b: ViewBranch) {
    const S = logState;
    if (!S) return;
    if (e.metaKey || e.ctrlKey) {
      if (!branchPicks) {
        const first = S.branches.find(item => item.name === S.filter.branch);
        branchPicks = first ? [first.full] : [];
      }
      branchPicks = branchPicks.includes(b.full) ? branchPicks.filter(ref => ref !== b.full) : [...branchPicks, b.full];
      renderBranches();
      return;
    }
    const branch = S.filter.branch === b.name && (branchPicks?.length || 0) <= 1 ? null : b.name;
    branchPicks = branch ? [b.full] : [];
    el.branches.querySelectorAll<HTMLElement>('[data-branch-ref]').forEach(row =>
      row.classList.toggle('sel', !!branch && b.full === row.dataset.branchRef));
    post({ type: 'setFilter', filter: { branch } });
  }
  function favoriteAction(S: LogState, b: ViewBranch) {
    const favorite = S.favorites.includes(b.full);
    const root = S.repos[S.repo].root;
    return {
      label: favorite ? 'Remove from Favorites' : 'Mark as Favorite',
      run: () => post({ type: 'favorite', root, ref: b.full, add: !favorite })
    };
  }
  function onBranchKey(e: ViewEvent<KeyboardEvent, HTMLElement>, b: ViewBranch) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      const r = e.target.getBoundingClientRect();
      branchMenu({ clientX: r.left + 20, clientY: r.bottom }, b);
    } else if (e.key === 'Enter' || e.key === ' ') {
      clickBranch(e, b);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      const rows = [...el.branches.querySelectorAll<HTMLElement>('[data-branch-ref]')];
      const index = rows.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1);
      const next = e.key === 'Home' ? rows[0] : e.key === 'End' ? rows.at(-1) : rows[index];
      next?.focus();
    } else return;
    e.preventDefault();
  }
  function renderBranches() {
    const S = logState;
    if (!S) return;
    const root = S.repos[S.repo].root;
    if (root !== branchRoot) branchPicks = null;
    branchRoot = root;
    if (branchPicks) {
      const available = new Set(S.branches.map(b => b.full));
      branchPicks = branchPicks.filter(ref => available.has(ref));
    }
    const q = ui.branchFilter.toLowerCase();
    const f = h('div', { class: 'filter' }, h('input', { type: 'text', placeholder: 'Search branches', value: ui.branchFilter, oninput: debounce((e: ViewEvent<Event, HTMLInputElement>) => { ui.branchFilter = e.target.value; const pos = e.target.selectionStart; renderBranches(); const i = el.branches.querySelector('input')!; i.focus(); i.setSelectionRange(pos, pos); }, 150) }));
    const kids: HTMLElement[] = [f];
    const match = (n: string) => !q || n.toLowerCase().includes(q);
    const sel = S.filter.branch;
    const previous = document.activeElement?.closest<HTMLElement>('[data-branch-ref]')?.dataset.branchRef;
    const favorites = new Set(S.favorites);
    const item = (label: string, b: ViewBranch, extra: string) => {
      const favorite = favorites.has(b.full);
      const action = favoriteAction(S, b);
      const star = h('button', { class: 'favorite', title: action.label, 'aria-label': action.label,
        'aria-pressed': String(favorite), tabindex: '-1',
        onclick: e => { e.stopPropagation(); action.run(); }, ondblclick: e => e.stopPropagation() },
        glyph(favorite ? 'star-full' : 'star-empty'));
      const picked = branchPicks ? branchPicks.includes(b.full) : sel === b.name;
      return h('div', {
        'data-branch-ref': b.full, tabindex: '0', 'aria-haspopup': 'menu',
        class: 'b-item' + extra + (b.current ? ' current' : '') + (picked ? ' sel' : ''),
        title: b.name + (b.upstream ? ' → ' + b.upstream : ''),
        onclick: e => clickBranch(e, b), onkeydown: e => onBranchKey(e, b),
        ondblclick: e => !e.ctrlKey && !e.metaKey && !b.current && post({ type: 'branchAction', action: 'checkout', branch: bi(b), full: b.full }),
        oncontextmenu: e => { e.preventDefault(); branchMenu(e, b); }
      }, h('span', { class: 'branch-icon' }, !favorite && glyph(b.current ? 'check' : 'git-branch'), star),
        h('span', { class: 'nm' }, label),
        b.track ? h('span', { class: 'trk', title: b.name + ' vs upstream ' + b.upstream + ': ' + b.track.slice(1, -1) }, trackTxt(b.track)) : null);
    };
    const disclosure = (key: string, closed: boolean) => ({
      'data-section': key, 'aria-expanded': String(!closed), onclick: (event: MouseEvent) => {
        ui.collapsed[key] = !closed;
        save();
        renderBranches();
        if (!event.detail) el.branches.querySelector<HTMLElement>('[data-section="' + CSS.escape(key) + '"]')?.focus();
      }
    });
    const group = (key: string, title: string, count: number, content: HTMLElement[]) => {
      const closed = !!ui.collapsed[key];
      kids.push(h('button', { class: 'b-group', ...disclosure(key, closed) }, (closed ? '▸ ' : '▾ ') + title + ` (${count})`));
      if (!closed) kids.push(...content);
    };
    // prefixed names (claude/…, feature/…) fold into folders; small folders and the one holding HEAD start open
    const folders = (ns: string, list: ViewBranch[], nameOf: (branch: ViewBranch) => string, extra: string) => {
      const byDir = new Map<string, ViewBranch[]>(), flat = [], pinned = [];
      for (const b of list) {
        if (favorites.has(b.full)) { pinned.push(item(nameOf(b), b, extra)); continue; }
        const n = nameOf(b), i = n.indexOf('/');
        if (i > 0) {
          const d = n.slice(0, i);
          if (!byDir.has(d)) byDir.set(d, []);
          byDir.get(d)!.push(b);
        } else flat.push(b);
      }
      const out = [];
      for (const [d, bs] of [...byDir].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (bs.length < 2) { out.push(item(nameOf(bs[0]), bs[0], extra)); continue; }
        const key = 'bf:' + ns + d, closed = q ? false : ui.collapsed[key] ?? !(bs.length <= 5 || bs.some(b => b.current));
        out.push(h('button', { class: 'b-item b-dir' + extra, title: d + '/', ...disclosure(key, closed) },
          h('span', { class: 'tw' }, closed ? '▸' : '▾'), h('span', { class: 'nm' }, d), h('span', { class: 'trk' }, String(bs.length))));
        if (!closed) out.push(...bs.map(b => item(nameOf(b).slice(d.length + 1), b, extra + ' in-dir')));
      }
      return [...pinned, ...out, ...flat.map(b => item(nameOf(b), b, extra))];
    };
    const cur = S.current;
    kids.push(h('button', { class: 'b-item current', title: 'HEAD', onclick: () => filterBranch(sel === 'HEAD' ? null : 'HEAD') }, glyph('target'), h('span', { class: 'nm' }, cur.detached ? `HEAD (detached ${cur.name})` : `HEAD (${cur.name})`)));
    const local = S.branches.filter(b => !b.remote && match(b.name));
    group('local', 'Local', local.length, folders('l:', local, b => b.name, ''));
    const remote = S.branches.filter(b => b.remote && match(b.name));
    const byRemote: Record<string, ViewBranch[]> = Object.create(null);
    remote.forEach(b => { const r = b.name.split('/')[0]; (byRemote[r] = byRemote[r] || []).push(b); });
    group('remote', 'Remote', remote.length, Object.keys(byRemote).flatMap(r => [h('div', { class: 'b-sub' }, r), ...folders('r:' + r + ':', byRemote[r], b => b.name.slice(r.length + 1), ' sub')]));
    const tags = S.tags.filter(match);
    group('tags', 'Tags', tags.length, tags.map(t => h('div', { class: 'b-item', title: t, oncontextmenu: (e) => { e.preventDefault(); tagMenu(e, t); }, ondblclick: () => post({ type: 'tagAction', action: 'checkout', name: t }) }, glyph('tag'), h('span', { class: 'nm' }, t))));
    el.branches.replaceChildren(...kids);
    if (previous) el.branches.querySelector<HTMLElement>('[data-branch-ref="' + CSS.escape(previous) + '"]')?.focus();
  }
  const bi = (b: ViewBranch) => ({ name: b.name, remote: b.remote, current: b.current, hash: b.hash });
  function trackTxt(t: string) { const a = /ahead (\d+)/.exec(t), b = /behind (\d+)/.exec(t); return (a ? '↑' + a[1] : '') + (b ? ' ↓' + b[1] : '') || (t.includes('gone') ? 'gone' : ''); }

  function branchMenu(e: MenuPosition, b: ViewBranch) {
    const S = logState;
    if (!S) return;
    const cur = S.current.name;
    const root = S.repos[S.repo].root;
    if (branchPicks && branchPicks.length > 1 && branchPicks.includes(b.full)) {
      const refs = [...branchPicks];
      const targets = refs.map(ref => S.branches.find(branch => branch.full === ref));
      const canUpdate = !syncProgress && targets.every(branch => branch && !branch.remote)
        && targets.some(branch => branch && !branch.current && branch.upstream);
      menu(e, [
        { label: 'Compare Branches', run: () => post({ type: 'compareBranches', refs, root }), off: refs.length !== 2 },
        { label: 'Show Files Diff', run: () => {
          const firstIsCurrent = S.branches.some(branch => branch.full === refs[0] && branch.current);
          showBranchFiles(root, firstIsCurrent ? [...refs].reverse() : refs);
        }, off: refs.length !== 2 },
        '-',
        { label: 'Update Selected', off: !canUpdate, run: () => post({ type: 'updateSelected', refs, root }),
          title: 'Fast-forward tracked local branches. Checked-out branches are skipped.' }
      ]);
      return;
    }
    if (branchPicks && branchPicks.length > 1) {
      branchPicks = [b.full];
      renderBranches();
    }
    const cb = (a: string) => () => post({ type: 'branchAction', action: a, branch: bi(b), full: b.full, root });
    const current = S.branches.find(branch => branch.current);
    const compare = !current || b.current ? [] : [
      { label: 'Compare with Current', run: () => post({ type: 'compareBranches', refs: [b.full, current.full], root }) },
      { label: 'Show Files Diff with Current', run: () => showBranchFiles(root, [b.full, current.full]) }
    ];
    menu(e, [
      { label: 'Checkout', run: cb('checkout'), off: b.current },
      { label: `New Branch from '${b.name}'…`, run: cb('newFrom') },
      { label: 'Show in Log', run: cb('showLog') },
      favoriteAction(S, b),
      ...compare,
      '-',
      { label: `Merge '${b.name}' into '${cur}'…`, run: cb('merge'), off: b.current },
      { label: `Rebase '${cur}' onto '${b.name}'`, run: cb('rebase'), off: b.current },
      '-',
      b.current || b.remote ? { label: 'Pull', run: cb('pull'), off: b.remote } :
        { label: 'Update', run: cb('update'), off: !b.upstream || !!syncProgress,
          title: b.upstream ? `Fetch from '${b.upstream}' and fast-forward '${b.name}' if possible.` : 'Configure a tracked branch to enable Update.' },
      { label: 'Push…', run: cb('push'), off: b.remote },
      { label: 'Force Push (with lease)…', run: cb('forcePush'), off: !b.current || b.remote },
      { label: 'Fetch', run: cb('fetch') },
      '-',
      { label: 'Rename…', run: cb('rename'), off: b.remote },
      { label: 'Delete', run: cb('delete'), off: b.current }
    ]);
  }
  function tagMenu(e: MenuPosition, t: string) {
    const cb = (a: string) => () => post({ type: 'tagAction', action: a, name: t });
    menu(e, [{ label: 'Checkout', run: cb('checkout') }, { label: 'Push', run: cb('push') }, '-', { label: 'Delete', run: cb('delete') }]);
  }

  // ----- commit rows -----
  function maxLanes(commits: ViewCommit[]) { let m = 1; for (const c of commits) m = Math.max(m, c.graph.width); return Math.min(m, 14); }
  function renderRows(S: LogState) {
    const top = el.rows.scrollTop;
    // many lanes are squeezed so the graph never takes more than ~120px from the subject
    const lanes = maxLanes(S.commits), LW = Math.max(6, Math.min(LANE_W, (120 - 8) / lanes));
    const W = Math.ceil(lanes * LW + 8);
    el.logHead.replaceChildren(h('div', { style: `width:${W}px;flex:none`, text: '' }), h('div', { class: 'hs', text: S.filtered ? 'Subject (filtered — graph hidden)' : 'Subject' }), h('div', { class: 'au', text: 'Author' }), h('div', { class: 'dt', text: 'Date' }));
    const sel = new Set(selected);
    const kids = S.commits.map((c, i) => {
      const g = c.graph;
      const svg = s('svg', { class: 'g', width: W, height: RH, viewBox: `0 0 ${W} ${RH}` });
      for (const ed of g.edges) {
        const x1 = ed.x1 * LW + 8, x2 = ed.x2 * LW + 8, y1 = ed.y1 * RH, y2 = ed.y2 * RH;
        const my = (y1 + y2) / 2;
        const d = x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${my} ${x2} ${my} ${x2} ${y2}`;
        svg.append(s('path', { d, stroke: COLORS[ed.color % COLORS.length], 'stroke-width': 2, fill: 'none', 'stroke-linecap': 'round' }));
      }
      const cx = g.col * LW + 8;
      const isHead = c.hash === S.current.hash;
      svg.append(s('circle', { cx, cy: RH / 2, r: isHead ? 5.5 : 4, fill: isHead ? 'var(--vscode-panel-background, #1e1e1e)' : COLORS[g.color % COLORS.length], stroke: COLORS[g.color % COLORS.length], 'stroke-width': isHead ? 2.5 : 0 }));
      const refs = rowRefs(c.refs);
      const maxB = app.classList.contains('narrow') ? 1 : 2;
      const badges = refs.slice(0, maxB).map(r => h('span', { class: 'badge ' + r.type, title: r.title, style: `border-color:currentColor` }, r.type === 'tag' ? '🏷 ' + r.name : r.name));
      if (refs.length > maxB) badges.push(h('span', { class: 'badge more-refs', title: refs.slice(maxB).map(r => r.title).join('\n') }, '+' + (refs.length - maxB)));
      return h('div', { class: 'row' + (sel.has(c.hash) ? ' sel' : '') + (c.parents.length > 1 ? ' merge' : ''), 'data-i': i, 'data-h': c.hash, title: `${c.subject}\n${c.author} · ${fmtDate(c.date)} · ${c.hash.slice(0, 8)}`,
        onmousedown: (e) => onRowDown(e, c), oncontextmenu: (e) => { e.preventDefault(); if (!selected.includes(c.hash)) select([c.hash]); commitMenu(e); } },
        svg, h('div', { class: 'subj', title: c.subject }, ...badges, h('span', { class: 'st-txt' }, c.subject)), h('div', { class: 'au', title: c.email }, c.author), h('div', { class: 'dt', title: fmtDate(c.date) }, shortDate(c.date)), h('div', { class: 'rel' }, relDate(c.date)));
    });
    if (S.hasMore) kids.push(h('div', { class: 'more' }, h('button', { class: 'secondary', onclick: () => post({ type: 'loadMore' }) }, 'Load more commits')));
    if (!S.commits.length && !S.filterError) {
      let message = S.filtered ? 'No commits match the current filters.' : 'No commits to show.';
      if (S.missingBranch) message = 'A compared branch is no longer available.';
      else if (S.filter.comparison) {
        const { names: [base, tip], counts: [baseCount, tipCount] } = S.filter.comparison;
        if (!tipCount && baseCount) message = `Every commit in ${tip} is already in ${base}.`;
        else if (!tipCount) message = 'Both branches point to the same commit.';
      }
      kids.push(h('div', { class: 'empty' }, message));
    }
    el.rows.replaceChildren(...kids);
    el.rows.scrollTop = top;
  }
  /** refs for a log row: origin/x next to local x (and origin/HEAD) fold into the local badge's tooltip */
  function rowRefs(refs: ViewCommit['refs']) {
    const local = new Map(refs.filter(r => r.type === 'head' || r.type === 'local').map(r => [r.name, [r.name]]));
    const out = [];
    for (const r of refs) {
      const short = r.type === 'remote' ? r.name.slice(r.name.indexOf('/') + 1) : null;
      if (short && local.has(short)) { local.get(short)!.push(r.name); continue; }
      if (short === 'HEAD' && refs.length > 1) continue;
      out.push(r);
    }
    return out.map(r => {
      const names = local.get(r.name);
      const title = names && r.type !== 'remote' && r.type !== 'tag'
        ? names.join('\n') + (names.length > 1 ? '\n(in sync with remote)' : '') : r.name;
      return { ...r, title };
    });
  }
  function relDate(t: number) {
    const s = Math.max(0, Date.now() / 1000 - t);
    if (s < 3600) return Math.max(1, Math.round(s / 60)) + 'm';
    if (s < 86400) return Math.round(s / 3600) + 'h';
    if (s < 86400 * 30) return Math.round(s / 86400) + 'd';
    if (s < 86400 * 365) return Math.round(s / (86400 * 30)) + 'mo';
    return Math.round(s / (86400 * 365)) + 'y';
  }
  // log rows: "Today 17:13", "09/10 18:59" this year, full date otherwise (details keep the full date)
  function shortDate(t: number) {
    const d = new Date(t * 1000), now = new Date(), p = (n: number) => String(n).padStart(2, '0'), hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
    if (d.toDateString() === now.toDateString()) return 'Today ' + hm;
    if (d.toDateString() === new Date(now.getTime() - 86400000).toDateString()) return 'Yesterday ' + hm;
    return d.getFullYear() === now.getFullYear() ? `${p(d.getDate())}/${p(d.getMonth() + 1)} ${hm}` : `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
  }
  function fmtDate(t: number) {
    const d = new Date(t * 1000), p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function onRowsScroll() {
    if (logState?.hasMore && el.rows.scrollTop + el.rows.clientHeight > el.rows.scrollHeight - 200 && Date.now() - lastRowsScroll > 800) { lastRowsScroll = Date.now(); post({ type: 'loadMore' }); }
  }
  const idxOf = (hash: string) => logState?.commits.findIndex(c => c.hash === hash) ?? -1;
  function onRowDown(e: MouseEvent, c: ViewCommit) {
    const S = logState;
    if (!S) return;
    if (e.button !== 0) return;
    el.rows.focus();
    if (e.shiftKey && anchor) {
      const a = idxOf(anchor), b = idxOf(c.hash);
      select(S.commits.slice(Math.min(a, b), Math.max(a, b) + 1).map(x => x.hash));
    } else if (e.metaKey || e.ctrlKey) {
      anchor = c.hash;
      select(selected.includes(c.hash) ? selected.filter(x => x !== c.hash) : [...selected, c.hash]);
    } else { anchor = c.hash; select([c.hash]); }
  }
  function select(hashes: string[], scroll = false) {
    const S = logState;
    if (!S) return;
    const order = new Map(S.commits.map((c, i) => [c.hash, i]));
    selected = hashes.slice().sort((a, b) => order.get(a)! - order.get(b)!);
    el.rows.querySelectorAll<HTMLElement>('.row').forEach(r => r.classList.toggle('sel', selected.includes(r.dataset.h || '')));
    if (scroll && selected[0]) { const r = el.rows.querySelector<HTMLElement>(`.row[data-h="${selected[0]}"]`); if (r) r.scrollIntoView({ block: 'center' }); }
    selFile = null;
    layout();
    details = null;
    renderDetails();
    el.details.scrollTop = 0;
    detailRequest++;
    if (selected.length) post({ type: 'select', id: detailRequest, hashes: selected, root: S.repos[S.repo].root });
  }
  function commit(hash: string) { return logState?.commits.find(c => c.hash === hash); }
  function goParent() { const c = commit(selected[0]); if (!c || !c.parents[0]) return; const p = c.parents[0]; if (commit(p)) { anchor = p; select([p], true); } }
  function goChild() {
    const S = logState;
    if (!S) return;
    const i = idxOf(selected[0]); if (i < 0) return;
    for (let k = i - 1; k >= 0; k--) if (S.commits[k].parents.includes(selected[0])) { anchor = S.commits[k].hash; select([anchor], true); return; }
  }
  function onRowsKey(e: KeyboardEvent) {
    const S = logState;
    if (!S?.commits.length) return;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = idxOf(selected[selected.length - 1] || selected[0]);
      const n = clamp(i + (e.key === 'ArrowDown' ? 1 : -1), 0, S.commits.length - 1);
      const hsh = S.commits[n].hash;
      if (e.shiftKey && anchor) { const a = idxOf(anchor); select(S.commits.slice(Math.min(a, n), Math.max(a, n) + 1).map(x => x.hash)); }
      else { anchor = hsh; select([hsh]); }
      const r = el.rows.querySelector<HTMLElement>(`.row[data-h="${hsh}"]`); if (r) r.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowRight') { e.preventDefault(); goParent(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); goChild(); }
    else if (e.key === 'F2') { e.preventDefault(); act('editMessage'); }
    else if (mod && e.altKey && e.shiftKey && e.code === 'KeyC') { e.preventDefault(); act('copyHash'); }
    else if (mod && e.altKey && e.code === 'KeyN') { e.preventDefault(); act('newBranch'); }
    else if (mod && e.code === 'KeyA') { e.preventDefault(); select(S.commits.map(c => c.hash)); }
  }

  function act(action: string) { if (!selected.length) return; post({ type: 'commitAction', action, hashes: selected }); }

  function commitMenu(e: MenuPosition) {
    const S = logState;
    if (!S) return;
    const rows = selected.map(commit).filter(c => !!c);
    if (!rows.length) return;
    const one = rows.length === 1, r = rows[0];
    const allHead = rows.every(x => x.inHead), noMerge = rows.every(x => x.parents.length < 2);
    const isHead = one && r.hash === S.current.hash;
    const parentInHead = one && r.parents[0] && (commit(r.parents[0])?.inHead ?? true);
    const A = (a: string) => () => act(a);
    menu(e, [
      { label: 'Copy Revision Number', k: '⌥⇧⌘C', run: A('copyHash') },
      { label: 'Create Patch…', run: A('patch') },
      { label: 'Cherry-Pick', icon: '🍒', run: A('cherryPick'), off: rows.every(x => x.inHead) },
      '-',
      { label: 'Checkout Revision', run: A('checkout'), off: !one },
      { label: 'Show Repository at Revision', run: A('showRepo'), off: !one },
      { label: 'Compare with Local', run: A('compareLocal'), off: !one },
      { label: 'Self-Review with AI', run: A('aiReview'), off: !one },
      '-',
      { label: 'Reset Current Branch to Here…', icon: '↩', run: A('reset'), off: !one },
      { label: 'Revert Commit', run: A('revert'), off: !allHead },
      { label: 'Undo Commit…', run: A('undo'), off: !isHead },
      '-',
      { label: 'Edit Commit Message…', k: 'F2', run: A('editMessage'), off: !(one && r.inHead && noMerge) },
      { label: 'Fixup…', run: A('fixup'), off: !(one && r.inHead && noMerge && r.parents.length === 1 && parentInHead) },
      { label: 'Squash Into…', run: A('squashInto'), off: !(one && r.inHead && noMerge && r.parents.length === 1 && parentInHead) },
      { label: 'Drop Commits', run: A('drop'), off: !(allHead && noMerge) },
      { label: 'Squash Commits…', run: A('squash'), off: !(rows.length > 1 && allHead && noMerge) },
      { label: 'Interactively Rebase from Here…', run: A('rebaseFrom'), off: !(one && r.inHead) },
      { label: 'Push All up to Here…', run: A('pushUpTo'), off: !(one && r.inHead && !r.pushed) },
      '-',
      { label: 'New Branch…', k: '⌥⌘N', run: A('newBranch'), off: !one },
      { label: 'New Tag…', run: A('newTag'), off: !one },
      '-',
      { label: 'Go to Child Commit', k: '←', run: goChild, off: !one },
      { label: 'Go to Parent Commit', k: '→', run: goParent, off: !one || !r.parents[0] }
    ]);
  }

  // ----- details -----
  function fileRow(f: DetailFile, onOpen: (file: DetailFile) => void, depth: number | undefined, showRange: boolean) {
    const sourceHash = f.hash || (details && 'hash' in details ? details.hash : undefined);
    const i = f.path.lastIndexOf('/');
    const name = i < 0 ? f.path : f.path.slice(i + 1), dir = i < 0 ? '' : f.path.slice(0, i);
    return h('div', { class: 'file' + (selFile === f ? ' sel' : ''), style: depth !== undefined ? `padding-left:${4 + depth * 14}px` : undefined, title: f.path + (f.oldPath ? ` (from ${f.oldPath})` : ''), onclick: (e) => { selFile = f; el.details.querySelectorAll<HTMLElement>('.file').forEach(x => x.classList.remove('sel')); e.currentTarget.classList.add('sel'); onOpen(f); } },
      h('span', { class: 'st st-' + f.status }, f.status), fileChip(f.path), h('span', { class: 'fn' }, name), dir && depth === undefined ? h('span', { class: 'dir' }, dir) : null,
      showRange && f.hash ? h('span', { class: 'range-end', title: f.parent + ' → ' + f.hash }, f.hash.slice(0, 8)) : null,
      f.exists && sourceHash ? h('span', { class: 'spacer' }) : null,
      f.exists && sourceHash ? h('button', { class: 'src', title: 'Open file at the lines changed in this commit', onclick: (e) => { e.stopPropagation(); post({ type: 'openSource', hash: sourceHash, file: f }); } }, '↗') : null);
  }
  /** Directory tree of files; single-child directory chains are compacted (a/b/c) like JetBrains. */
  function buildTree<F extends { path: string }>(files: F[]) {
    const root: FileTreeNode<F> = { dirs: new Map(), files: [] };
    for (const f of files) {
      const parts = f.path.split('/'); parts.pop();
      let n = root;
      for (const p of parts) { if (!n.dirs.has(p)) n.dirs.set(p, { dirs: new Map(), files: [] }); n = n.dirs.get(p)!; }
      n.files.push(f);
    }
    const compact = (name: string, n: FileTreeNode<F>) => {
      while (n.dirs.size === 1 && !n.files.length) { const [k, v] = [...n.dirs][0]; name += '/' + k; n = v; }
      return { name, n };
    };
    const count = (n: FileTreeNode<F>): number => n.files.length + [...n.dirs.values()].reduce((a, d) => a + count(d), 0);
    return { root, compact, count };
  }
  /** opts: row(file, depth), rerender(), ns (key prefix for collapsed dirs), indent (px), dirActs(files) */
  function fileTree<F extends { path: string }>(files: F[], opts: FileTreeOptions<F>) {
    const { root, compact, count } = buildTree(files);
    const all = (n: FileTreeNode<F>): F[] => [...n.files, ...[...n.dirs.values()].flatMap(all)];
    const out: HTMLElement[] = [], indent = opts.indent || 4;
    const walk = (n: FileTreeNode<F>, depth: number, prefix: string) => {
      for (const [k, v] of [...n.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
        const c = compact(k, v), key = prefix + c.name;
        const collapsed = opts.closedDirs || ui.treeClosed;
        const stateKey = (opts.ns || '') + key;
        const closed = !!collapsed[stateKey];
        out.push(h(opts.folderButtons ? 'button' : 'div', { class: 'file dirrow', style: `padding-left:${indent + depth * 14}px`, title: key,
          'aria-expanded': opts.folderButtons ? String(!closed) : undefined,
          onclick: () => { collapsed[stateKey] = !closed; opts.rerender(key); } },
          h('span', { class: 'tw' }, closed ? '▸' : '▾'), h('span', { class: 'folder' }, '📁'), h('span', { class: 'fn' }, c.name), h('span', { class: 'dir' }, String(count(c.n))),
          opts.dirActs ? h('div', { class: 'spacer' }) : null, opts.dirActs ? h('span', { class: 'acts' }, opts.dirActs(all(c.n))) : null));
        if (!closed) walk(c.n, depth + 1, key + '/');
      }
      for (const f of n.files.slice().sort((a, b) => a.path.localeCompare(b.path))) out.push(opts.row(f, depth));
    };
    walk(root, 0, '');
    return out;
  }
  function setFileView(v: TreeLayout) { ui.fileView = v; save(); renderDetails(); }
  function commitMessage(message: ViewMessage, c: ViewCommit | undefined, multiple = false) {
    if (!c) return h('section', { class: 'commit-message' }, message.body);
    const [subject, ...rest] = message.body.split('\n');
    const body = rest.join('\n').trim();
    const long = !multiple && (body.split('\n').length > 6 || body.length > 600);
    const refs = c.refs.map(r => h('span', { class: 'badge ' + r.type, title: r.name, style: 'border-color:currentColor' }, r.type === 'tag' ? '🏷 ' + r.name : r.name));
    return h('section', { class: 'commit-message' },
      h('div', { class: 'subject' }, subject),
      refs.length ? h('div', { class: 'refs' }, refs) : null,
      h('div', { class: 'meta' }, h('span', { class: 'hash', title: 'Copy revision number', onclick: () => post({ type: 'commitAction', hashes: [message.hash], action: 'copyHash' }) }, message.hash.slice(0, 10)),
        ' · ', h('span', { title: c.email }, c.author), ' · ', fmtDate(c.date) + (message.committer && message.committer !== c.author ? ` · committed by ${message.committer}` : '')),
      body ? h('div', { class: 'body' + (long && !ui.bodyOpen ? ' folded' : '') }, body) : null,
      long ? h('button', { class: 'link more-body', onclick: () => { ui.bodyOpen = !ui.bodyOpen; renderDetails(); } }, ui.bodyOpen ? 'Show less' : `Show more (${body.split('\n').length} lines)`) : null
    );
  }
  function renderDetails() {
    const S = logState;
    if (!S) return;
    const root = S.repos[S.repo].root;
    if (!details || 'error' in details) {
      put(el.details, h('div', { class: 'empty' }, details?.error || (selected.length ? 'Loading…' : 'Select a commit to see details')));
      return;
    }
    const { files, messages, hash } = details;
    const showRange = files.some(f => f.hash !== files[0].hash);
    const row = (f: DetailFile, depth?: number) => fileRow(f, openF, depth, showRange);
    const commits = new Map(S.commits.map(c => [c.hash, c]));
    put(el.details,
      h('button', { class: 'd-close', title: 'Close details', onclick: () => { anchor = null; select([]); } }, '✕'),
      messages ? h('div', { class: 'subject' }, messages.length + ' commits selected') : commitMessage(details, commits.get(details.hash)),
      h('div', { class: 'files-h' }, h('span', null, `${details.files.length} file${details.files.length === 1 ? '' : 's'} changed`), h('div', { class: 'spacer' }),
        h('div', { class: 'seg' },
          h('button', { class: ui.fileView === 'list' ? 'on' : '', title: 'Show as list', onclick: () => setFileView('list') }, '☰ List'),
          h('button', { class: ui.fileView === 'tree' ? 'on' : '', title: 'Group by directory', onclick: () => setFileView('tree') }, '🗂 Tree'))),
      ui.fileView === 'tree' ? fileTree(files, { row, rerender: renderDetails }) : files.map(f => row(f)),
      messages?.map(m => commitMessage(m, commits.get(m.hash), true))
    );
    function openF(f: DetailFile) {
      const revision = f.hash || hash;
      if (revision) post({ type: 'openCommitFile', root, hash: revision, parent: f.parent, file: f });
    }
  }

  // ----- commit tab -----
  // VS Code-style sections: Merge Changes / Staged Changes / Changes
  // building thousands of rows on every refresh makes the panel sluggish; render the rest on demand
  const MAX_ROWS = 300;
  function renderChanges() {
    const S = logState;
    if (!S) return;
    const st = S.status;
    const merge = st.filter(e => e.conflicted);
    const staged = st.filter(e => e.staged);
    const changes = st.filter(e => !e.conflicted && e.changed);
    const act = (icon: string, title: string, fn: () => void) => h('button', { class: 'act', title, onclick: (ev) => { ev.stopPropagation(); fn(); } }, icon);
    const tree = ui.chgView === 'tree';
    const section = (key: string, title: string, list: ViewEntry[], actions: HTMLElement[],
      row: (file: ViewEntry, depth?: number) => HTMLElement, dirActs?: FileTreeOptions<ViewEntry>['dirActs']) => {
      if (!list.length) return [];
      const closed = !!ui.collapsed['chg-' + key];
      return [h('div', { class: 'sec', onclick: () => { ui.collapsed['chg-' + key] = !closed; save(); renderChanges(); } },
          h('span', { class: 'tw' }, closed ? '▸' : '▾'), h('span', { class: 'sec-t' }, title), h('div', { class: 'spacer' }),
          h('span', { class: 'acts' }, actions), h('span', { class: 'badge-n' }, String(list.length))),
        ...(closed ? [] : tree
          ? fileTree(list.slice(0, ui.showAll[key] ? list.length : MAX_ROWS), { row, rerender: renderChanges, ns: 'chg-' + key + ':', indent: 18, dirActs })
          : list.slice(0, ui.showAll[key] ? list.length : MAX_ROWS).map(e => row(e))),
        ...(!closed && !ui.showAll[key] && list.length > MAX_ROWS ? [h('div', { class: 'file more-files' },
          h('button', { class: 'secondary', onclick: () => { ui.showAll[key] = true; renderChanges(); } }, `Show ${list.length - MAX_ROWS} more files…`))] : [])];
    };
    const row = (e: ViewEntry, kind: string, depth?: number) => {
      const letter = kind === 'merge' ? '!' : kind === 'staged' ? e.index : e.untracked ? 'U' : e.work;
      const cls = kind === 'merge' ? 'st-conf' : e.untracked && kind === 'changes' ? 'st-untracked' : 'st-' + letter;
      const i = e.path.lastIndexOf('/');
      const acts = kind === 'merge'
        ? [act('⎘', 'Open File', () => post({ type: 'openConflict', path: e.path })), act('⇄', 'Resolve in Merge Tool', () => post({ type: 'resolve', action: 'merge', paths: [e.path] })), act('+', 'Stage (mark as resolved)', () => post({ type: 'markResolved', entry: e }))]
        : kind === 'staged'
          ? [act('⎘', 'Open File', () => post({ type: 'openConflict', path: e.path })), act('−', 'Unstage Changes', () => post({ type: 'unstage', entries: [e] }))]
          : [act('⎘', 'Open File', () => post({ type: 'openConflict', path: e.path })), act('↩', 'Discard Changes', () => post({ type: 'discard', entries: [e] })), act('+', 'Stage Changes', () => post({ type: 'stage', entries: [e] }))];
      const key = kind + ':' + e.path;
      const pick = (ev: ViewEvent<MouseEvent, HTMLElement>) => { selChg = key; el.changes.querySelectorAll<HTMLElement>('.file.sel').forEach(x => x.classList.remove('sel')); ev.currentTarget.classList.add('sel'); };
      return h('div', { class: 'file chg' + (e.work === 'D' && kind === 'changes' || e.index === 'D' && kind === 'staged' ? ' deleted' : '') + (selChg === key ? ' sel' : ''), title: e.path + (e.oldPath ? ` ← ${e.oldPath}` : ''),
        style: depth !== undefined ? `padding-left:${22 + depth * 14}px` : undefined,
        onclick: (ev) => { pick(ev); if (kind === 'merge') post({ type: 'resolve', action: 'merge', paths: [e.path] }); else post({ type: 'openChange', entry: e, staged: kind === 'staged' }); },
        oncontextmenu: (ev) => { ev.preventDefault(); pick(ev); changeMenu(ev, e, kind); } },
        fileChip(e.path), h('span', { class: 'fn' }, i < 0 ? e.path : e.path.slice(i + 1)), i >= 0 && depth === undefined ? h('span', { class: 'dir' }, e.path.slice(0, i)) : null,
        h('div', { class: 'spacer' }), h('span', { class: 'acts' }, acts), h('span', { class: 'st ' + cls }, letter));
    };
    const kids = [
      ...section('merge', 'Merge Changes', merge, [act('⇄', 'Resolve Conflicts…', showConflicts)], (e, d) => row(e, 'merge', d)),
      ...section('staged', 'Staged Changes', staged, [act('−', 'Unstage All Changes', () => post({ type: 'unstage', entries: staged }))], (e, d) => row(e, 'staged', d),
        (fs) => [act('−', 'Unstage Folder', () => post({ type: 'unstage', entries: fs }))]),
      ...section('changes', 'Changes', changes, [
        act('↩', 'Discard All Changes', () => post({ type: 'discard', entries: changes })),
        act('+', 'Stage All Changes', () => post({ type: 'stage', entries: changes }))], (e, d) => row(e, 'changes', d),
        (fs) => [act('↩', 'Discard Folder Changes', () => post({ type: 'discard', entries: fs })),
          act('+', 'Stage Folder', () => post({ type: 'stage', entries: fs }))])
    ];
    // List / Tree switch lives in the first section header (no extra row)
    if (kids.length) kids[0].querySelector<HTMLElement>('.acts')!.before(h('div', { class: 'seg chg-view', onclick: (ev) => ev.stopPropagation() },
      h('button', { class: tree ? '' : 'on', title: 'View as list', onclick: () => setChgView('list') }, '☰'),
      h('button', { class: tree ? 'on' : '', title: 'View as tree', onclick: () => setChgView('tree') }, '🗂')));
    el.changes.replaceChildren(...(kids.length ? kids : [h('div', { class: 'empty' }, 'No local changes.')]));
    updateCommitButtons();
  }
  function setChgView(v: TreeLayout) { ui.chgView = v; save(); renderChanges(); }
  function changeMenu(e: MenuPosition, en: ViewEntry, kind: string) {
    if (kind === 'merge') return menu(e, [
      { label: 'Resolve Conflicts…', run: () => post({ type: 'resolve', action: 'merge', paths: [en.path] }) },
      { label: 'Accept Yours', run: () => post({ type: 'resolve', action: 'ours', paths: [en.path] }) },
      { label: 'Accept Theirs', run: () => post({ type: 'resolve', action: 'theirs', paths: [en.path] }) },
      '-',
      { label: 'Stage (Mark as Resolved)', run: () => post({ type: 'markResolved', entry: en }) },
      { label: 'Open File', run: () => post({ type: 'openConflict', path: en.path }) }
    ]);
    if (kind === 'staged') return menu(e, [
      { label: 'Open Changes', run: () => post({ type: 'openChange', entry: en, staged: true }) },
      { label: 'Open File', run: () => post({ type: 'openConflict', path: en.path }) },
      '-',
      { label: 'Unstage Changes', run: () => post({ type: 'unstage', entries: [en] }) }
    ]);
    menu(e, [
      { label: 'Open Changes', run: () => post({ type: 'openChange', entry: en, staged: false }) },
      { label: 'Open File', run: () => post({ type: 'openConflict', path: en.path }) },
      '-',
      { label: 'Stage Changes', run: () => post({ type: 'stage', entries: [en] }) },
      { label: 'Discard Changes…', run: () => post({ type: 'discard', entries: [en] }) }
    ]);
  }
  function updateCommitButtons() {
    const S = active;
    if (!S) return;
    const n = S.status.filter(e => e.staged).length;
    const any = S.status.some(e => e.changed && !e.conflicted);
    // like VS Code: with nothing staged, Commit offers to stage everything first
    const ok = (n > 0 || (!REVIEW && any)) && !!ui.message.trim() || ui.amend;
    if (REVIEW) {
      el.reviewAmend.checked = ui.amend;
      el.reviewPush.disabled = !ok || S.status.some(e => e.conflicted);
      el.reviewAmend.disabled = !S.current.hash;
    }
    el.btnCommit.disabled = !ok || (REVIEW && S.status.some(e => e.conflicted)); el.btnMore.disabled = !ok && !ui.amend && !S.status.length;
    if (!el.gen.classList.contains('busy')) {
      el.gen.disabled = n === 0 && !any;
      el.gen.title = n ? 'Generate commit message from staged changes' : 'Generate commit message from all changes';
    }
    el.btnCommit.textContent = ui.amend ? '✓ Amend Commit' : '✓ Commit' + (n ? ` (${n})` : '');
    el.amendChip.classList.toggle('hidden', !ui.amend);
    el.msg.placeholder = ui.amend ? 'Message for the amended commit' : REVIEW
      ? 'Message (' + (navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+') + 'Enter to commit)' : `Message (${navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+'}Enter to commit on "${S.current.name}")`;
  }
  function doCommit(push: boolean) {
    const S = active;
    if (!S) return;
    review?.setBusy(true);
    const amend = ui.amend;
    if (!REVIEW) setAmend(false);
    post({ type: 'commit', root: S.repos[S.repo].root, head: S.current, revision: ++draftRevision, message: el.msg.value, amend, push });
  }
  function setAmend(on: boolean) {
    if (ui.amend !== on) draftRevision++;
    ui.amend = on;
    if (on && !el.msg.value.trim()) post({ type: 'amendMessage' });
    updateCommitButtons();
  }
  function commitMore() {
    const r = el.btnMore.getBoundingClientRect();
    const ok = !el.btnCommit.disabled;
    menu({ clientX: r.right, clientY: r.top }, [
      { label: ui.amend ? 'Amend Commit' : 'Commit', run: () => doCommit(false), off: !ok },
      { label: ui.amend ? 'Amend Commit and Push…' : 'Commit and Push…', run: () => doCommit(true), off: !ok },
      '-',
      { label: (ui.amend ? '✓ ' : '') + 'Amend Last Commit', run: () => setAmend(!ui.amend) }
    ], true);
  }
  el.msg.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !el.btnCommit.disabled) { e.preventDefault(); doCommit(false); } });

  // ---------- context menu ----------
  let curMenu: HTMLDivElement | null = null;
  function closeMenu() { if (curMenu) { curMenu.remove(); curMenu = null; } }
  function menu(e: MenuPosition, items: MenuItem[], above = false) {
    closeMenu();
    const origin = (e.currentTarget as HTMLElement | null)?.closest<HTMLElement>('.b-item, .review-name, .file, button') || document.activeElement as HTMLElement | null;
    const m = h('div', { class: 'menu', role: 'menu', tabindex: '-1' }, items.map(it => it === '-' ? h('div', { class: 'msep', role: 'separator' }) :
      h('div', { class: 'mi' + (it.off ? ' off' : ''), role: 'menuitem', tabindex: '-1', 'aria-disabled': String(!!it.off), title: it.title, onclick: () => { if (it.off) return; closeMenu(); it.run(); } }, h('span', null, (it.icon ? it.icon + ' ' : '') + it.label), it.k ? h('span', { class: 'k' }, it.k) : null)));
    document.body.append(m);
    const r = m.getBoundingClientRect();
    m.style.left = Math.max(0, Math.min(above ? e.clientX - r.width : e.clientX, innerWidth - r.width - 4)) + 'px';
    m.style.top = Math.max(0, above ? e.clientY - r.height - 2 : Math.min(e.clientY, innerHeight - r.height - 4)) + 'px';
    curMenu = m;
    const options = [...m.querySelectorAll<HTMLElement>('.mi:not(.off)')];
    m.addEventListener('keydown', ev => {
      const index = options.findIndex(option => option === document.activeElement);
      const last = options.length - 1;
      switch (ev.key) {
        case 'ArrowDown': options[index === last ? 0 : index + 1]?.focus(); break;
        case 'ArrowUp': options[index <= 0 ? last : index - 1]?.focus(); break;
        case 'Home': options[0]?.focus(); break;
        case 'End': options[last]?.focus(); break;
        case 'Enter': case ' ': options[index]?.click(); break;
        case 'Escape': case 'Tab': closeMenu(); origin?.focus?.(); break;
        default: return;
      }
      ev.preventDefault();
      ev.stopPropagation();
    });
    m.focus({ preventScroll: true });
  }
  window.addEventListener('mousedown', (e) => { if (curMenu && !curMenu.contains(e.target as Node | null)) closeMenu(); });
  window.addEventListener('blur', closeMenu);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  window.addEventListener('contextmenu', (e) => { if (!(e.target as HTMLElement).closest('.row, .b-item, .file')) e.preventDefault(); });

  // ---------- conflicts dialog (live, follows state) ----------
  let conf: { ov: HTMLDivElement; sel: Set<string>; anchor: number | null } | null = null;
  function showConflicts() {
    if (conf) return;
    conf = { ov: h('div', { class: 'overlay' }), sel: new Set(), anchor: null };
    conf.ov.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeConflicts(); });
    document.body.append(conf.ov);
    renderConflicts();
  }
  function closeConflicts() { if (conf) { conf.ov.remove(); conf = null; } }
  function renderConflicts() {
    const S = active, dialog = conf;
    if (!dialog || !S) return;
    const list = S.conflicts;
    const have = new Set(list.map(c => c.path));
    dialog.sel = new Set([...dialog.sel].filter(p => have.has(p)));
    if (!dialog.sel.size && list.length) dialog.sel.add(list[0].path);
    const sel = () => list.filter(c => dialog.sel.has(c.path)).map(c => c.path);
    const send = (action: import('../lib/providerTypes').Resolution) => post({ type: 'resolve', action, paths: sel() });
    const L = S.labels || { ours: 'Yours', theirs: 'Theirs' };
    let content;
    if (!list.length) {
      const label = S.op ? { rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', merge: 'Merge', revert: 'Revert' }[S.op] : '';
      content = [h('div', { class: 'empty' }, 'All conflicts have been resolved.' + (S.op ? ` You can continue the ${label.toLowerCase()}.` : '')),
        h('div', { class: 'btns' }, h('button', { class: 'secondary', onclick: closeConflicts }, 'Close'),
          S.op ? h('button', { class: 'primary', onclick: () => { closeConflicts(); post({ type: 'op', action: 'continue' }); } }, `Continue ${label}`) : null)];
    } else {
      const rows = list.map((c, i) => h('tr', { class: dialog.sel.has(c.path) ? 'sel' : '', 'data-p': c.path,
        onmousedown: (e) => {
          if (e.shiftKey && dialog.anchor !== null) { const a = Math.min(dialog.anchor, i), b = Math.max(dialog.anchor, i); dialog.sel = new Set(list.slice(a, b + 1).map(x => x.path)); }
          else if (e.metaKey || e.ctrlKey) { dialog.anchor = i; if (dialog.sel.has(c.path)) dialog.sel.delete(c.path); else dialog.sel.add(c.path); }
          else { dialog.anchor = i; dialog.sel = new Set([c.path]); }
          renderConflicts();
        },
        ondblclick: () => post({ type: 'resolve', action: 'merge', paths: [c.path] }) },
        h('td', { class: 'nm', title: c.path }, h('span', { class: 'st st-conf' }, '!'), ' ', c.path.split('/').pop(), h('span', { class: 'dir' }, c.path.includes('/') ? '  ' + c.path.slice(0, c.path.lastIndexOf('/')) : '')),
        h('td', { class: 'sd sd-' + c.ours }, c.ours), h('td', { class: 'sd sd-' + c.theirs }, c.theirs)));
      const n = dialog.sel.size;
      content = [
        h('div', { class: 'conf-body' },
          h('div', { class: 'conf-table' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', { title: L.ours }, 'Yours'), h('th', { title: L.theirs }, 'Theirs'))),
            h('tbody', null, rows))),
          h('div', { class: 'conf-btns' },
            h('button', { class: 'secondary', disabled: !n, onclick: () => send('ours') }, 'Accept Yours'),
            h('button', { class: 'secondary', disabled: !n, onclick: () => send('theirs') }, 'Accept Theirs'),
            h('button', { class: 'primary', disabled: !n, onclick: () => send('merge') }, 'Merge…'))),
        h('div', { class: 'meta dim' }, `Yours: ${L.ours}  ·  Theirs: ${L.theirs}`),
        h('div', { class: 'btns' }, h('button', { class: 'secondary', onclick: closeConflicts }, 'Close'))];
    }
    dialog.ov.replaceChildren(h('div', { class: 'dialog conflicts', tabindex: '-1' }, h('h3', null, 'Conflicts'), ...content));
  }

  // ---------- modals ----------
  function showModal(m: HostDialog) {
    type ModalResults = import('../lib/providerTypes').ModalResults;
    type ModalValue = ModalResults[keyof ModalResults];
    const done = (value: ModalValue | null) => { ov.remove(); post({ type: 'modalResult', id: m.id, value }); };
    let body: HTMLElement[], getValue: () => ModalValue | undefined;
    let title: string | undefined, ok: string | undefined;
    if (m.kind === 'merge') {
      title = `Merge into ${m.data.current}`; ok = 'Merge';
      const opts: import('../lib/git').MergeOptions = { mode: 'default', noCommit: false, noVerify: false, unrelated: false };
      const names = m.data.names;
      const sel = h('select', { class: 'grow' }, names.map(n => h('option', { value: n, selected: n === m.data.branch }, n)));
      const msg = h('textarea', { class: 'hidden', placeholder: 'Commit message (-m)', style: 'min-height:70px' });
      const chk = (key: 'noCommit' | 'noVerify' | 'unrelated', label: string, title: string) => h('label', { class: 'opt', title }, h('input', { type: 'checkbox', onchange: (e) => { opts[key] = e.target.checked; } }), ' ' + label);
      const mode = h('select', { onchange: (e) => { opts.mode = e.target.value as typeof opts.mode; } },
        [['default', 'Fast-forward if possible'], ['no-ff', '--no-ff  Always create a merge commit'], ['ff-only', '--ff-only  Fast-forward only'], ['squash', '--squash  Squash commits']]
          .map(([v, t]) => h('option', { value: v }, t)));
      const msgChk = h('label', { class: 'opt' }, h('input', { type: 'checkbox', onchange: (e) => { msg.classList.toggle('hidden', !e.target.checked); if (e.target.checked) msg.focus(); } }), ' -m  Commit message');
      body = [
        h('div', { class: 'row2' }, h('span', { class: 'lbl' }, 'Branch'), sel),
        h('div', { class: 'row2' }, h('span', { class: 'lbl' }, 'Strategy'), mode),
        h('div', { class: 'opts' }, chk('noCommit', '--no-commit', 'Stop before creating the merge commit'), chk('noVerify', '--no-verify', 'Bypass pre-merge and commit-msg hooks'),
          chk('unrelated', '--allow-unrelated-histories', 'Allow merging histories with no common ancestor'), msgChk),
        msg];
      getValue = () => ({ branch: sel.value, ...opts, message: msg.classList.contains('hidden') ? '' : msg.value });
      setTimeout(() => sel.focus(), 0);
    } else if (m.kind === 'share') {
      // JetBrains "Share Project on GitHub" dialog
      title = 'Share Project on GitHub'; ok = 'Share';
      const name = h('input', { type: 'text', class: 'grow', value: m.data.name, spellcheck: false });
      const owner = h('select', { class: 'grow' }, m.data.owners.map(o => h('option', { value: o }, o)));
      const priv = h('input', { type: 'checkbox', checked: true });
      const remote = h('input', { type: 'text', class: 'grow', value: m.data.remote, spellcheck: false });
      const desc = h('textarea', { placeholder: 'Optional', style: 'min-height:60px; font-family: inherit' });
      const err = h('div', { class: 'meta err' });
      const check = () => {
        const n = name.value.trim(), r = remote.value.trim();
        const msg = !n ? 'Repository name is required.' : !/^[A-Za-z0-9._-]+$/.test(n) ? 'Use only letters, digits, “-”, “_” and “.”.'
          : !r ? 'Remote name is required.' : (m.data.remotes || []).includes(r) ? `Remote '${r}' already exists.` : '';
        err.textContent = msg; okBtn.disabled = !!msg;
      };
      name.oninput = check; remote.oninput = check;
      const vis = h('span', { class: 'dim' });
      const showVis = () => { vis.textContent = priv.checked ? 'Only you and people you invite can see it' : 'Anyone on the internet can see it'; };
      priv.onchange = showVis; showVis();
      body = [
        h('div', { class: 'row2' }, h('span', { class: 'lbl' }, 'Share by'), owner),
        h('div', { class: 'row2' }, h('span', { class: 'lbl' }, 'Repository'), name),
        h('div', { class: 'row2' }, h('span', { class: 'lbl' }, ''), h('label', { class: 'opt plain' }, priv, ' Private'), vis),
        h('div', { class: 'row2' }, h('span', { class: 'lbl' }, 'Remote'), remote),
        h('div', { class: 'row2 top' }, h('span', { class: 'lbl' }, 'Description'), desc),
        err];
      getValue = () => okBtn.disabled ? undefined : ({ owner: owner.value, name: name.value.trim(), isPrivate: priv.checked, remote: remote.value.trim(), description: desc.value.trim() });
      setTimeout(() => { check(); name.focus(); name.select(); }, 0);
    } else if (m.kind === 'text') {
      title = m.data.title; ok = m.data.ok;
      const ta = h('textarea', { value: m.data.value });
      body = [ta]; getValue = () => ({ message: ta.value });
      setTimeout(() => ta.focus(), 0);
    } else {
      const entries = m.data.entries.map(x => ({ ...x }));
      const list = h('div', { class: 'rb-list' });
      const draw = () => {
        list.replaceChildren(...entries.map((en, i) => h('div', { class: 'rb ' + en.action },
          h('select', { onchange: (e) => { en.action = e.target.value as typeof en.action; draw(); } }, ['pick', 'squash', 'fixup', 'drop'].map(a => h('option', { value: a, selected: a === en.action }, a))),
          h('span', { class: 'hash' }, en.hash.slice(0, 8)), h('span', { class: 's', title: en.subject }, en.subject),
          h('button', { title: 'Move newer', disabled: i === 0, onclick: () => { [entries[i - 1], entries[i]] = [entries[i], entries[i - 1]]; draw(); } }, '↑'),
          h('button', { title: 'Move older', disabled: i === entries.length - 1, onclick: () => { [entries[i + 1], entries[i]] = [entries[i], entries[i + 1]]; draw(); } }, '↓'))));
      };
      draw();
      body = [h('div', { class: 'meta dim' }, 'Newest first. Squash/fixup melds a commit into the one below it (older).'), list];
      getValue = () => ({ entries: entries.map(({ hash, action }) => ({ hash, action })) });
    }
    const submit = () => { const v = getValue(); if (v !== undefined) done(v); };
    const okBtn = h('button', { class: 'primary', onclick: submit }, ok || 'Start Rebase');
    const ov = h('div', { class: 'overlay' }, h('div', { class: 'dialog' },
      h('h3', null, title || 'Interactively Rebase'), ...body,
      h('div', { class: 'btns' }, h('button', { class: 'secondary', onclick: () => done(null) }, 'Cancel'), okBtn)));
    ov.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') done(null);
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || (m.kind === 'share' && (e.target as HTMLElement).tagName === 'INPUT'))) submit();
    });
    document.body.append(ov);
  }
})();
