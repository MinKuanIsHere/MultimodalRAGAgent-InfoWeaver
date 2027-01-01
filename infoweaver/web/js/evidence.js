// 轉換後的內容：證據單元與 Markdown 兩種檢視，選取的位置共用。平台的面板和 Demo 都使用這裡。
import { h, replace } from './dom.js';
import { count, number } from './format.js';
import { splitMarkdown } from './markdown.js';
import { failure, loading } from './ui.js';
import { createMarkdownList, createUnitList } from './units.js';

const VIEWS = [['evidence', 'Evidence'], ['markdown', 'Markdown']];
let chosen = 'evidence'; // 換檔案時維持上次的檢視

/** onSelect(unit) 在使用者選取單元或一段 Markdown 時呼叫。回傳 { node, select(unit), stop }。 */
export function createEvidence(data, source, units, { onSelect }) {
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  let selected = null;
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

  const buttons = VIEWS.map(([id, label]) => h('button', { type: 'button', onclick: () => show(id) }, label));
  function show(view) {
    chosen = view;
    VIEWS.forEach(([id], i) => buttons[i].setAttribute('aria-pressed', String(id === view)));
    list.node.hidden = view !== 'evidence';
    slot.hidden = view !== 'markdown';
    if (view === 'markdown' && !slot.childElementCount) loadMarkdown();
    // 隱藏時無法捲動，所以顯示後再移到選取的位置。
    else if (selected) (view === 'markdown' ? converted : list)?.select(selected.id);
  }

  // Demo 只收錄一部分單元時，同時說明總數。
  const partial = data.mode === 'embedded' && source.units > units.length;
  const amount = partial ? `${number(units.length)} of ${count(source.units, 'evidence unit')}` : count(units.length, 'evidence unit');
  const node = h('div', { class: 'evidence-pane' },
    h('div', { class: 'view-bar' }, h('div', { class: 'segmented', role: 'group', 'aria-label': 'Converted content' }, buttons),
      h('h3', {}, amount), partial && h('span', { class: 'muted' }, 'The rest is not included in the demo')),
    list.node, slot);
  show(chosen);

  return {
    node,
    select(unit) {
      selected = unit;
      list.select(unit.id);
      converted?.select(unit.id);
    },
    stop() {
      stopped = true;
      list.stop();
      converted?.stop();
    },
  };
}
