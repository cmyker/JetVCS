'use strict';

/* exported createLogFilters */
function createLogFilters({ h, post }: ViewHelpers) {
  let timer: ReturnType<typeof setTimeout> | undefined, filter: Partial<ViewFilter> = {}, expanded = false;
  const set = (values: Partial<ViewFilter>) => post({ type: 'setFilter', filter: values });
  const button = (icon: string, label: string, onclick: (event: ViewEvent<MouseEvent, HTMLButtonElement>) => void) => h('button', { type: 'button', class: 'log-option',
    title: label, 'aria-label': label, onclick }, h('span', { class: 'codicon codicon-' + icon, 'aria-hidden': 'true' }));

  function searchNow() {
    clearTimeout(timer);
    timer = undefined;
    set({ search: input.value, matchCase: matchCase.ariaPressed === 'true', regex: regex.ariaPressed === 'true' });
  }
  function toggle(event: ViewEvent<MouseEvent, HTMLButtonElement>) {
    const target = event.currentTarget;
    target.ariaPressed = String(target.ariaPressed !== 'true');
    searchNow();
  }
  const input = h('input', { type: 'text', placeholder: 'Text or hash', 'aria-label': 'Text or hash',
    spellcheck: 'false', oninput: () => { clearTimeout(timer); timer = setTimeout(searchNow, 350); },
    onkeydown: e => {
      if (e.isComposing) return;
      if (e.key === 'Enter') searchNow();
      if (e.key === 'Escape' && input.value) { input.value = ''; searchNow(); }
    } });
  const matchCase = button('case-sensitive', 'Match Case', toggle);
  const regex = button('regex', 'Use Regular Expression', toggle);
  const search = h('div', { class: 'log-search' }, input, matchCase, regex);

  const path = h('input', { type: 'text', placeholder: 'File or folder', spellcheck: 'false',
    'aria-label': 'Repository path', title: 'Literal path relative to the repository root' });
  const since = h('input', { type: 'date', 'aria-label': 'From date', title: 'First commit date to include' });
  const until = h('input', { type: 'date', 'aria-label': 'Through date', title: 'Last commit date to include' });
  const error = h('div', { class: 'log-filter-error hidden', role: 'alert' });
  const summary = h('span', { class: 'log-filter-summary' });
  const show = button('filter', 'Filter by Date or Path', () => expand(!expanded));
  show.append(summary);
  const reset = button('clear-all', 'Clear Log Filters', () => {
    clearTimeout(timer);
    timer = undefined;
    input.value = '';
    expand(false);
    set({ search: '', author: '', path: '', since: '', until: '', matchCase: false, regex: false });
  });
  const tools = h('div', { class: 'log-filter-tools' }, show, reset);
  const fields = h('div', { class: 'log-filter-fields hidden', role: 'group', 'aria-label': 'Date and path filters',
    onkeydown: e => {
      if (e.key === 'Escape') expand(false);
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.isComposing) apply();
    } },
    h('label', { class: 'log-filter-path' }, 'Path', path),
    h('label', {}, 'From', since), h('label', {}, 'Through', until),
    h('button', { type: 'button', class: 'primary', onclick: apply }, 'Apply Filters'),
    button('close', 'Close Filters', () => expand(false)));
  const panel = h('div', { class: 'log-filter-panel' }, fields, error);

  function expand(open: boolean) {
    expanded = open;
    show.setAttribute('aria-expanded', String(open));
    fields.classList.toggle('hidden', !open);
    if (open) {
      path.value = filter.path || '';
      since.value = filter.since || '';
      until.value = filter.until || '';
      path.focus();
    } else show.focus();
  }

  function apply() {
    if (!since.reportValidity() || !until.reportValidity()) return;
    if (since.value && until.value && since.value > until.value) {
      until.setCustomValidity('Choose an end date on or after the start date.');
      until.reportValidity();
      until.setCustomValidity('');
      return;
    }
    set({ path: path.value, since: since.value, until: until.value });
    expand(false);
  }

  function render(next: ViewFilter, message?: string) {
    filter = next;
    search.classList.toggle('hidden', !!filter.hashes);
    if (!timer && document.activeElement !== input) input.value = filter.search || '';
    matchCase.ariaPressed = String(!!filter.matchCase);
    regex.ariaPressed = String(!!filter.regex);
    const dates = filter.since || filter.until ? (filter.since || '…') + ' – ' + (filter.until || '…') : '';
    summary.textContent = [filter.path, dates].filter(Boolean).join(' · ');
    summary.title = summary.textContent;
    show.setAttribute('aria-expanded', String(expanded));
    show.classList.toggle('applied', !!summary.textContent);
    reset.classList.toggle('hidden', !(summary.textContent || filter.author || filter.search || filter.matchCase || filter.regex));
    error.textContent = message || '';
    error.classList.toggle('hidden', !message);
  }

  return { search, tools, panel, render };
}
