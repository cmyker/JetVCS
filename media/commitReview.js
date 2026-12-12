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
  const collapsed = new Set();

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

  function render(state) {
    const nextRoot = state.repos?.[state.repo]?.root;
    const prev = nextRoot === root ? selected : undefined;
    root = nextRoot;
    const groups = [
      ['Changes', state.status.filter(e => !e.conflicted && !e.untracked && e.changed), false],
      ['Included in commit', state.status.filter(e => !e.conflicted && e.staged), true],
      ['Unversioned files', state.status.filter(e => e.untracked), false],
      ['Merge conflicts', state.status.filter(e => e.conflicted), false]
    ];
    const rows = [];
    const elements = [];
    for (const [label, entries, staged] of groups) {
      if (!entries.length) continue;
      const closed = collapsed.has(label);
      elements.push(h('button', { class: 'review-group', 'aria-expanded': String(!closed), onclick: () => {
        if (closed) collapsed.delete(label); else collapsed.add(label);
        render(state);
      } }, (closed ? '▸ ' : '▾ ') + label + ' (' + entries.length + ')'));
      for (const entry of entries) {
        const row = { entry, staged, key: (staged ? 'index:' : 'work:') + entry.path };
        rows.push(row);
        if (closed) continue;
        const checkbox = h('input', { type: 'checkbox', checked: staged, disabled: entry.conflicted,
          'aria-label': (staged ? 'Exclude ' : 'Include ') + entry.path, onclick: event => {
            event.preventDefault();
            choose(row);
            action(staged ? 'exclude' : 'include');
          } });
        const name = h('button', { class: 'review-name', 'data-key': row.key, title: entry.path,
          onclick: () => choose(row) }, entry.path);
        const status = staged ? entry.index : entry.work;
        elements.push(h('div', { class: 'review-row', oncontextmenu: event => fileMenu(event, row) }, checkbox, name, h('span', { class: 'st-' + status }, status)));
      }
    }
    changes.replaceChildren(...(elements.length ? elements : [h('p', { class: 'empty' }, 'No local changes.')]));
    selected = rows.find(row => row.key === prev?.key) || rows.find(row => row.entry.path === prev?.entry.path) || rows[0];
    if (selected) {
      for (const button of changes.querySelectorAll('.review-name'))
        button.setAttribute('aria-pressed', String(button.dataset.key === selected.key));
    }
    preview(!selected || prev?.key !== selected.key);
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
        controls.append(h('button', { onclick: () => action(staged ? 'exclude' : 'include', index, token) },
          staged ? 'Exclude change' : 'Include change'));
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
