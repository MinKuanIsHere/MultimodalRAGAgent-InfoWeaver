// Sources › Links：整個檔案庫的關聯圖，以及相同內容的清單。點選檔案後在面板開啟它的 Links 分頁。
import { h, icon, replace } from './dom.js';
import { count, fileName, number } from './format.js';
import { libraryLayout } from './graph-layout.js';
import { drawGraph } from './link-graph.js';
import { LINK_TYPES, WEAK, linkType, sourceHash, strongestFirst } from './links.js';
import { button, chip, empty, failure, loading, notice } from './ui.js';

const NARROW = '(max-width: 760px)';
const toFile = (id, unit) => sourceHash(id, unit ? { unit, view: 'links' } : { tab: 'links', view: 'links' });

/** 匯入後的狀態：正在建立、完成數量或失敗原因。匯入本身已經完成，所以和匯入的狀態分開顯示。 */
export function linkStatus({ status, links, error, result }) {
  if (status === 'building') return h('p', { class: 'link-status' }, chip('Linking', 'blue'), h('span', {}, 'Building links between files. The imported files are ready to use.'));
  if (status === 'failed') {
    return notice('red', h('p', {}, `The import is complete, but the links between files could not be built. ${error}`),
      links.length > 0 && h('p', {}, `The ${count(links.length, 'link')} from before ${links.length === 1 ? 'is' : 'are'} still shown.`));
  }
  if (status !== 'ready' || !result) return null;
  return h('p', { class: 'link-status' }, chip('Linked', 'green'), h('span', {}, `${count(result.links, 'link')} found among ${count(result.files, 'file')} after the last import.`));
}

