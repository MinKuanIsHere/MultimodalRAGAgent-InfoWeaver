// 匯入與問答的耗時和模型用量。數字都來自事件，沒有回報的不會顯示成 0。
import { h } from './dom.js';
import { STAGES, count, duration, number } from './format.js';
import { since } from './ui.js';

/** 一個檔案的處理階段與耗時。 */
export function stageList(file) {
  const settled = file.status !== 'parsing';
  return h('ol', { class: 'stages' }, STAGES.map((stage) => {
    const done = file.stages[stage.id];
    let state = 'wait';
    let note = 'Not started';
    if (file.active === stage.id) [state, note] = ['active', 'In progress'];
    else if (done) [state, note] = ['done', duration(done.ms)];
    else if (settled) note = file.status === 'failed' ? 'Not finished' : 'Skipped';
    return h('li', { class: state, title: done?.detail }, h('i', { class: 'pip', 'aria-hidden': 'true' }), h('span', {}, stage.label), h('small', {}, note));
  }));
}

/** 數字在前、單位在後。value 是文字或節點。 */
export const metric = (value, label) => h('span', { class: 'metric' }, h('b', {}, value), ` ${label}`);

const unreportedCalls = ({ unreported }) => Object.values(unreported).reduce((sum, n) => sum + n, 0);

/** token 數。完全沒有回報時直接說明。 */
export function tokenMetrics(usage, { input, output } = usage) {
  if (!usage.calls) return [];
  if (unreportedCalls(usage) === usage.calls) return [h('span', { class: 'metric' }, 'Tokens not reported')];
  return [metric(number(input), 'tokens in'), metric(number(output), 'tokens out')];
}

/** 合計沒有包含哪些呼叫。 */
export const unreportedNote = (usage) => Object.entries(usage.unreported)
  .map(([model, calls]) => `Token totals leave out ${count(calls, 'call')} to ${model}, which reported no usage.`);

function reuseNote(reused) {
  if (!reused) return null;
  const { count: n, items, exact, certain } = reused;
  if (!certain) return `${number(n)} of ${count(items, 'description')} had no model call: cached or not readable.`;
  return exact
    ? `Cached: all ${count(items, 'description')} came from an earlier import, without calling the model.`
    : `Partly cached: at least ${number(n)} of ${count(items, 'description')} came from an earlier import.`;
}

/**
 * 一次匯入的總耗時、模型呼叫與 token。model 是 jobModel 的結果。
 * elapsed 預設是整個匯入的時間；startedAt 有值時表示還在執行，由頁面每秒更新。
 */
export function importMetrics(model, { elapsed = model.elapsed, startedAt = null } = {}) {
  const { usage, reused, earlierCalls } = model;
  const time = elapsed !== null ? metric(duration(elapsed), 'total') : startedAt && metric(since(startedAt), 'so far');
  const notes = [
    reuseNote(reused), ...unreportedNote(usage),
    usage.failed > 0 && `${count(usage.failed, 'model call')} failed.`,
    earlierCalls > 0 && `${count(earlierCalls, 'model call')} from an interrupted attempt not included.`,
  ].filter(Boolean);
  return [
    h('p', { class: 'metrics' }, time, metric(number(usage.calls), usage.calls === 1 ? 'model call' : 'model calls'), tokenMetrics(usage)),
    notes.length > 0 && h('p', { class: 'metric-notes muted' }, notes.join(' ')),
  ];
}
