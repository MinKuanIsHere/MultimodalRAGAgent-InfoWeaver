// 建立 DOM 的唯一入口。字串一律成為文字節點，所以外部內容不會被當成 HTML。
import { printable } from './format.js';

const SVG = 'http://www.w3.org/2000/svg';

function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : printable(child));
  }
  return node;
}

/** h('button', { class, onclick, dataset, ... }, ...children) */
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'style') Object.assign(node.style, value);
    else if (key === 'value') node.value = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  return append(node, children);
}

export function replace(node, ...children) {
  node.replaceChildren();
  return append(node, children);
}

/** 新舊節點如何配對：有 data-key 時看 key，否則看標籤與 class。 */
function identity(node) {
  if (node.nodeType !== Node.ELEMENT_NODE) return `#${node.nodeType}`;
  return node.dataset.key ? `${node.tagName} key ${node.dataset.key}` : `${node.tagName} ${node.getAttribute('class')}`;
}

function morph(current, next) {
  if (current.isEqualNode(next)) return;
  if (current.nodeType !== Node.ELEMENT_NODE) {
    current.data = next.data;
    return;
  }
  for (const { name } of [...current.attributes]) if (!next.hasAttribute(name)) current.removeAttribute(name);
  for (const { name, value } of next.attributes) {
    if (current.getAttribute(name) === value) continue;
    if (name === 'style') current.style.cssText = value; // CSP 不允許設定 style 屬性
    else current.setAttribute(name, value);
  }
  morphChildren(current, next);
}

function morphChildren(node, next) {
  const pool = new Map();
  for (const child of node.childNodes) {
    const key = identity(child);
    if (!pool.has(key)) pool.set(key, []);
    pool.get(key).push(child);
  }
  const pairs = [...next.childNodes].map((wanted) => [wanted, pool.get(identity(wanted))?.shift()]);
  const kept = new Set();
  for (const child of [...pool.values()].flat()) {
    // 使用者的 focus 還在這個項目上時，先保留到下一次更新。
    if (child.dataset?.key && child.contains(document.activeElement)) kept.add(child);
    else child.remove();
  }
  let cursor = node.firstChild;
  for (const [wanted, existing] of pairs) {
    while (kept.has(cursor)) cursor = cursor.nextSibling;
    if (existing) morph(existing, wanted);
    if (existing && existing === cursor) cursor = cursor.nextSibling;
    else node.insertBefore(existing ?? wanted, cursor);
  }
}

/**
 * 使用者已經往下捲動時，上方插入內容不會讓正在看的項目移動。
 * 瀏覽器內建的功能可能以標題為準，所以在捲動區（main）關閉，由這裡處理。
 */
function keepScroll(change) {
  const main = document.querySelector('main');
  const inView = (node) => {
    const { top } = node.getBoundingClientRect();
    return top >= 0 && top < window.innerHeight;
  };
  const anchor = main?.scrollTop > 0 && [document.activeElement, ...main.querySelectorAll('[data-key]')].find((node) => main.contains(node) && node !== main && inView(node));
  const before = anchor && anchor.getBoundingClientRect().top;
  change();
  if (anchor?.isConnected) main.scrollTop += anchor.getBoundingClientRect().top - before;
}

/**
 * 更新內容，但保留沒有改變的節點，所以 focus 與捲動位置不會改變。
 * 只用於沒有事件處理器的內容：配對到的舊節點不會換上新的處理器。
 */
export function patch(node, ...children) {
  const focused = node.contains(document.activeElement) ? document.activeElement : null;
  keepScroll(() => morphChildren(node, append(document.createElement('div'), children)));
  if (focused && document.activeElement !== focused) {
    (focused.isConnected ? focused : node.closest('main'))?.focus({ preventScroll: true });
  }
}

const ICONS = {
  home: 'm3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  files: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6',
  ask: 'M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5zM9 11h7M9 14h4',
  runs: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  units: 'M12 3 3 8l9 5 9-5zM3 13l9 5 9-5',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.9-4.9',
  read: 'M12 6c-2-1.6-5-2-9-2v14c4 0 7 .4 9 2 2-1.6 5-2 9-2V4c-4 0-7 .4-9 2zM12 6v14',
  view: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  submit: 'M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6zM8.500 12l2.500 2.500 4.500-5',
  model: 'M12 3v4M12 17v4M3 12h4M17 12h4M12 8.500 15.500 12 12 15.500 8.500 12z',
  image: 'M4 4h16v16H4zM4 16l5-5 4 4 2-2 5 5M15 9h.01',
  video: 'M3 6h12v12H3zM15 10l6-3v10l-6-3',
  audio: 'M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4',
  text: 'M5 6h14M5 10h14M5 14h14M5 18h8',
  methods: 'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4',
  table: 'M4 5h16v14H4zM4 10h16M4 14.500h16M10 5v14',
  play: 'M7 4v16l13-8z',
  pause: 'M8 5v14M16 5v14',
  next: 'M6 5v14l9-7zM18 5v14',
  previous: 'M18 5v14l-9-7zM6 5v14',
  restart: 'M3 12a9 9 0 1 0 3-6.700L3 8M3 3v5h5',
  close: 'M6 6l12 12M18 6 6 18',
  left: 'm15 5-7 7 7 7',
  right: 'm9 5 7 7-7 7',
  widen: 'M8 7l-5 5 5 5M16 7l5 5-5 5M3 12h18',
  plus: 'M12 5v14M5 12h14',
  down: 'M12 5v14M6 13l6 6 6-6',
  arrow: 'M3 12h17M14 6l6 6-6 6',
  both: 'M3 12h18M8 7l-5 5 5 5M16 7l5 5-5 5',
  link: 'M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.700-5.700l-1.300 1.300M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.700 5.700l1.300-1.300',
  database: 'M4 6c0-4 16-4 16 0v12c0 4-16 4-16 0zM4 6c0 4 16 4 16 0M4 12c0 4 16 4 16 0',
  expand: 'm6 9 6 6 6-6',
  sidebar: 'M4 5h16v14H4zM9 5v14',
  upload: 'M12 16V4M7 9l5-5 5 5M4 16v4h16v-4',
  external:'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  alert: 'M12 3 2 20h20zM12 10v4M12 17h.01',
};

export function icon(name, small = true) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', small ? 'ic s' : 'ic');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', ICONS[name] ?? ICONS.files);
  svg.append(path);
  return svg;
}
