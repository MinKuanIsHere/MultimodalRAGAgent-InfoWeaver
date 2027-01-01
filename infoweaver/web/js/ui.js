// 各頁共用的小元件。
import { h, icon, patch, replace } from './dom.js';
import { AGENTS, RUN_STATUS, SOURCE_STATUS, elapsed, lookup, secondsSince } from './format.js';

/** 記住使用者的選擇。瀏覽器可能不允許儲存，這時每次都使用預設值。 */
export const remembered = (key) => ({
  read: () => { try { return localStorage.getItem(key); } catch { return null; } },
  write: (value) => { try { localStorage.setItem(key, value); } catch { /* 不影響使用 */ } },
});

export const chip =(label, tone = 'gray') => h('span', { class: `chip tone-${tone}` }, h('i', { class: 'dot' }), label);

const statusChip = (table) => (status) => {
  const { label, tone } = lookup(table, status);
  return chip(label, tone);
};
export const sourceChip = statusChip(SOURCE_STATUS);
export const runChip = statusChip(RUN_STATUS);

export function agentBadge(agent) {
  const { label, tone } = lookup(AGENTS, agent);
  return h('span', { class: 'agent' }, h('i', { class: `avatar bg-${tone}`, 'aria-hidden': 'true' }, label.slice(0, 1)), label);
}

/** 從某個時間到現在經過多久；app.js 每秒更新有 data-since 的元素。 */
export const since = (ts) => h('span', { class: 'since', dataset: { since: ts } }, elapsed(secondsSince(ts)));

export const pageHead = (title, lead, ...actions) => h('header', { class: 'page-head' },
  h('div', {}, h('h1', { tabindex: -1 }, title), lead && h('p', { class: 'lead' }, lead)),
  actions.length > 0 && h('div', { class: 'actions' }, actions));

export const button = (label, onclick, { iconName, ...props } = {}) =>
  h('button', { type: 'button', class: 'btn', onclick, ...props }, iconName && icon(iconName), label);

export const loading = (label = 'Loading…') =>
  h('div', { class: 'state', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), label);

export const empty = (title, detail, action) => h('div', { class: 'state' }, h('strong', {}, title), detail && h('span', {}, detail), action);

export const failure = (error, retry) => h('div', { class: 'state error', role: 'alert' },
  icon('alert', false), h('strong', {}, 'Could not load this'), h('span', {}, error.message), retry && button('Try again', retry));

export const notice = (tone, ...children) => h('div', { class: `notice tone-${tone}` }, icon('alert'), h('div', {}, children));

/** 顯示載入中 → 內容或錯誤；錯誤時可以重試。 */
export async function section(node, load, render) {
  replace(node, loading());
  try {
    replace(node, render(await load()));
  } catch (error) {
    replace(node, failure(error, () => section(node, load, render)));
  }
}

/**
 * 顯示共用狀態，之後只更新改變的部分。更新失敗時保留已有的內容，由頁首說明連線中斷。
 * update：內容自己有事件處理器與狀態時，由它更新，不使用 patch。
 */
export function liveSection(node, { updates, track }, render, { update = (state) => patch(node, render(state)) } = {}) {
  let shown = false;
  const paint = (state) => {
    if (shown) update(state);
    else replace(node, render(state));
    shown = true;
  };
  const start = async () => {
    replace(node, loading());
    try {
      const state = await updates.load();
      if (!shown) paint(state);
    } catch (error) {
      if (!shown) replace(node, failure(error, start));
    }
  };
  track(updates.watch({ onChange: paint }));
  start();
}
