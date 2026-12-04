(function () {
  const vscode = acquireVsCodeApi();
  const post = (m) => vscode.postMessage(m);
  const root = document.getElementById('merge');
  let chunks = [];      // { type, kind, base, ours, theirs, lines, l, r, edited }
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
    if (m.type !== 'init') return;
    file = m.file; labels = m.labels;
    chunks = m.chunks.map(c => c.type === 'equal' ? { ...c } : {
      ...c, lines: c.base.slice(),
      // l / r: 'pending' | 'applied' | 'ignored' | 'none' (side did not change)
      l: c.kind === 'theirs' ? 'none' : 'pending',
      r: c.kind === 'ours' ? 'none' : 'pending',
      edited: false
    });
    render();
    next(1);
  });
  post({ type: 'ready' });

  const changes = () => chunks.filter(c => c.type === 'change');
  const resolved = (c) => c.l !== 'pending' && c.r !== 'pending';
  const unresolved = () => changes().filter(c => !resolved(c));

  function apply(c, side) {
    const lines = side === 'l' ? c.ours : c.theirs;
    const other = side === 'l' ? 'r' : 'l';
    c.lines = c[other] === 'applied' && c.kind === 'conflict' ? c.lines.concat(lines) : lines.slice();
    c[side] = 'applied';
    if (c.kind === 'both') c[other] = 'applied';
  }
  function ignore(c, side) { c[side] = 'ignored'; if (c.kind === 'both') c[side === 'l' ? 'r' : 'l'] = 'ignored'; }
  function applyNonConflicting(which) {
    for (const c of changes()) {
      if (c.kind === 'conflict' || resolved(c)) continue;
      if (which === 'l' && c.kind === 'theirs') continue;
      if (which === 'r' && c.kind === 'ours') continue;
      apply(c, c.kind === 'theirs' ? 'r' : 'l');
    }
    render();
  }

  function render() {
    const un = unresolved();
    const conflicts = un.filter(c => c.kind === 'conflict').length;
    const status = un.length ? `${conflicts} conflict${conflicts === 1 ? '' : 's'}, ${un.length - conflicts} change${un.length - conflicts === 1 ? '' : 's'} left` : 'All changes have been processed.';
    const tb = h('div', { class: 'm-toolbar' },
      h('button', { title: 'Previous change (Shift+F7)', onclick: () => next(-1) }, '↑'),
      h('button', { title: 'Next change (F7)', onclick: () => next(1) }, '↓'),
      h('span', { class: 'sep' }),
      h('button', { title: 'Apply non-conflicting changes from the left side', onclick: () => applyNonConflicting('l') }, '⇉ Left'),
      h('button', { title: 'Apply all non-conflicting changes', onclick: () => applyNonConflicting('all') }, '⇶ All non-conflicting'),
      h('button', { title: 'Apply non-conflicting changes from the right side', onclick: () => applyNonConflicting('r') }, 'Right ⇇'),
      h('div', { class: 'spacer' }),
      h('span', { class: 'm-status' + (un.length ? '' : ' ok') }, status));
    const head = h('div', { class: 'm-grid m-head' },
      h('div', { class: 'c' }, h('b', null, 'Your version'), h('span', { class: 'dim' }, ' ' + labels.ours)), h('div'),
      h('div', { class: 'c' }, h('b', null, 'Result'), h('span', { class: 'dim' }, ' ' + file)), h('div'),
      h('div', { class: 'c' }, h('b', null, 'Changes from'), h('span', { class: 'dim' }, ' ' + labels.theirs)));
    let ln = { l: 1, r: 1 };
    const body = h('div', { class: 'm-body', tabindex: '0' }, chunks.map((c, i) => band(c, i, ln)));
    const foot = h('div', { class: 'm-foot' },
      h('button', { class: 'secondary', onclick: () => post({ type: 'accept', side: 'ours' }) }, 'Accept Left'),
      h('button', { class: 'secondary', onclick: () => post({ type: 'accept', side: 'theirs' }) }, 'Accept Right'),
      h('div', { class: 'spacer' }),
      h('button', { class: 'secondary', onclick: () => post({ type: 'cancel' }) }, 'Cancel'),
      h('button', { class: 'primary', onclick: () => post({ type: 'apply', lines: chunks.flatMap(c => c.lines), unresolved: unresolved().length }) }, 'Apply'));
    const top = root.querySelector('.m-body') ? root.querySelector('.m-body').scrollTop : 0;
    root.replaceChildren(tb, head, body, foot);
    body.scrollTop = top;
    autosize();
  }

  function code(lines, start) {
    return h('pre', { class: 'code' }, lines.map((t, i) => h('div', { class: 'ln' }, h('span', { class: 'no' }, String(start + i)), h('span', { class: 't' }, t || ' '))));
  }

  function band(c, i, ln) {
    if (c.type === 'equal') {
      const el = h('div', { class: 'm-grid band eq' },
        h('div', { class: 'c' }, code(c.lines, ln.l)), h('div', { class: 'g' }),
        h('div', { class: 'c mid' }, editor(c)), h('div', { class: 'g' }),
        h('div', { class: 'c' }, code(c.lines, ln.r)));
      ln.l += c.lines.length; ln.r += c.lines.length;
      return el;
    }
    const done = resolved(c);
    const cls = (side) => {
      const st = c[side];
      if (st === 'none') return 'c side same';
      if (st !== 'pending') return 'c side done';
      return 'c side ' + (c.kind === 'conflict' ? 'conflict' : 'changed') + ((side === 'l' ? c.ours : c.theirs).length ? '' : ' empty');
    };
    const gut = (side) => c[side] === 'pending' ? h('div', { class: 'g' },
      h('button', { class: 'ap', title: side === 'l' ? 'Accept left' : 'Accept right', onclick: () => { apply(c, side); cur = i; render(); } }, side === 'l' ? '»' : '«'),
      h('button', { class: 'ig', title: 'Ignore', onclick: () => { ignore(c, side); cur = i; render(); } }, '×')) : h('div', { class: 'g' });
    const el = h('div', { class: 'm-grid band ch' + (done ? ' resolved' : ' ' + c.kind) + (i === cur ? ' cur' : ''), 'data-i': i },
      h('div', { class: cls('l') }, code(c.ours, ln.l)), gut('l'),
      h('div', { class: 'c mid ' + (done ? 'done' : c.kind === 'conflict' ? 'conflict' : 'changed') },
        editor(c),
        !done && c.edited ? h('button', { class: 'mark', title: 'Mark this change as resolved', onclick: () => { c.l = c.l === 'pending' ? 'ignored' : c.l; c.r = c.r === 'pending' ? 'ignored' : c.r; render(); } }, '✓ Resolved') : null),
      gut('r'),
      h('div', { class: cls('r') }, code(c.theirs, ln.r)));
    ln.l += c.ours.length; ln.r += c.theirs.length;
    return el;
  }

  function editor(c) {
    const ta = h('textarea', { class: 'res' + (c.lines.length ? '' : ' empty'), spellcheck: 'false', wrap: 'soft', value: c.lines.join('\n'),
      oninput: (e) => {
        c.lines = e.target.value === '' ? [] : e.target.value.split('\n');
        e.target.classList.toggle('empty', !c.lines.length);
        if (c.type === 'change' && !c.edited) { c.edited = true; render(); focusEnd(c); return; }
        fit(e.target);
      } });
    ta._chunk = c;
    return ta;
  }
  function focusEnd(c) {
    const ta = [...root.querySelectorAll('textarea.res')].find(t => t._chunk === c);
    if (ta) { ta.focus(); ta.selectionStart = ta.selectionEnd = ta.value.length; }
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
