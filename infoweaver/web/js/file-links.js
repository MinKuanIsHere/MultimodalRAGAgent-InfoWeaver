// 一個檔案的 Links 分頁：上方是以它為中心的關聯圖，下方是相同內容的清單。
import { h, icon, replace } from './dom.js';
import { fileName } from './format.js';
import { fileLayout } from './graph-layout.js';
import { drawGraph } from './link-graph.js';
import { WEAK, linkType, seenFrom } from './links.js';
import { empty, failure, loading, notice } from './ui.js';

const OFF = ['Links are not available', 'This service does not build links between files. The LINKS setting turns them on.'];
const NONE = ['No links to other files', 'The rules found nothing that this file shares with another one. It can still be related in a way the rules do not see.'];
const BUILDING = ['Links are being built', 'They appear here by themselves. The file can already be searched and cited.'];

/**
 * onOpen(sourceId, unitId) 開啟另一個檔案與依據的單元；onOwn(unitId) 選取這個檔案裡的依據。
 * onCount(數量或 null) 更新分頁的名稱。回傳 { node, stop }。
 */
export function createFileLinks(data, links, source, { onOpen, onOwn, onCount }) {
  const drawing = h('div', { class: 'graph-box' });
  const node = h('div', { class: 'links-pane', tabindex: 0, role: 'group', 'aria-label': 'Links to other files' }, loading());
  const names = new Map([[source.id, fileName(source.path)]]);
  const nameOf = (id) => names.get(id) ?? id;
  let found = null; // links.of() 的結果
  let signature = '';
  let width = 0;
  let stopped = false;

  /** 圖依分頁的寬度排列，所以面板加寬或變窄時重新畫。 */
  function draw() {
    if (!found?.links.length || !drawing.clientWidth) return;
    width = drawing.clientWidth;
    const others = found.links.map((link) => seenFrom(link, source.id).other);
    const pick = (id) => { const end = others.find((other) => other.source_id === id); if (end) onOpen(id, end.unit_id); };
    const graph = drawGraph(fileLayout(source.id, others.map((end) => end.source_id), width), found.links, { nameOf, onPick: pick, star: true });
    graph.select(source.id);
    replace(drawing, graph.node);
  }

  function row(link) {
    const { own, other, label } = seenFrom(link, source.id);
    const quote = (text, end, name, onclick) => h('div', {}, h('dt', {}, text),
      h('dd', {}, h('button', { type: 'button', class: 'quote', 'aria-label': `Open the evidence in ${name}: ${end.evidence}`, dataset: { unit: end.unit_id }, onclick }, end.evidence)));
    const open = () => onOpen(other.source_id, other.unit_id);
    return h('li', { class: link.type === WEAK ? 'weak' : null, dataset: { link: link.id } },
      h('button', { type: 'button', class: 'link-file', onclick: open }, h('b', {}, nameOf(other.source_id)), icon('right')),
      h('p', { class: 'link-why' }, h('span', { class: 'link-type', title: linkType(link.type).text }, label), h('span', {}, link.reason)),
      h('dl', {}, quote('In this file', own, 'this file', () => onOwn(own.unit_id)), quote('In that file', other, nameOf(other.source_id), open)));
  }

  function paint() {
    const { status, error } = links.state;
    const next = JSON.stringify([found, status === 'building', status === 'failed' && error]);
    if (next === signature) return;
    signature = next;
    const building = status === 'building' || ['queued', 'parsing'].includes(source.status);
    onCount(found.off || found.note || building && !found.links.length ? null : found.links.length);
    if (found.off) return void replace(node, empty(...OFF));
    if (found.note) return void replace(node, empty('Links are not shown here', found.note));
    const failed = status === 'failed' && notice('red', h('p', {}, `Links could not be built after the last import. ${error}`),
      found.links.length > 0 && h('p', {}, 'These are the links from before.'));
    if (!found.links.length) return void replace(node, failed, empty(...(building ? BUILDING : NONE)));
    const directed = found.links.some((link) => link.directed);
    replace(node, failed, building && h('p', { class: 'muted links-note' }, 'Links are being built again. These are the links from before.'), drawing,
      h('p', { class: 'muted links-note' }, 'Found by fixed rules, without a model. Strongest first.',
        directed && ' An arrow points to the file that is mentioned, or to the earlier email.'),
      h('ul', { class: 'link-list' }, found.links.map(row)));
    width = 0;
    draw();
    return undefined;
  }

  async function load() {
    try {
      const next = await links.of(source.id);
      const ids = next.links.map((link) => seenFrom(link, source.id).other.source_id).filter((id) => !names.has(id));
      await Promise.all(ids.map((id) => data.getSource(id).then((other) => names.set(id, fileName(other.path)), () => {})));
      if (stopped) return;
      found = next;
      paint();
    } catch (error) {
      if (stopped || found) return; // 已經有內容時保留
      onCount(null);
      replace(node, failure(error, () => { replace(node, loading()); load(); }));
    }
  }

  const resized = new ResizeObserver(() => { if (drawing.clientWidth && drawing.clientWidth !== width) requestAnimationFrame(draw); });
  resized.observe(drawing);
  // 整個檔案庫的 link 重新讀取時，這個檔案的也可能已經改變。
  let seen = links.state.links;
  const unwatch = links.watch((state) => {
    if (state.links !== seen) { seen = state.links; load(); } else if (found) paint();
  });
  load();
  return { node, stop: () => { stopped = true; resized.disconnect(); unwatch(); } };
}
