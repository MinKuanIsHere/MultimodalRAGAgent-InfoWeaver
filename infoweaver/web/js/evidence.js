// 轉換後的內容：證據單元與 Markdown 兩種檢視，選取的位置共用；第三個分頁是和其他檔案的 link。平台的面板和 Demo 都使用這裡。
import { h, replace } from './dom.js';
import { createFileLinks } from './file-links.js';
import { count, number } from './format.js';
import { splitMarkdown } from './markdown.js';
import { failure, loading } from './ui.js';
import { createMarkdownList, createUnitList } from './units.js';

const VIEWS = [['evidence', 'Evidence'], ['markdown', 'Markdown'], ['links', 'Links']];
let chosen = 'evidence'; // 換檔案時維持上次的檢視
let chosenText = 'evidence'; // 要看某個單元時使用的檢視，不會是 Links

/**
 * onSelect(unit) 在使用者選取單元或一段 Markdown 時呼叫。links 是 createLinks() 的結果；
 * onOpen(sourceId, unitId) 在使用者從 Links 開啟另一個檔案時呼叫。
 * 回傳 { node, select(unit), reveal({ unit, tab }), selected, stop }。select 只改變選取的位置；reveal 也切換到看得到的分頁。
 */
export function createEvidence(data, source, units, { onSelect, links, onOpen }) {
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  let selected = null;
  let view = null;
  let left = null; // 切換到 Links 以前的檢視、選取的單元與捲動位置
  const pick = ({ id }) => {
    const unit = byId.get(id);
    if (!unit) return;
    selected = unit;
    onSelect(unit);
  };
  const list = createUnitList(units, { onSelect: pick, emptyText: source.error ?? undefined });
  const slot = h('div', { class: 'markdown-view' });
  let converted = null; // 第一次切換時才讀取
  let stopped = false;

  async function loadMarkdown() {
    replace(slot, loading());
    try {
      const segments = splitMarkdown(await data.getMarkdown(source.id), source.id);
      if (stopped) return;
      converted = createMarkdownList(segments, { onSelect: pick });
      replace(slot, converted.node);
      if (selected) converted.select(selected.id);
    } catch (error) {
      replace(slot, failure(error, loadMarkdown));
    }
  }

  const amountOfLinks = h('span', { class: 'tab-count' });
  const related = createFileLinks(data, links, source, {
    onOpen,
    onOwn: (id) => {
      if (!byId.has(id)) return;
      pick({ id });
      reveal({ unit: byId.get(id) });
    },
    onCount: (value) => { amountOfLinks.textContent = value === null ? '' : ` ${number(value)}`; },
  });

  const buttons = VIEWS.map(([id, label]) => h('button', { type: 'button', dataset: { view: id }, onclick: () => show(id) }, label, id === 'links' && amountOfLinks));
  const scroller = (id) => (id === 'markdown' ? converted : list)?.node;
  function show(next) {
    if (next === 'links' && view && view !== 'links') left = { view, selected, top: scroller(view)?.scrollTop ?? 0 };
    const from = view;
    view = next;
    chosen = next;
    if (next !== 'links') chosenText = next;
    VIEWS.forEach(([id], i) => buttons[i].setAttribute('aria-pressed', String(id === next)));
    list.node.hidden = next !== 'evidence';
    slot.hidden = next !== 'markdown';
    related.node.hidden = next !== 'links';
    if (next === 'links') return;
    if (next === 'markdown' && !slot.childElementCount) loadMarkdown();
    // 隱藏時無法捲動，所以顯示後再移到選取的位置。只是看過 Links 時，回到原本捲動的位置。
    else if (from === 'links' && left?.view === next && left.selected === selected) { if (scroller(next)) scroller(next).scrollTop = left.top; }
    else if (selected) (next === 'markdown' ? converted : list)?.select(selected.id);
  }

  function select(unit) {
    selected = unit;
    list.select(unit.id);
    converted?.select(unit.id);
  }
  function reveal({ unit, tab }) {
    if (unit && !tab) left = null; // 要看的是這個單元，不是原本的位置
    if (unit && unit !== selected) select(unit);
    if (tab) show(tab);
    else if (unit) show(chosenText);
  }

  // Demo 只收錄一部分單元時，同時說明總數。
  const partial = data.mode === 'embedded' && source.units > units.length;
  const amount = partial ? `${number(units.length)} of ${count(source.units, 'evidence unit')}` : count(units.length, 'evidence unit');
  const node = h('div', { class: 'evidence-pane' },
    h('div', { class: 'view-bar' }, h('div', { class: 'segmented', role: 'group', 'aria-label': 'Converted content and links' }, buttons),
      h('h3', {}, amount), partial && h('span', { class: 'muted' }, 'The rest is not included in the demo')),
    list.node, slot, related.node);
  show(chosen);

  return {
    node,
    select,
    reveal,
    get selected() { return selected; },
    stop() {
      stopped = true;
      list.stop();
      converted?.stop();
      related.stop();
    },
  };
}
