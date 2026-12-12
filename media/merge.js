'use strict';

// Keep the source panes immutable. All decisions stay in the preview until Apply.
function mergeSession(source) {
  const chunks = source.map(c => {
    if (c.type === 'equal') return { ...c, original: c.lines };
    const active = c.kind === 'conflict' ? 'pending' : 'applied';
    const l = c.kind === 'theirs' ? 'none' : active;
    const r = c.kind === 'ours' ? 'none' : active;
    const chunk = { ...c, l, r, initial: { l, r } };
    chunk.lines = result(chunk);
    return chunk;
  });
  const changes = chunks.filter(c => c.type === 'change');
  const dirty = () => chunks.some(c => c.edited || (c.initial && (c.l !== c.initial.l || c.r !== c.initial.r)));
  const resolved = c => c.l !== 'pending' && c.r !== 'pending';

  function result(c) {
    if (c.type === 'equal') return c.original;
    if (c.l === 'applied' && c.r === 'applied' && c.kind !== 'both') return c.ours.concat(c.theirs);
    if (c.l === 'applied') return c.ours;
    if (c.r === 'applied') return c.theirs;
    return c.base;
  }
  function decide(c, side, choice) {
    const replacesText = c[side] === 'applied' || choice === 'applied';
    c[side] = choice;
    if (c.kind === 'both') c[side === 'l' ? 'r' : 'l'] = choice;
    if (replacesText) {
      c.edited = false;
      c.lines = result(c);
    }
  }
  function edit(c, text) {
    const expected = result(c);
    c.edited = text !== expected.join('\n');
    c.lines = c.edited ? (text ? text.split('\n') : []) : expected;
  }
  function applyPending(conflicts, which) {
    for (const c of changes) {
      if ((c.kind === 'conflict') !== conflicts || c.edited) continue;
      for (const side of ['l', 'r']) {
        if ((which === side || which === 'all') && c[side] === 'pending') decide(c, side, 'applied');
      }
    }
  }
  return { chunks, changes, resolved, dirty, decide, edit, applyPending };
}

