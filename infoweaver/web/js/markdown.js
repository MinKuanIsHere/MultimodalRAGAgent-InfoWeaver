// Markdown 的安全子集：標題、段落、清單、表格、程式碼、引言、粗體、斜體。
// HTML 不解析，連結與圖片只顯示成文字，所以內容無法觸發任何網路請求。
import { h } from './dom.js';

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*)|(!?\[[^\]\n]*\]\([^)\n]*\))|(\[[a-z0-9]+-\d+\])/g;

/** 行內文字 → [{ type, text, ... }]，type 為 text、code、strong、em、link、image、cite。 */
export function parseInline(source) {
  const tokens = [];
  let last = 0;
  for (const match of source.matchAll(INLINE)) {
    if (match.index > last) tokens.push({ type: 'text', text: source.slice(last, match.index) });
    const [raw, code, strong, em, link] = match;
    if (code) tokens.push({ type: 'code', text: raw.slice(1, -1) });
    else if (strong) tokens.push({ type: 'strong', children: parseInline(raw.slice(2, -2)) });
    else if (em) tokens.push({ type: 'em', children: parseInline(raw.slice(1, -1)) });
    else if (link) {
      const [, bang, label, url] = /^(!?)\[(.*)\]\((.*)\)$/.exec(raw);
      tokens.push({ type: bang ? 'image' : 'link', text: label, url });
    } else tokens.push({ type: 'cite', id: raw.slice(1, -1), text: raw });
    last = match.index + raw.length;
  }
  if (last < source.length) tokens.push({ type: 'text', text: source.slice(last) });
  return tokens;
}

const COMMENT = /^\s*<!--\s*(.*?)\s*-->\s*$/;
const cells =(line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
const isTableRule = (line) => line !== undefined && line.includes('-') && line.includes('|') && /^[\s|:-]+$/.test(line);
const listItem = (line) => /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
const startsBlock = (line, next) =>
  !line.trim() || /^\s*(#{1,6}\s|>|```)/.test(line) || COMMENT.test(line) || listItem(line) !== null || (line.includes('|') && isTableRule(next));

/** Markdown 文字 → 區塊清單。純函式，不接觸 DOM。 */
export function parseMarkdown(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(line);
    const item = listItem(line);
    if (!line.trim()) {
      i += 1;
    } else if (/^\s*```/.test(line)) {
      const body = [];
      for (i += 1; i < lines.length && !/^\s*```/.test(lines[i]); i += 1) body.push(lines[i]);
      i += 1;
      blocks.push({ type: 'code', text: body.join('\n') });
    } else if (COMMENT.test(line)) {
      blocks.push({ type: 'note', text: COMMENT.exec(line)[1] });
      i += 1;
    } else if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] });
      i += 1;
    } else if (line.includes('|') && isTableRule(lines[i + 1])) {
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i += 1) rows.push(cells(lines[i]));
      blocks.push({ type: 'table', head, rows });
    } else if (item) {
      const ordered = item[2] !== undefined;
      const items = [];
      for (let next = item; next && (next[2] !== undefined) === ordered; next = i < lines.length ? listItem(lines[i]) : null) {
        items.push(next[3]);
        i += 1;
      }
      blocks.push({ type: 'list', ordered, start: ordered ? Number(item[2]) : 1, items });
    } else if (/^\s*>/.test(line)) {
      const body = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i += 1) body.push(lines[i].replace(/^\s*>\s?/, ''));
      blocks.push({ type: 'quote', lines: body });
    } else {
      const body = [line];
      for (i += 1; i < lines.length && !startsBlock(lines[i], lines[i + 1]); i += 1) body.push(lines[i]);
      blocks.push({ type: 'paragraph', lines: body });
    }
  }
  return blocks;
}

/**
 * 把一個檔案的 Markdown 依單元的註解「<!-- <unit id> <locator> -->」分段，每段都能對應到原始位置。
 * 只承認這個檔案的 id，內容剛好有類似的註解時不會被分開。第一個註解以前的內容沒有 id。
 */
export function splitMarkdown(source, sourceId) {
  const segments = [];
  let current = { id: null, locator: null, lines: [] };
  const push = () => {
    const text = current.lines.join('\n').trim();
    if (current.id || text) segments.push({ id: current.id, locator: current.locator, text });
  };
  for (const line of String(source ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const [, id, place] = /^<!-- (\S+-\d+) (\{.*\}) -->$/.exec(line) ?? [];
    if (id?.replace(/-\d+$/, '') !== sourceId) {
      current.lines.push(line);
      continue;
    }
    push();
    let locator = null;
    try { locator = JSON.parse(place); } catch { /* 仍可以用 id 找到位置 */ }
    current = { id, locator, lines: [] };
  }
  push();
  return segments;
}

function inline(source, renderCite) {
  const render = (token) => {
    switch (token.type) {
      case 'code': return h('code', {}, token.text);
      case 'strong': return h('strong', {}, token.children.map(render));
      case 'em': return h('em', {}, token.children.map(render));
      case 'link': return token.url && token.url !== token.text ? `${token.text} (${token.url})` : token.text;
      case 'image': return `[Picture: ${token.text || 'no description'}]`;
      case 'cite': return renderCite?.(token.id) ?? token.text;
      default: return token.text;
    }
  };
  return parseInline(source).map(render);
}

const withBreaks = (lines, renderCite) => lines.flatMap((line, i) => [i > 0 && h('br'), inline(line, renderCite)]);

/** renderCite(unitId) 可回傳節點，讓 [unit id] 變成引用按鈕；回傳 null 時保留原文字。 */
export function renderMarkdown(source, { renderCite } = {}) {
  const blocks = parseMarkdown(source).map((block) => {
    switch (block.type) {
      case 'heading': return h('p', { class: 'md-heading', role: 'heading', 'aria-level': Math.min(block.level + 3, 6) }, inline(block.text, renderCite));
      case 'note': return h('p', { class: 'note' }, block.text);
      case 'code': return h('pre', { tabindex: 0 }, h('code', {}, block.text));
      case 'quote': return h('blockquote', {}, withBreaks(block.lines, renderCite));
      case 'list': return h(block.ordered ? 'ol' : 'ul', { start: block.start > 1 && block.start },
        block.items.map((text) => h('li', {}, inline(text, renderCite))));
      case 'table': return h('div', { class: 'md-table', tabindex: 0, role: 'group', 'aria-label': 'Table' }, h('table', {},
        h('thead', {}, h('tr', {}, block.head.map((cell) => h('th', { scope: 'col' }, inline(cell, renderCite))))),
        h('tbody', {}, block.rows.map((row) => h('tr', {}, row.map((cell) => h('td', {}, inline(cell, renderCite))))))));
      default: return h('p', {}, withBreaks(block.lines, renderCite));
    }
  });
  return h('div', { class: 'md' }, blocks);
}
