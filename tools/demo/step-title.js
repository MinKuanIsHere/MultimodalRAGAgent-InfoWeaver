// 每個步驟的狀態文字，例如「Reading page 7」。只使用工具事件的參數與證據單元的位置，不加入推測。
import { h } from '../../infoweaver/web/js/dom.js';
import { clock, count } from '../../infoweaver/web/js/format.js';

/** 「00:09」→「0:09」 */
const at = (seconds) => clock(seconds).replace(/^0(\d:)/, '$1');

/** unit 是 null 時，表示沒有這個單元的資料，只說明工具做了什麼。 */
export function placeOf(unit) {
  const { page, t_start: start } = unit?.locator ?? {};
  if (page !== undefined && page !== null) return `page ${page}`;
  if (start !== undefined && start !== null) return unit.kind === 'frame' ? `the frame at ${at(start)}` : `the transcript at ${at(start)}`;
  if (unit?.kind === 'image') return 'the picture';
  return unit ? 'the text' : 'an evidence unit';
}

export function statusText({ tool, args }, unit = null) {
  if (tool === 'start') return 'Starting the run';
  if (tool === 'search') return 'Searching the library';
  if (tool === 'read') return `Reading ${placeOf(unit)}`;
  if (tool === 'view') return Array.isArray(args.region) ? `Zooming in on ${placeOf(unit)}` : `Looking at ${placeOf(unit)}`;
  if (tool === 'submit') {
    if (args.status === 'insufficient') return 'Reporting that the evidence is not enough';
    return Array.isArray(args.citations) ? `Submitting the answer with ${count(args.citations.length, 'citation')}` : 'Submitting the answer';
  }
  return String(tool);
}

/** createRunView 的 stepTitle：位置在讀到單元後補上。 */
export function stepTitle(step, describe) {
  const node = h('span', {}, statusText(step));
  const id = step.args.unit_id ?? step.result?.unit_ids[0];
  if (['read', 'view'].includes(step.tool) && id) describe(String(id), (_, unit) => { node.textContent = statusText(step, unit); });
  return node;
}
