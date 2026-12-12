'use strict';

function createCommitReview({ h, post, menu, changes }) {
  const title = h('strong');
  const subtitle = h('span', { class: 'dim' });
  const progress = h('span', { role: 'status' });
  const actions = h('div', { class: 'review-actions' });
  const body = h('div', { class: 'review-diff', tabindex: '0' });
  const pane = h('section', { class: 'review-pane', 'aria-label': 'Change preview' },
    h('header', {}, title, subtitle, progress, actions), body);
  let selected, root, request = 0, signature, pending = false;
  const collapsed = new Set(['Unversioned Files']);
  // Adding a new file to the index must not move it under the other group checkbox.
  let newFiles = new Set();

  function setBusy(busy) {
    pending = busy;
    pane.closest('#commitTab').inert = busy;
    progress.textContent = busy ? 'Applying…' : '';
  }

  function action(name, index, token) {
    if (pending || !selected) return;
    setBusy(true);
    post({ type: 'reviewAction', root, file: selected.entry.path, staged: selected.staged, action: name, index, token });
  }

  function openDiff({ entry, staged }, repo) {
    post({ type: 'openChange', root: repo, entry, staged });
  }

  function fileMenu(event, row) {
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

  function preview(clear) {
    if (clear) {
      signature = undefined;
      body.textContent = selected ? 'Loading changes…' : 'Select a file to review its changes.';
      body.scrollTop = 0;
    }
    const id = ++request;
    title.textContent = selected?.entry.path || '';
    subtitle.textContent = selected ? selected.staged ? 'HEAD → Staged' : selected.entry.untracked ? 'Unversioned file' : 'Staged → Working tree' : '';
    actions.replaceChildren();
    if (!selected) return;
    const { entry, staged } = selected;
    if (entry.conflicted) {
      body.textContent = 'Resolve this file before committing.';
      subtitle.textContent = 'Merge conflict';
      actions.append(h('button', { onclick: () => post({ type: 'resolve', root, action: 'merge', paths: [entry.path] }) }, 'Resolve Conflict…'));
      return;
    }
    if (entry.changed && entry.staged) {
      for (const [label, included] of [['Remaining', false], ['Staged', true]]) {
        actions.append(h('button', { 'aria-pressed': String(staged === included), onclick: () => {
          selected.staged = included;
          preview(true);
        } }, label));
      }
    }
    actions.append(h('button', { onclick: () => openDiff(selected, root) }, 'Open in Diff Editor'));
    if (!staged && !entry.untracked)
      actions.append(h('button', { title: 'Restore the working file from the Git index', onclick: () => action('rollback') }, 'Roll Back File…'));
    post({ type: 'reviewPreview', id, root, file: entry.path, staged });
  }

  function choose(row) {
    selected = row;
    for (const button of changes.querySelectorAll('.review-name'))
      button.setAttribute('aria-pressed', String(button.dataset.key === row.key));
    preview(true);
  }

  function inclusionBox(entries, label) {
    const checked = entries.every(e => e.staged && !e.changed);
    const mixed = !checked && entries.some(e => e.staged);
    const box = h('input', { type: 'checkbox', checked, 'aria-label': label,
      title: (checked ? 'Exclude ' : 'Include ') + label, onclick: event => {
        event.preventDefault();
        if (pending) return;
        setBusy(true);
        post({ type: 'reviewAction', root, action: 'inclusion', entries, include: !checked });
      } });
    box.indeterminate = mixed;
    return box;
  }

  function render(state) {
    const nextRoot = state.repos?.[state.repo]?.root;
    const prev = nextRoot === root ? selected : undefined;
    if (nextRoot !== root) newFiles.clear();
    root = nextRoot;
    const tracked = [], unversioned = [], conflicts = [];
    for (const entry of state.status) {
      if (entry.conflicted) conflicts.push(entry);
      else if (entry.untracked || (entry.index === 'A' && newFiles.has(entry.path))) unversioned.push(entry);
      else tracked.push(entry);
    }
    newFiles = new Set(unversioned.map(e => e.path));
    unversioned.sort((a, b) => a.path.localeCompare(b.path));
    const rows = [];
    const elements = [];
    for (const [label, entries] of [['Changes', tracked], ['Unversioned Files', unversioned], ['Merge Conflicts', conflicts]]) {
      if (!entries.length) continue;
      const closed = collapsed.has(label);
      const toggle = () => {
        if (closed) collapsed.delete(label); else collapsed.add(label);
        render(state);
      };
      const count = entries.length + (entries.length === 1 ? ' file' : ' files');
      elements.push(h('div', { class: 'review-group' },
        h('button', { 'aria-label': label, 'aria-expanded': String(!closed), onclick: toggle }, closed ? '▸' : '▾'),
        entries === conflicts ? null : inclusionBox(entries, label),
        h('button', { class: 'review-label', onclick: toggle }, label, h('span', { class: 'dim' }, ' ' + count))));
      for (const entry of entries) {
        const key = (entry.untracked ? 'new:' : 'file:') + entry.path;
        const staged = entry.staged && (!entry.changed || (prev?.key === key && prev.entry.changed && prev.staged));
        const row = { entry, staged, key };
        rows.push(row);
        if (closed) continue;
        const checkbox = entry.conflicted ? null : inclusionBox([entry], entry.path);
        const name = h('button', { class: 'review-name', 'data-key': key, title: entry.path,
          onclick: () => choose(row) }, entry.path);
        const status = entry.staged ? entry.index : entry.work;
        elements.push(h('div', { class: 'review-row', oncontextmenu: event => fileMenu(event, row) }, checkbox, name, h('span', { class: 'st-' + status }, status)));
      }
    }
    changes.replaceChildren(...(elements.length ? elements : [h('p', { class: 'empty' }, 'No local changes.')]));
    selected = rows.find(row => row.key === prev?.key) || rows.find(row => row.entry.path === prev?.entry.path) || rows[0];
    if (selected) {
      for (const button of changes.querySelectorAll('.review-name'))
        button.setAttribute('aria-pressed', String(button.dataset.key === selected.key));
    }
    preview(!selected || prev?.key !== selected.key || prev?.staged !== selected.staged);
  }

  function receive(message) {
    if (!selected || message.id !== request) return;
    const { notice, hunks = [], header, partial, token } = message.preview;
    const next = notice || token;
    if (signature === next) return;
    signature = next;
    if (!hunks.length) {
      body.textContent = notice || header?.trim() || 'No text differences.';
      return;
    }
    const sections = hunks.map((hunk, index) => {
      const [range, ...lines] = hunk.replace(/\n$/, '').split('\n');
      const controls = h('div', { class: 'review-hunk' }, h('code', {}, range));
      if (partial) {
        const staged = selected.staged;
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
      let run = [], style;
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
  }

  return { pane, render, receive, setBusy, done: () => setBusy(false), refreshPreview: () => preview(false), reset: () => { selected = undefined; root = undefined; preview(true); } };
}