/** 回傳 { node, update(sources), select(id), stop }。 */
export function createLibraryLinks(links) {
  const narrow = matchMedia(NARROW);
  const shownTypes = new Map(); // 使用者選過的類型；沒有選過時，只有 same_day 隱藏
  const visible = (type) => shownTypes.get(type) ?? type !== WEAK;
  const names = new Map();
  let form = narrow.matches ? 'list' : 'graph';
  let sources = [];
  let selected = null;
  let graph = null;
  let drawn = '';

  const node = h('div', { class: 'library-links' });
  const filters = h('div', { class: 'type-filters', role: 'group', 'aria-label': 'Link types' });
  const hidden = h('p', { class: 'muted hidden-links', role: 'status' });
  const forms = ['graph', 'list'].map((id) => h('button', { type: 'button', dataset: { form: id }, onclick: () => { form = id; drawn = ''; paint(); } }, id === 'graph' ? 'Graph' : 'List'));
  const content = h('div');
  const bar = h('div', { class: 'links-bar' }, filters, h('div', { class: 'segmented', role: 'group', 'aria-label': 'Show links as' }, forms));
  const nameOf = (id) => names.get(id) ?? id;

  filters.addEventListener('click', (event) => {
    const type = event.target.closest('[data-type]')?.dataset.type;
    if (!type) return;
    shownTypes.set(type, !visible(type));
    paint();
  });

  function paintFilters(all) {
    const amounts = new Map(Object.keys(LINK_TYPES).map((type) => [type, 0]));
    for (const { type } of all) amounts.set(type, (amounts.get(type) ?? 0) + 1);
    const present = [...amounts].filter(([, amount]) => amount > 0);
    const signature = JSON.stringify(present);
    if (filters.dataset.signature !== signature) {
      filters.dataset.signature = signature;
      replace(filters, present.map(([type, amount]) => h('button', { type: 'button', class: 'type-filter', title: linkType(type).text, dataset: { type } },
        linkType(type).label, h('b', {}, number(amount)))));
    }
    for (const control of filters.children) control.setAttribute('aria-pressed', String(visible(control.dataset.type)));
    const off = present.filter(([type]) => !visible(type));
    const total = off.reduce((sum, [, amount]) => sum + amount, 0);
    hidden.textContent = total ? `${count(total, 'link')} hidden: ${off.map(([type, amount]) => `${number(amount)} ${linkType(type).label.toLowerCase()}`).join(', ')}.` : 'No links are hidden.';
  }

  const ends = (link) => link.ends.map((end) => h('div', { class: 'pair-end' },
    h('a', { class: 'pair-file', href: toFile(end.source_id) }, nameOf(end.source_id)),
    h('a', { class: 'quote', href: toFile(end.source_id, end.unit_id), 'aria-label': `Open the evidence in ${nameOf(end.source_id)}: ${end.evidence}`, dataset: { unit: end.unit_id } }, end.evidence)));
  const row = (link) => {
    const [first, second] = ends(link);
    return h('li', { class: link.type === WEAK ? 'weak' : null, dataset: { link: link.id } },
      h('p', { class: 'link-why' }, h('span', { class: 'link-type', title: linkType(link.type).text }, linkType(link.type).label), h('span', {}, link.reason)),
      h('div', { class: 'pair' }, first, h('span', { class: 'pair-sign' }, icon(link.directed ? 'arrow' : 'both'), h('span', { class: 'sr-only' }, link.directed ? 'points to' : 'and')), second));
  };

  function mark({ scroll = false } = {}) {
    graph?.select(selected);
    for (const item of content.querySelectorAll('[data-link]')) {
      item.classList.toggle('sel', links.state.links.some((link) => link.id === item.dataset.link && link.ends.some((end) => end.source_id === selected)));
    }
    const box = scroll && graph?.buttonOf(selected);
    if (!box) return;
    // 只捲動圖的範圍，不移動整頁。
    const area = content.querySelector('.graph-scroll');
    const [frame, target] = [area.getBoundingClientRect(), box.getBoundingClientRect()];
    if (target.left < frame.left || target.right > frame.right) area.scrollLeft += target.left - frame.left - (frame.width - target.width) / 2;
  }

  function body(list) {
    graph = null;
    if (!list.length) return h('div', { class: 'card' }, empty('No links of the selected types', 'Turn on another type above.'));
    if (form === 'list') return h('ul', { class: 'card link-list library', 'aria-label': 'Links between files' }, list.map(row));
    graph = drawGraph(libraryLayout(list), list, { nameOf, onPick: (id) => { location.hash = toFile(id); } });
    return [
      h('div', { class: 'card graph-scroll', tabindex: 0, role: 'group', 'aria-label': 'Graph of links between files. The list shows the same links.' }, graph.node),
      h('p', { class: 'muted links-note' }, 'Select a file to highlight its links and see the reasons. An arrow points to the file that is mentioned, or to the earlier email.'),
    ];
  }

  function paint() {
    const { status, links: all, error } = links.state;
    const show = (key, ...children) => { if (drawn !== key) { drawn = key; graph = null; replace(node, children); } };
    if (status === 'loading' && !all.length) return show('loading', loading());
    if (status === 'error') return show(`error ${error}`, failure({ message: error }, () => { drawn = ''; replace(node, loading()); links.load(); }));
    if (status === 'off') return show('off', h('div', { class: 'card' }, empty('Links are not available', 'This service does not build links between files. The LINKS setting turns them on.')));
    if (!all.length) {
      return show(`none ${status}`, h('div', { class: 'card' }, status === 'building'
        ? empty('Links are being built', 'They appear here by themselves. The files can already be searched and cited.')
        : empty('No links yet', sources.length ? 'The rules found nothing that two of these files share.' : 'Links are built after files are imported.')));
    }
    const list = strongestFirst(all.filter((link) => visible(link.type)));
    paintFilters(all);
    forms.forEach((control) => control.setAttribute('aria-pressed', String(control.dataset.form === form)));
    const linked = new Set(list.flatMap((link) => link.ends.map((end) => end.source_id)));
    const signature = JSON.stringify([form, list, [...linked].map(nameOf)]);
    if (drawn !== signature) {
      drawn = signature;
      replace(content, body(list));
      const rest = sources.length - linked.size;
      replace(node, bar, hidden, h('p', { class: 'muted links-note' }, `${count(list.length, 'link')} between ${count(linked.size, 'file')}. `,
        rest > 0 && `${count(rest, 'other file')} ${rest === 1 ? 'has' : 'have'} no link of the types shown. `,
        'Links are found by fixed rules, without a model. They can be missing or point to a coincidence.'), content);
    }
    mark();
    return undefined;
  }

  const unwatch = links.watch(paint);
  paint();
  return {
    node,
    update(next) {
      sources = next;
      for (const { id, path } of next) names.set(id, fileName(path));
      paint();
    },
    select(id) {
      if (id === selected) return;
      selected = id;
      // 面板開啟後，圖的寬度會改變。
      mark();
      requestAnimationFrame(() => mark({ scroll: true }));
    },
    stop: unwatch,
  };
}
