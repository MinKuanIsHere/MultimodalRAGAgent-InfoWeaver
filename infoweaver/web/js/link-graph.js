// 畫出檔案與它們之間的 link。Sources 的總覽和檔案旁的 Links 分頁都使用這裡。
// 檔案是 button，線是 SVG，類型是線上的文字。相同內容的清單由各頁提供，所以圖中的按鈕不佔用 Tab 的順序。
import { h } from './dom.js';
import { edgeOf } from './graph-layout.js';
import { WEAK, seenFrom } from './links.js';

const SVG = 'http://www.w3.org/2000/svg';
const LABEL = { height: 18, letter: 6.1, padding: 12 };
const ARROW = 7;

function svg(tag, attributes) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

const wide = (letter) => (/[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\ufe30-\uffef]/.test(letter) ? 2 : 1);
const cut = (letters, room) => {
  const kept = [];
  for (const letter of letters) {
    room -= wide(letter);
    if (room < 0) break;
    kept.push(letter);
  }
  return kept;
};
/** 檔名常常只有結尾不同，所以太長時省略中間。完整的檔名在 title 與清單。 */
export function shortName(name, room) {
  const letters = [...String(name)];
  if (letters.reduce((sum, letter) => sum + wide(letter), 0) <= room) return String(name);
  const end = Math.floor(room * 0.4);
  return `${cut(letters, room - end - 1).join('').trimEnd()}…${cut(letters.reverse(), end).reverse().join('').trimStart()}`;
}

/** 從 a 往 b 的箭頭，尖端在 b。 */
function arrow(a, b) {
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const [x, y] = [(b.x - a.x) / length * ARROW, (b.y - a.y) / length * ARROW];
  return `M${b.x - x - y * 0.6} ${b.y - y + x * 0.6}L${b.x} ${b.y}L${b.x - x + y * 0.6} ${b.y - y - x * 0.6}`;
}

const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** 線中間的位置；會蓋住檔案或其他文字時，沿著線往兩端找。 */
function labelPlace(text, a, b, taken) {
  const width = text.length * LABEL.letter + LABEL.padding;
  const at = (t) => ({ x: a.x + (b.x - a.x) * t - width / 2, y: a.y + (b.y - a.y) * t - LABEL.height / 2, width, height: LABEL.height });
  const place = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8].map(at).find((box) => !taken.some((other) => overlaps(box, other))) ?? at(0.5);
  taken.push(place);
  return { x: place.x + width / 2, y: place.y + LABEL.height / 2 };
}

/**
 * layout：{ nodes, width, height }；nameOf(id) 是檔名；onPick(id) 在點選檔案時呼叫。
 * star：第一個檔案在左邊，其他的在右邊，線先彎到同一列再往右，文字放在平的部分。
 * 回傳 { node, select(id) }：只突出這個檔案的 link，並在線上標示類型。
 */
export function drawGraph({ nodes, width, height }, links, { nameOf, onPick, star = false }) {
  const at = new Map(nodes.map((item) => [item.id, item]));
  const lines = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
  const labels = h('div', { 'aria-hidden': 'true' });
  const buttons = new Map(nodes.map(({ id, ...box }) => [id, h('button', {
    type: 'button', class: 'graph-file', tabindex: -1, title: nameOf(id), dataset: { source: id }, onclick: () => onPick(id),
    style: { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` },
  }, h('span', {}, shortName(nameOf(id), Math.floor((box.width - 18) / 6.4) * 2 - 3)))]));

  const drawn = links.map((link) => {
    const [from, to] = link.ends.map((end) => at.get(end.source_id));
    let [a, b] = [edgeOf(from, to), edgeOf(to, from)];
    let path = `M${a.x} ${a.y}L${b.x} ${b.y}`;
    if (star) {
      const center = nodes[0];
      const other = from === center ? to : from;
      const left = { x: center.x + center.width, y: center.y + center.height / 2 };
      const right = { x: other.x, y: other.y + other.height / 2 };
      const bend = left.x + (right.x - left.x) * 0.2;
      path = `M${left.x} ${left.y}C${bend} ${left.y} ${left.x} ${right.y} ${bend} ${right.y}L${right.x} ${right.y}`;
      const flat = { x: bend, y: right.y };
      [a, b] = from === center ? [flat, right] : [{ x: left.x + 10, y: left.y }, left];
    }
    const line = svg('g', { class: `graph-line${link.type === WEAK ? ' weak' : ''}` });
    line.append(svg('path', { d: path }));
    if (link.directed) line.append(svg('path', { class: 'graph-tip', d: arrow(a, b) }));
    lines.append(line);
    return { link, line, from, to };
  });

  function select(id) {
    const near = new Set([id]);
    const taken = [...nodes];
    labels.replaceChildren();
    for (const { link, line, from, to } of drawn) {
      const own = id !== null && link.ends.some((end) => end.source_id === id);
      line.classList.toggle('on', own);
      if (!own) continue;
      lines.append(line); // 突出的線畫在其他線的上面
      for (const end of link.ends) near.add(end.source_id);
      const text = seenFrom(link, id).label;
      const other = from.id === id ? to : from;
      const center = at.get(id);
      const place = star
        ? { x: center.x + center.width + (other.x - center.x - center.width) * 0.58, y: other.y + other.height / 2 }
        : labelPlace(text, edgeOf(from, to), edgeOf(to, from), taken);
      labels.append(h('span', { class: `graph-type${link.type === WEAK ? ' weak' : ''}`, style: { left: `${place.x}px`, top: `${place.y}px` } }, text));
    }
    const known = id !== null && at.has(id);
    node.classList.toggle('picked', known);
    for (const [key, button] of buttons) {
      button.classList.toggle('on', known && near.has(key));
      button.classList.toggle('sel', key === id);
    }
  }

  const node = h('div', { class: `graph${star ? ' star' : ''}`, style: { width: `${width}px`, height: `${height}px` } }, lines, [...buttons.values()], labels);
  return { node, select, buttonOf: (id) => buttons.get(id) ?? null };
}
