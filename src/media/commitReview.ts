/* exported createCommitReview */
'use strict';

interface ReviewOptions extends ViewHelpers {
  menu: Menu;
  changes: HTMLElement;
  ui: PanelUI;
  save: () => void;
  buildTree: (entries: ViewEntry[]) => {
    root: FileTreeNode<ViewEntry>;
    compact: (name: string, n: FileTreeNode<ViewEntry>) => { name: string; n: FileTreeNode<ViewEntry> };
  };
}
interface ReviewRow {
  entry: ViewEntry;
  staged: boolean;
  key: string;
  button: HTMLButtonElement;
}
function createCommitReview({ h, post, menu, changes, ui, save, buildTree }: ReviewOptions) {
  const icon = (name: string) => h('span', { class: 'codicon codicon-' + name, 'aria-hidden': 'true' });
  const button = (name: string, label: string, onclick: () => void) => h('button', { class: 'review-tool', title: label, 'aria-label': label, onclick }, icon(name));
  const filter = h('input', { type: 'search', placeholder: 'Filter files', 'aria-label': 'Filter changed files' });
  const matchInfo = h('div', { class: 'review-results', role: 'status' });
  const files = h('div', { class: 'review-files' });
  const layout = button('list-tree', 'View as Tree', () => {
    ui.reviewView = ui.reviewView === 'tree' ? 'list' : 'tree';
    save();
    drawFiles();
  });
  const tools = h('div', { class: 'review-tools' },
    h('div', { class: 'review-filter' }, icon('filter'), filter),
    button('target', 'Select Active File', () => post({ type: 'revealActiveFile' })),
    layout,
    button('expand-all', 'Expand All', () => { closed().clear(); drawFiles(); }),
    button('collapse-all', 'Collapse All', () => {
      for (const [label] of groups) closed().add(label);
      drawFiles();
    }));
  changes.replaceChildren(tools, matchInfo, files);

  const title = h('strong');
  const subtitle = h('span', { class: 'dim' });
  const progress = h('span', { role: 'status' });
  const actions = h('div', { class: 'review-actions' });
  const body = h('div', { class: 'review-diff', tabindex: '0' });
  const prevFile = button('arrow-left', 'Previous File', () => moveFile(-1));
  const nextFile = button('arrow-right', 'Next File', () => moveFile(1));
  const fileCount = h('span', { class: 'review-position', title: 'File' });
  const prevDiff = button('arrow-up', 'Previous Difference', () => moveDiff(-1));
  const nextDiff = button('arrow-down', 'Next Difference', () => moveDiff(1));
  const diffCount = h('span', { class: 'review-position', title: 'Difference' });
  const pane = h('section', { class: 'review-pane', 'aria-label': 'Change preview' },
    h('div', { class: 'review-tools' }, prevDiff, diffCount, nextDiff, h('span', { class: 'review-divider' }),
      prevFile, fileCount, nextFile, progress, actions),
    h('header', {}, title, subtitle), body);
  let selected: ReviewRow | undefined, root: string | undefined, request = 0, signature: string | undefined, pending = false, restoreFileFocus = false;
  let groups: [string, ViewEntry[]][] = [], rows: ReviewRow[] = [], differences: HTMLElement[] = [], difference = 0;
  const collapsed = new Set(['Unversioned Files']);
  const filteredClosed = new Set<string>();
  const closed = () => filter.value.trim() ? filteredClosed : collapsed;
  // Adding a new file to the index must not move it under the other group checkbox.
  let newFiles = new Set<string>();

  function updatePosition(label: HTMLElement, back: HTMLButtonElement, forward: HTMLButtonElement, index: number, total: number) {
    back.disabled = index <= 0;
    forward.disabled = index + 1 >= total;
    label.textContent = total ? (index + 1) + ' / ' + total : '–';
    label.setAttribute('aria-label', total ? label.title + ' ' + (index + 1) + ' of ' + total : 'No ' + label.title.toLowerCase() + 's');
  }

  function moveDiff(step: number) {
    differences[difference]?.classList.remove('review-current');
    difference = Math.max(0, Math.min(differences.length - 1, difference + step));
    if (differences.length > 1) differences[difference].classList.add('review-current');
    if (step) differences[difference]?.scrollIntoView({ block: 'start' });
    updatePosition(diffCount, prevDiff, nextDiff, difference, differences.length);
  }

  function moveFile(step: number, focus = false) {
    const row = rows[(selected ? rows.indexOf(selected) : -1) + step];
    if (row) choose(row, focus);
  }

  function setBusy(busy: boolean) {
    // Making the panel inert releases keyboard focus while Git updates the index.
    if (busy) restoreFileFocus = document.activeElement === selected?.button;
    pending = busy;
    pane.closest<HTMLElement>('#commitTab')!.inert = busy;
    progress.textContent = busy ? 'Applying…' : '';
    if (!busy && restoreFileFocus) {
      selected?.button.focus({ preventScroll: true });
      restoreFileFocus = false;
    }
  }

  function action(name: 'rollback' | 'include' | 'exclude', index: number | undefined, token: string) {
    if (pending || !selected) return;
    setBusy(true);
    post({ type: 'reviewAction', root, file: selected.entry.path, staged: selected.staged, action: name, index, token });
  }

  function openDiff({ entry, staged }: Pick<ReviewRow, 'entry' | 'staged'>, repo?: string) {
    post({ type: 'openChange', root: repo, entry, staged });
  }

  function fileMenu(event: MouseEvent, row: ReviewRow) {
    event.preventDefault();
    const repo = root;
    const { entry } = row;
    if (selected?.key !== row.key) choose(row);
    const items = entry.conflicted
      ? [{ label: 'Resolve Conflict…', run: () => post({ type: 'resolve', root: repo, action: 'merge', paths: [entry.path] }) }]
      : [{ label: 'Open Changes in Diff Editor', run: () => openDiff(row, repo) }];
    if (entry.changed && entry.staged)
      items.push({ label: row.staged ? 'Open Remaining Changes in Diff Editor' : 'Open Staged Changes in Diff Editor',
        run: () => openDiff({ entry, staged: !row.staged }, repo) });
    if (entry.work !== 'D' && entry.index !== 'D')
      items.push({ label: 'Open File', run: () => post({ type: 'openConflict', root: repo, path: entry.path }) });
    menu(event, items);
  }

  function preview(clear: boolean) {
    if (clear) {
      signature = undefined;
      differences = [];
      moveDiff(0);
      body.textContent = selected ? 'Loading changes…' : 'Select a file to review its changes.';
      body.scrollTop = 0;
    }
    const id = ++request;
    title.title = selected?.entry.path || '';
    title.replaceChildren(...(selected ? [h('bdi', null, title.title)] : []));
    subtitle.textContent = selected ? selected.staged ? 'HEAD → Staged' : selected.entry.untracked ? 'Unversioned file' : 'Staged → Working tree' : '';
    actions.replaceChildren();
    if (!selected) return;
    const row = selected;
    const { entry, staged } = row;
    if (entry.conflicted) {
      body.textContent = 'Resolve this file before committing.';
      subtitle.textContent = 'Merge conflict';
      actions.append(h('button', { onclick: () => post({ type: 'resolve', root, action: 'merge', paths: [entry.path] }) }, 'Resolve Conflict…'));
      return;
    }
    if (entry.changed && entry.staged) {
      for (const [label, included] of [['Remaining', false], ['Staged', true]] as const) {
        actions.append(h('button', { 'aria-pressed': String(staged === included), onclick: () => {
          row.staged = included;
          preview(true);
        } }, label));
      }
    }
    actions.append(button('diff', 'Open in Diff Editor', () => openDiff(row, root)));
    post({ type: 'reviewPreview', id, root, file: entry.path, staged });
  }

  function choose(row: ReviewRow | undefined, focus = false, refresh = false) {
    const changed = selected?.key !== row?.key || selected?.staged !== row?.staged;
    selected?.button.setAttribute('aria-pressed', 'false');
    selected = row;
    if (row) {
      row.button.setAttribute('aria-pressed', 'true');
      if (focus) row.button.focus({ preventScroll: true });
      if (focus || changed) row.button.scrollIntoView({ block: 'nearest' });
    }
    updatePosition(fileCount, prevFile, nextFile, row ? rows.indexOf(row) : -1, rows.length);
    if (changed || refresh || !row) preview(changed || !row);
  }

  function inclusionBox(entries: ViewEntry[], label: string, matching = false) {
    const checked = entries.every(e => e.staged && !e.changed);
    const mixed = !checked && entries.some(e => e.staged);
    const box = h('input', { type: 'checkbox', checked, 'aria-label': label,
      title: (checked ? 'Exclude ' : 'Include ') + (matching ? 'matching files in ' : '') + label, onclick: event => {
        event.preventDefault();
        if (pending) return;
        setBusy(true);
        post({ type: 'reviewAction', root, action: 'inclusion', entries, include: !checked });
      } });
    box.indeterminate = mixed;
    return box;
  }

  function render(state: CommitState) {
    const nextRoot = state.repos?.[state.repo]?.root;
    if (nextRoot !== root) {
      selected = undefined;
      newFiles.clear();
      filter.value = '';
      collapsed.clear();
      collapsed.add('Unversioned Files');
    }
    root = nextRoot;
    const tracked: ViewEntry[] = [], unversioned: ViewEntry[] = [], conflicts: ViewEntry[] = [];
    for (const entry of state.status) {
      if (entry.conflicted) conflicts.push(entry);
      else if (entry.untracked || (entry.index === 'A' && newFiles.has(entry.path))) unversioned.push(entry);
      else tracked.push(entry);
    }
    newFiles = new Set(unversioned.map(e => e.path));
    unversioned.sort((a, b) => a.path.localeCompare(b.path));
    groups = [['Changes', tracked], ['Unversioned Files', unversioned], ['Merge Conflicts', conflicts]];
    drawFiles(true);
  }

  function drawFiles(refresh = false, revealPath?: string) {
    const tree = ui.reviewView === 'tree';
    layout.title = tree ? 'View as List' : 'View as Tree';
    layout.setAttribute('aria-label', layout.title);
    layout.replaceChildren(icon(tree ? 'list-flat' : 'list-tree'));
    const query = filter.value.trim().toLowerCase();
    const focus = files.contains(document.activeElement) && document.activeElement?.matches('.review-name');
    const elements: HTMLElement[] = [];
    rows = [];
    let hiddenIncluded = 0;
    for (const [label, all] of groups) {
      const entries = query ? all.filter(e => e.path.toLowerCase().includes(query)) : all;
      hiddenIncluded += all.filter(e => e.staged).length - entries.filter(e => e.staged).length;
      if (!entries.length) continue;
      const revealHere = entries.some(e => e.path === revealPath);
      if (revealHere) closed().delete(label);
      const muted = label === 'Merge Conflicts';

      function group(key: string, name: string, items: ViewEntry[], depth: number) {
        const folded = closed().has(key);
        const toggle = (event: MouseEvent) => {
          if (folded) closed().delete(key); else closed().add(key);
          drawFiles();
          if (!event.detail) files.querySelector<HTMLElement>('[data-group="' + CSS.escape(key) + '"]')?.focus();
        };
        const included = items.filter(e => e.staged && !e.changed).length;
        const partial = items.filter(e => e.staged && e.changed).length;
        const count = partial ? items.length + ' · ' + partial + ' partial'
          : included ? included + '/' + items.length : String(items.length);
        const path = depth ? key.slice(label.length + 1) : label;
        const info = included + ' of ' + items.length + (items.length === 1 ? ' file' : ' files') + ' included' + (partial ? ', ' + partial + ' partially included' : '') + (query ? ' among matches' : '');
        elements.push(h('div', { class: 'review-group' + (depth ? ' review-folder' : ''), style: indent(depth) },
          h('button', { 'data-group': key, 'aria-label': path, 'aria-expanded': String(!folded), onclick: toggle },
            icon(folded ? 'chevron-right' : 'chevron-down')),
          muted ? null : inclusionBox(items, depth ? path + ' folder' : label, !!query),
          h('button', { class: 'review-label', title: path, 'aria-label': 'Toggle ' + path, onclick: toggle },
            depth ? icon(folded ? 'folder' : 'folder-opened') : null, h('span', null, name)),
          h('span', { class: 'review-count', title: info, 'aria-label': info }, count)));
        return !folded;
      }

      if (!group(label, label, entries, 0)) continue;
      if (!tree) {
        for (const entry of entries) elements.push(addFile(entry, 1, false));
        continue;
      }
      const { root: node, compact } = buildTree(entries);
      function contents(n: FileTreeNode<ViewEntry>): ViewEntry[] {
        return [...n.files, ...[...n.dirs.values()].flatMap(contents)];
      }
      function walk(n: FileTreeNode<ViewEntry>, prefix: string, depth: number) {
        for (const [dir, child] of [...n.dirs].sort(([a], [b]) => a.localeCompare(b))) {
          const folder = compact(dir, child);
          const path = prefix + folder.name;
          const key = label + '/' + path;
          if (revealHere && revealPath?.startsWith(path + '/')) closed().delete(key);
          if (group(key, folder.name, contents(folder.n), depth)) walk(folder.n, path + '/', depth + 1);
        }
        for (const entry of n.files) elements.push(addFile(entry, depth, true));
      }
      walk(node, '', 1);
    }
    const empty = query ? 'No matching files.' : 'No local changes.';
    files.replaceChildren(...(elements.length ? elements : [h('p', { class: 'empty' }, empty)]));
    matchInfo.textContent = hiddenIncluded ? hiddenIncluded + ' included outside this filter' : '';
    // A replacement in the editor can share its path with a staged deletion.
    const match = rows.find(row => row.entry.path === revealPath && row.entry.untracked)
      || rows.find(row => row.entry.path === revealPath)
      || rows.find(row => row.key === selected?.key)
      || rows.find(row => row.entry.path === selected?.entry.path)
      || rows[0];
    choose(match, focus || revealPath !== undefined, refresh);
  }

  function indent(depth: number, offset = 0) {
    return 'padding-left:' + (6 + Math.min(depth, 6) * 14 + offset) + 'px';
  }

  function addFile(entry: ViewEntry, depth: number, tree: boolean) {
    const key = (entry.untracked ? 'new:' : 'file:') + entry.path;
    const staged = entry.staged && (!entry.changed || (selected?.key === key && selected.entry.changed && selected.staged));
    const slash = entry.path.lastIndexOf('/');
    const name = entry.path.slice(slash + 1);
    const fileButton = h('button', { class: 'review-name', 'data-key': key, title: entry.path, 'aria-label': entry.path,
      'aria-pressed': 'false', onclick: () => choose(row),
      onfocus: () => { if (row !== selected && row.button.matches(':focus-visible')) choose(row); },
      ondblclick: () => openDiff(row, root), onkeydown: e => {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (e.key === 'ArrowDown') moveFile(1, true);
        else if (e.key === 'ArrowUp') moveFile(-1, true);
        else if (e.key === 'Home') choose(rows[0], true);
        else if (e.key === 'End') choose(rows.at(-1), true);
        else if (e.key === 'Enter') openDiff(row, root);
        else if (e.key === ' ') checkbox?.click();
        else return;
        e.preventDefault();
      } }, icon('file'), h('span', null, name),
      !tree && slash > 0 ? h('span', { class: 'dim' }, entry.path.slice(0, slash)) : null);
    const row: ReviewRow = { entry, staged: !!staged, key, button: fileButton };
    const checkbox = entry.conflicted ? null : inclusionBox([entry], entry.path);
    const status = entry.staged ? entry.index : entry.work;
    const element = h('div', { class: 'review-row', style: indent(depth, 20), oncontextmenu: event => fileMenu(event, row) },
      checkbox, row.button, h('span', { class: 'st-' + status }, status));
    rows.push(row);
    return element;
  }

  function reveal(path: string) {
    if (!groups.some(([, entries]) => entries.some(e => e.path === path))) return false;
    filter.value = '';
    drawFiles(false, path);
    return true;
  }

  filter.addEventListener('input', () => {
    filteredClosed.clear();
    drawFiles();
  });
  filter.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      filter.value = '';
      drawFiles();
    } else if ((e.key === 'ArrowDown' || e.key === 'Enter') && rows.length) choose(rows[0], true);
    else return;
    e.preventDefault();
  });

  function receive(message: PreviewMessage) {
    if (!selected || message.id !== request) return;
    const { notice, hunks = [], header, partial, token, rollbackToken } = message.preview;
    // The title bar is rebuilt on every refresh, even if the diff text is identical.
    if (rollbackToken)
      actions.append(button('discard', 'Roll Back File…', () => action('rollback', undefined, rollbackToken)));
    const next = notice || token;
    if (signature === next) return;
    signature = next;
    if (!hunks.length) {
      differences = [];
      moveDiff(0);
      body.textContent = notice || header?.trim() || 'No text differences.';
      return;
    }
    const staged = selected.staged;
    const sections = hunks.map((hunk, index) => {
      const [range, ...lines] = hunk.replace(/\n$/, '').split('\n');
      const controls = h('div', { class: 'review-hunk' }, h('code', {}, range));
      if (partial && token) {
        controls.prepend(h('input', { type: 'checkbox', checked: staged,
          'aria-label': 'Include change ' + (index + 1), title: staged ? 'Exclude change' : 'Include change',
          onclick: event => {
            event.preventDefault();
            action(staged ? 'exclude' : 'include', index, token);
          } }));
        if (!staged) controls.append(h('button', { onclick: () => action('rollback', index, token) }, 'Roll back change…'));
      }
      const code = h('pre');
      // Keep the text selectable, with one DOM node per contiguous line style.
      let run: string[] = [], style: string | undefined;
      for (const line of lines) {
        const nextStyle = line.startsWith('+') ? 'ins' : line.startsWith('-') ? 'del' : 'context';
        if (style !== nextStyle) {
          if (run.length) code.append(h('span', { class: style }, run.join('')));
          run = [];
          style = nextStyle;
        }
        run.push(line + '\n');
      }
      if (run.length) code.append(h('span', { class: style }, run.join('')));
      return h('section', {}, controls, code);
    });
    body.replaceChildren(...sections);
    differences = sections;
    difference = 0;
    moveDiff(0);
  }

  return { pane, render, receive, reveal, setBusy, done: () => setBusy(false), refreshPreview: () => preview(false),
    reset: () => { selected = undefined; root = undefined; groups = []; drawFiles(); } };
}
