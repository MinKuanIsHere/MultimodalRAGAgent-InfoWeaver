// 一個檔案的證據單元，以及轉換後的 Markdown。最長的檔案有上千個單元，所以只畫出目前附近的部分，捲動時再增加。
import { h, icon, replace } from './dom.js';
import { ORIGINS, UNIT_KINDS, locatorLabel, lookup, number } from './format.js';
import { renderMarkdown } from './markdown.js';
import { empty } from './ui.js';

const BATCH = 30;

/**
 * 分批畫出的清單。items 都有 id；card(item, choose) 回傳 li，裡面的 .unit-head 是選取的按鈕。
 * onSelect(item) 在使用者選取時呼叫。node 是捲動區。
 */
export function createBatchList(items, { card, label, onSelect, whenEmpty }) {
  const list = h('ol', { class: 'units-list' });
  const before = h('div', { class: 'more' });
  const after = h('div', { class: 'more' });
  const node = h('div', { class: 'units', tabindex: 0, role: 'group', 'aria-label': label }, before, list, after);
  let first = 0;
  let end = 0;
  let selected = null;

  const cards = (from, to) => items.slice(from, to).map((item) => {
    const drawn = card(item, () => { select(item.id, { scroll: false }); onSelect?.(item); });
    drawn.dataset.unit = item.id ?? '';
    paint(drawn);
    return drawn;
  });
  function paint(drawn) {
    const active = selected !== null && drawn.dataset.unit === selected;
    drawn.classList.toggle('sel', active);
    drawn.querySelector('.unit-head')?.setAttribute('aria-pressed', String(active));
  }
  function notes() {
    before.hidden = first === 0;
    after.hidden = end >= items.length;
    before.textContent = `${number(first)} earlier`;
    after.textContent = `${number(items.length - end)} more`;
  }
  function render(around) {
    first = Math.max(0, around - 3);
    end = Math.min(items.length, first + BATCH);
    replace(list, cards(first, end));
    notes();
  }
  /** 接近頭尾時增加一批；在前面增加時，正在看的內容不會移動。 */
  function extend(entries) {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      if (target === after && end < items.length) {
        const to = Math.min(items.length, end + BATCH);
        list.append(...cards(end, to));
        end = to;
      } else if (target === before && first > 0) {
        const from = Math.max(0, first - BATCH);
        const anchor = list.firstElementChild;
        const top = anchor.getBoundingClientRect().top;
        list.prepend(...cards(from, first));
        first = from;
        node.scrollTop += anchor.getBoundingClientRect().top - top;
      }
      notes();
      observer.unobserve(target); // 增加後仍在畫面內時，重新觀察才會再通知
      observer.observe(target);
    }
  }
  const observer = new IntersectionObserver(extend, { root: node, rootMargin: '400px 0px' });

  function select(id, { scroll = true } = {}) {
    selected = id;
    const index = items.findIndex((item) => item.id === id);
    if (index >= 0 && (index < first || index >= end)) render(index);
    for (const drawn of list.children) paint(drawn);
    if (scroll && index >= 0) {
      const drawn = list.children[index - first];
      node.scrollTop += drawn.getBoundingClientRect().top - node.getBoundingClientRect().top - 8;
    }
  }

  // 面板加寬或變窄時文字會重新換行，選取的項目要留在看得到的位置。
  let width = 0;
  const resized = new ResizeObserver(() => {
    const changed = width > 0 && node.clientWidth > 0 && node.clientWidth !== width;
    width = node.clientWidth || width;
    if (changed && selected !== null) requestAnimationFrame(() => select(selected));
  });
  resized.observe(node);

  if (items.length) {
    render(0);
    observer.observe(before);
    observer.observe(after);
  } else {
    replace(node, whenEmpty);
  }
  return { node, select, stop: () => { observer.disconnect(); resized.disconnect(); } };
}

function unitCard(unit, choose) {
  const kind = lookup(UNIT_KINDS, unit.kind);
  return h('li', {},
    h('button', { type: 'button', class: 'unit-head', onclick: choose },
      icon(kind.icon), h('b', {}, kind.label), h('span', { class: 'place' }, locatorLabel(unit.locator)),
      h('span', { class: 'origin' }, ORIGINS[unit.origin] ?? unit.origin)),
    unit.locator?.heading && h('p', { class: 'unit-title' }, unit.locator.heading),
    renderMarkdown(unit.text), h('code', { class: 'unit-id' }, unit.id));
}

export const createUnitList = (units, { onSelect, emptyText = 'This file has not been processed yet.' } = {}) => createBatchList(units, {
  card: unitCard, label: 'Evidence units', onSelect, whenEmpty: empty('No evidence units', emptyText),
});

/** 一段 Markdown：開頭的圖片路徑與單元的註解照原文顯示，其餘畫成內容。點一段的任何位置都能選取。 */
function markdownCard({ id, locator, text }, choose) {
  const [, picture, rest] = /^(!\[[^\]\n]*\]\([^)\n]*\))?\s*([\s\S]*)$/.exec(text);
  return h('li', {
    onclick: id && ((event) => {
      if (!event.target.closest('button, a') && getSelection().isCollapsed) choose();
    }),
  },
  id && h('button', { type: 'button', class: 'unit-head', onclick: choose }, h('span', { class: 'place' }, locatorLabel(locator)), h('code', { class: 'origin' }, id)),
  picture && h('p', { class: 'md-source' }, picture),
  renderMarkdown(rest));
}

/** segments 來自 splitMarkdown()。 */
export const createMarkdownList = (segments, { onSelect }) => createBatchList(segments, {
  card: markdownCard, label: 'Converted Markdown', onSelect, whenEmpty: empty('No converted content', 'This file has not been processed yet.'),
});
