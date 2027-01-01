// All files：可以搜尋、篩選、排序，並展開匯入細節的檔案清單。
import { h, icon, patch, replace } from './dom.js';
import { COLUMNS, filterFiles, sortFiles, usageOf } from './file-list.js';
import { FAMILIES, SOURCE_STATUS, STAGES, bytes, count, duration, family, fileName, number, when } from './format.js';
import { metric } from './metrics.js';
import { button, empty, sourceChip } from './ui.js';

const NONE = '—';
const shown = (value, format = number) => (value === null || value === undefined ? NONE : format(value));

/** 表格放得下的說明很少，所以只標示「有補充」，完整的說明在展開的細節。 */
const mark = (label) => h('small', { class: 'cell-note' }, label);

/** 展開後的完整說明，每一句都由紀錄的數字決定。 */
function importNotes(source) {
  const record = source.import;
  if (!record) return ['No import details are recorded for this file.'];
  const { calls, partial, silent } = usageOf(source);
  const running = !record.finished_at;
  return [
    running && 'This import has not finished.',
    calls === null && !running && 'Model calls and tokens were not recorded for each file when this file was imported.',
    record.cached > 0 && `Cached: ${count(record.cached, 'result')} came from an earlier import, so time, calls and tokens are lower than for a first import.`,
    silent && `Tokens are unknown: ${calls === 1 ? 'the model call' : `all ${number(calls)} model calls`} reported no usage.`,
    partial && `Token totals leave out ${count(record.unreported_calls, 'call')} that reported no usage.`,
    record.failed_calls > 0 && `${count(record.failed_calls, 'model call')} failed.`,
  ].filter(Boolean);
}

/** pictures：undefined 表示還在讀取，null 表示無法取得。 */
function details(source, pictures) {
  const record = source.import;
  const usage = usageOf(source);
  const fact = (value, label) => metric(value, label);
  return h('div', { class: 'file-details' },
    h('ol', { class: 'stages' }, STAGES.map(({ id, label }) => {
      const ms = record?.stages?.[id] ?? null;
      return h('li', { class: ms === null ? 'wait' : 'done' }, h('i', { class: 'pip', 'aria-hidden': 'true' }), h('span', {}, label), h('small', {}, ms === null ? NONE : duration(ms)));
    })),
    h('div', {},
      h('p', { class: 'metrics' },
        fact(shown(record?.ms ?? null, duration), 'total'), fact(shown(usage.calls), usage.calls === 1 ? 'model call' : 'model calls'),
        fact(shown(usage.input), 'tokens in'), fact(shown(usage.output), 'tokens out')),
      h('p', { class: 'metrics' }, fact(family(source.media_type).label, 'file'), fact(bytes(source.size), 'size'), fact(shown(source.units), source.units === 1 ? 'unit' : 'units'),
        fact(pictures === undefined ? '…' : shown(pictures), pictures === 1 ? 'picture' : 'pictures')),
      h('p', { class: 'metric-notes muted' }, importNotes(source).join(' '))));
}

/** 標題是真正的 button，aria-sort 說明目前的順序。 */
const head = (sort) => h('thead', {}, h('tr', {}, COLUMNS.map(({ id, label }) => {
  const active = sort.column === id;
  const order = active ? (sort.descending ? 'descending' : 'ascending') : 'none';
  return h('th', { scope: 'col', class: `col-${id}`, 'aria-sort': order },
    h('button', { type: 'button', class: 'sort', dataset: { sort: id } }, label, h('i', { class: 'arrow', 'aria-hidden': 'true' }, active ? (sort.descending ? '↓' : '↑') : '↕')));
}), h('th', { scope: 'col', class: 'col-more' }, h('span', { class: 'sr-only' }, 'Import details'))));

function row(source, { selected, expanded }) {
  const type = family(source.media_type);
  const record = source.import;
  const usage = usageOf(source);
  const name = fileName(source.path);
  const cell = (id, label, ...content) => h('td', { class: `col-${id}`, 'data-label': label }, content);
  return h('tr', { dataset: { key: source.id }, class: ['file-row', source.id === selected && 'open'].filter(Boolean).join(' ') },
    h('td', { class: 'cell-main' }, h('a', { href: `#/sources/${encodeURIComponent(source.id)}`, 'aria-current': source.id === selected && 'true' },
      h('span', { class: `chip-ic bg-${type.color}` }, icon(type.icon)),
      h('span', { class: 'row-main' }, h('b', {}, name), h('span', { class: 'muted' }, source.path))),
    source.error && h('p', { class: `reason tone-${source.status === 'failed' ? 'red' : 'orange'}` }, source.error)),
    cell('type', 'Type', type.label), cell('size', 'Size', bytes(source.size)), cell('units', 'Units', shown(source.units)), cell('status', 'Status', sourceChip(source.status)),
    cell('imported', 'Imported', record?.finished_at ? when(record.finished_at) : NONE),
    cell('time', 'Total time', shown(record?.ms, duration), record?.cached > 0 && mark('Cached')),
    cell('calls', 'Model calls', shown(usage.calls)),
    cell('input', 'Tokens in', shown(usage.input), usage.partial && mark('Incomplete')),
    cell('output', 'Tokens out', shown(usage.output)),
    h('td', { class: 'col-more' }, h('button', {
      type: 'button', class: 'icon-btn more', dataset: { more: source.id }, 'aria-expanded': String(expanded), 'aria-controls': expanded && `import-${source.id}`,
      'aria-label': `Import details of ${name}`,
    }, icon('expand'))));
}