if (typeof module === 'object') module.exports = { mergeSession };
else (function () {
  const vscode = acquireVsCodeApi();
  const post = (m) => vscode.postMessage(m);
  const root = document.getElementById('merge');
  let session, chunks, replaceEdit;
  const bulkControls = [];
  let labels = { ours: '', theirs: '' };
  let file = '';
  let cur = -1;         // focused change index

  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'text') e.textContent = v;
      else if (k === 'value') e.value = v;
      else if (k === 'disabled') e.disabled = !!v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c !== undefined && c !== null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
    return e;
  }

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m.type === 'resume') {
      root.inert = false;
      if (m.replace) replaceEdit?.();
      replaceEdit = undefined;
      return;
    }
    if (m.type !== 'init') return;
    file = m.file; labels = m.labels;
    session = mergeSession(m.chunks);
    chunks = session.chunks;
    render();
    next(1);
  });
  post({ type: 'ready' });

  const resolved = c => session.resolved(c);
  const unresolved = () => session.changes.filter(c => !resolved(c));

  function request(message) {
    root.inert = true;
    post(message);
  }
  function bulk(label, title, conflicts, which) {
    const button = h('button', { title, class: conflicts ? 'secondary' : '',
      onclick: () => { session.applyPending(conflicts, which); render(); } }, label);
    bulkControls.push(() => {
      button.disabled = !session.changes.some(c => (c.kind === 'conflict') === conflicts &&
        !c.edited && (which === 'all' ? !resolved(c) : c[which] === 'pending'));
    });
    return button;
  }

  function render() {
    bulkControls.length = 0;
    const un = unresolved();
    const conflicts = un.filter(c => c.kind === 'conflict').length;
    const status = un.length ? `${conflicts} conflict${conflicts === 1 ? '' : 's'}, ${un.length - conflicts} change${un.length - conflicts === 1 ? '' : 's'} left` : 'All changes have been processed.';
    const tb = h('div', { class: 'm-toolbar' },
      h('button', { title: 'Previous change (Shift+F7)', onclick: () => next(-1) }, '↑'),
      h('button', { title: 'Next change (F7)', onclick: () => next(1) }, '↓'),
      h('span', { class: 'sep' }),
      bulk('⇉ Left', 'Apply non-conflicting changes from the left side', false, 'l'),
      bulk('⇶ All non-conflicting', 'Apply all non-conflicting changes', false, 'all'),
      bulk('Right ⇇', 'Apply non-conflicting changes from the right side', false, 'r'),
      h('div', { class: 'spacer' }),
      h('span', { class: 'm-status' + (un.length ? '' : ' ok') }, status));
    const head = h('div', { class: 'm-grid m-head' },
      h('div', { class: 'c' }, h('b', null, 'Your version'), h('span', { class: 'dim' }, ' ' + labels.ours)), h('div'),
      h('div', { class: 'c' }, h('b', null, 'Result'), h('span', { class: 'dim' }, ' ' + file)), h('div'),
      h('div', { class: 'c' }, h('b', null, 'Changes from'), h('span', { class: 'dim' }, ' ' + labels.theirs)));
    const ln = { l: 1, r: 1 };
    const body = h('div', { class: 'm-body', tabindex: '0' }, chunks.map((c, i) => band(c, i, ln)));
    const foot = h('div', { class: 'm-foot' },
      bulk('Accept Left', 'Accept pending left changes in conflicts without manual edits', true, 'l'),
      bulk('Accept Right', 'Accept pending right changes in conflicts without manual edits', true, 'r'),
      h('div', { class: 'spacer' }),
      h('button', { class: 'secondary', onclick: () => request({ type: 'cancel', dirty: session.dirty() }) }, 'Cancel'),
      h('button', { class: 'primary', disabled: !!un.length,
        title: un.length ? 'Resolve all changes before applying' : 'Save and stage the merge result',
        onclick: () => request({ type: 'apply', lines: chunks.flatMap(c => c.lines), unresolved: unresolved().length }) }, 'Apply'));
    const top = root.querySelector('.m-body') ? root.querySelector('.m-body').scrollTop : 0;
    root.replaceChildren(tb, head, body, foot);
    bulkControls.forEach(update => update());
    autosize();
    body.scrollTop = top;
  }

  function code(lines, start) {
    return h('pre', { class: 'code' }, lines.map((t, i) => h('div', { class: 'ln' }, h('span', { class: 'no' }, String(start + i)), h('span', { class: 't' }, t || ' '))));
  }

  function band(c, i, ln) {
    if (c.type === 'equal') {
      const el = h('div', { class: 'm-grid band eq' },
        h('div', { class: 'c' }, code(c.original, ln.l)), h('div', { class: 'g' }),
        h('div', { class: 'c mid' }, editor(c)), h('div', { class: 'g' }),
        h('div', { class: 'c' }, code(c.original, ln.r)));
      ln.l += c.original.length; ln.r += c.original.length;
      return el;
    }
    const done = resolved(c);
    const cls = (side) => {
      const st = c[side];
      if (st === 'none') return 'c side same';
      if (st !== 'pending') return 'c side done';
      return 'c side ' + (c.kind === 'conflict' ? 'conflict' : 'changed') + ((side === 'l' ? c.ours : c.theirs).length ? '' : ' empty');
    };
    const gut = side => {
      const name = side === 'l' ? 'left' : 'right';
      const button = (label, choice, glyph, cls) => {
        const title = label + ' ' + name;
        const commit = () => { session.decide(c, side, choice); cur = i; render(); };
        return h('button', { class: cls, title, 'aria-label': title, onclick: () => {
          if (c.edited && (choice === 'applied' || c[side] === 'applied')) {
            replaceEdit = commit;
            request({ type: 'replaceEdit' });
          } else commit();
        } }, glyph);
      };
      return h('div', { class: 'g' }, c[side] === 'none' ? null : c[side] === 'pending'
        ? [button('Accept', 'applied', side === 'l' ? '»' : '«', 'ap'), button('Ignore', 'ignored', '×', 'ig')]
        : button('Undo', 'pending', '↶', 'ig'));
    };
    const el = h('div', { class: 'm-grid band ch' + (done ? ' resolved' : ' ' + c.kind) + (i === cur ? ' cur' : ''), 'data-i': i },
      h('div', { class: cls('l') }, code(c.ours, ln.l)), gut('l'),
      h('div', { class: 'c mid ' + (done ? 'done' : c.kind === 'conflict' ? 'conflict' : 'changed') },
        editor(c),
        !done ? h('button', { class: 'mark', hidden: !c.edited, title: 'Mark this change as resolved', onclick: () => {
          for (const side of ['l', 'r']) if (c[side] === 'pending') session.decide(c, side, 'ignored');
          render();
        } }, '✓ Resolved') : null),
      gut('r'),
      h('div', { class: cls('r') }, code(c.theirs, ln.r)));
    ln.l += c.ours.length; ln.r += c.theirs.length;
    return el;
  }

  function editor(c) {
    const ta = h('textarea', { class: 'res' + (c.lines.length ? '' : ' empty'), spellcheck: 'false', wrap: 'soft', value: c.lines.join('\n'),
      oninput: (e) => {
        const edited = !!c.edited;
        session.edit(c, e.target.value);
        if (edited !== c.edited) bulkControls.forEach(update => update());
        e.target.classList.toggle('empty', !c.lines.length);
        const mark = e.target.nextElementSibling;
        if (mark) mark.hidden = !c.edited;
        fit(e.target);
      } });
    return ta;
  }
  function fit(ta) { ta.style.height = '0'; ta.style.height = (ta.value === '' ? 6 : ta.scrollHeight) + 'px'; }
  function autosize() { root.querySelectorAll('textarea.res').forEach(fit); }
  window.addEventListener('resize', autosize);

  function next(dir) {
    const idx = chunks.map((c, i) => (c.type === 'change' && !resolved(c) ? i : -1)).filter(i => i >= 0);
    const list = idx.length ? idx : chunks.map((c, i) => (c.type === 'change' ? i : -1)).filter(i => i >= 0);
    if (!list.length) return;
    let n = dir > 0 ? list.find(i => i > cur) : [...list].reverse().find(i => i < cur);
    if (n === undefined) n = dir > 0 ? list[0] : list[list.length - 1];
    cur = n;
    root.querySelectorAll('.band.cur').forEach(b => b.classList.remove('cur'));
    const b = root.querySelector(`.band[data-i="${n}"]`);
    if (b) { b.classList.add('cur'); b.scrollIntoView({ block: 'center' }); }
  }
  window.addEventListener('keydown', (e) => { if (e.key === 'F7') { e.preventDefault(); next(e.shiftKey ? -1 : 1); } });
})();