/** 按鈕的事件由外層處理，因為 patch 保留舊的節點，不會換上新的處理器。 */
const table = (sources, { sort, selected, expanded, pictures }) => h('div', { class: 'card table-card' }, h('table', { class: 'table files' },
  head(sort),
  h('tbody', {}, sources.map((source) => {
    const open = expanded.has(source.id);
    return [
      row(source, { selected, expanded: open }),
      open && h('tr', { class: 'details-row', id: `import-${source.id}`, dataset: { key: `${source.id} details` } },
        h('td', { colspan: COLUMNS.length + 1 }, details(source, pictures.get(source.id)?.count))),
    ];
  }))));

const choices = (label, all, options) => {
  const node = h('select', { 'aria-label': label }, h('option', { value: '' }, all), options.map(([value, text]) => h('option', { value }, text)));
  return node;
};

/**
 * 工具列只建立一次，所以清單更新時，搜尋的文字與 focus 不會改變。
 * update(sources)：換上新的檔案；select(id)：標示目前在面板開啟的檔案。
 */
export function createFilesTable(data) {
  const filters = { query: '', type: '', status: '' };
  const sort = { column: null, descending: false };
  const expanded = new Set();
  const pictures = new Map(); // source id → { units, count }
  let sources = null;
  let selected = null;

  const change = (update) => (event) => { update(event.target.value); paint(); };
  const search = h('input', { type: 'search', class: 'search', placeholder: 'Search by name or folder', 'aria-label': 'Search files by name or folder', autocomplete: 'off', spellcheck: 'false' });
  search.addEventListener('input', change((value) => { filters.query = value; }));
  const type = choices('File type', 'All types', Object.entries(FAMILIES).map(([id, { label }]) => [id, label]));
  type.addEventListener('change', change((value) => { filters.type = value; }));
  const status = choices('Status', 'All statuses', Object.entries(SOURCE_STATUS).map(([id, { label }]) => [id, label]));
  status.addEventListener('change', change((value) => { filters.status = value; }));
  const clear = button('Clear', () => {
    Object.assign(filters, { query: '', type: '', status: '' });
    for (const control of [search, type, status]) control.value = '';
    paint();
    search.focus();
  });
  const amount = h('p', { class: 'muted amount', role: 'status' });
  // 欄位放不下時沒有全部的標題可以按，所以用選單排序。
  const order = choices('Sort by', 'Original order', COLUMNS.map(({ id, label }) => [id, label]));
  order.addEventListener('change', change((value) => { Object.assign(sort, { column: value || null, descending: false }); }));
  const direction = button('Ascending', () => { sort.descending = !sort.descending; paint(); });
  const body = h('div', {
    onclick: (event) => {
      const target = event.target.closest('[data-sort], [data-more], [data-clear]');
      if (!target) return;
      const { sort: column, more } = target.dataset;
      if (column) Object.assign(sort, { column, descending: sort.column === column && !sort.descending });
      else if (more) toggle(more);
      else clear.click();
      paint();
    },
  });

  function toggle(id) {
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
  }

  /** import 沒有圖片數，所以展開時由證據單元計算。重新匯入後單元可能改變，要再讀取一次。 */
  function loadPictures(source) {
    const version = `${source.status} ${source.units} ${source.import?.finished_at}`;
    if (pictures.get(source.id)?.version === version) return;
    const entry = { version, count: undefined };
    pictures.set(source.id, entry);
    data.listUnits(source.id).then((units) => new Set(units.map((u) => u.asset_id).filter(Boolean)).size, () => null)
      .then((found) => { entry.count = found; paint(); });
  }

  function paint() {
    if (!sources) return;
    const list = sortFiles(filterFiles(sources, filters), sort);
    const filtering = Boolean(filters.query.trim() || filters.type || filters.status);
    for (const source of list) if (expanded.has(source.id)) loadPictures(source);
    const text = `${number(list.length)} of ${count(sources.length, 'file')}`;
    if (amount.textContent !== text) amount.textContent = text;
    clear.disabled = !filtering;
    order.value = sort.column ?? '';
    direction.disabled = !sort.column;
    replace(direction, sort.descending ? 'Descending' : 'Ascending');
    const unrecorded = list.some((s) => ['indexed', 'partial'].includes(s.status) && s.import?.finished_at !== null && usageOf(s).calls === null);
    patch(body, list.length ? [
      table(list, { sort, selected, expanded, pictures }),
      unrecorded && h('p', { class: 'muted table-note' }, `“${NONE}” under model calls and tokens means the import did not record them for each file.`),
    ] : h('div', { class: 'card' }, sources.length
      ? h('div', { class: 'state' }, h('strong', {}, 'No files match'), h('span', {}, 'Try another word, or clear the search and filters.'),
        h('button', { type: 'button', class: 'btn', dataset: { clear: '' } }, 'Clear search and filters'))
      : empty('No files yet', 'Upload a file to turn it into evidence.')));
    toolbar.hidden = !sources.length;
  }

  const toolbar = h('div', { class: 'files-bar', role: 'search', 'aria-label': 'Find files' },
    search, type, status, clear, amount, h('div', { class: 'order' }, h('span', { class: 'muted', 'aria-hidden': 'true' }, 'Sort by'), order, direction));
  return {
    node: h('div', { class: 'files-list' }, toolbar, body),
    update(next) { sources = next; paint(); },
    select(id) { selected = id; paint(); },
  };
}
