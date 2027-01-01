// 使用本機已安裝的 Chromium，不下載瀏覽器。可用 CHROMIUM_PATH 指定其他執行檔。
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { MODELS, PACKAGES } from '../../infoweaver/web/js/methods-data.js';

function executable() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const expected = chromium.executablePath();
  if (existsSync(expected)) return expected;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache/ms-playwright');
  const shells = (existsSync(root) ? readdirSync(root) : [])
    .filter((name) => name.startsWith('chromium_headless_shell-'))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const name of shells) {
    const path = join(root, name, 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (existsSync(path)) return path;
  }
  throw new Error('找不到 Chromium，請以 CHROMIUM_PATH 指定執行檔。');
}

export const launch = () => chromium.launch({ executablePath: executable() });

/** 開新頁面，並記錄 console 錯誤與所有不是 mock server 的請求。 */
export async function openPage(browser, origin, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-TW', ...options });
  const page = await context.newPage();
  const errors = [];
  const external = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    const url = request.url();
    // chrome 開頭的是瀏覽器內建 PDF 檢視器的檔案，不經過網路。
    if (!url.startsWith(`${origin}/`) && !/^(data|chrome|chrome-extension):/.test(url)) external.push(url);
  });
  return { page, errors, external, close: () => context.close() };
}

/** 截圖並回傳版面問題。whole：內容在 main 內捲動，所以把視窗拉長到能放下全部內容。 */
export async function capture(page, path, { whole = false } = {}) {
  const size = page.viewportSize();
  if (whole) {
    const needed = await page.evaluate(() => {
      const main = document.querySelector('.main');
      return window.innerHeight + main.scrollHeight - main.clientHeight;
    });
    await page.setViewportSize({ ...size, height: Math.max(size.height, needed) });
  }
  await page.waitForTimeout(350); // 動畫結束
  const problems = [...new Set(await page.evaluate(layoutProblems))];
  await page.screenshot({ path });
  if (whole) await page.setViewportSize(size);
  return problems;
}

/** 面板內的圖片已載入，影片停在指定的位置。 */
export const panelReady = async (page) => {
  await page.waitForFunction(() => [...document.querySelectorAll('.panel img')].every((img) => img.complete && img.naturalWidth));
  await page.waitForFunction(() => [...document.querySelectorAll('.panel video')].every((v) => v.error || !v.seeking && v.readyState > 1));
};

/** 用各種方式嘗試捲動外框，回傳每一種方式造成的位移（沒有位移時是空的）。selector 是 .main 內靠近底部的元素。 */
export async function shellMoves(page, selector) {
  const size = page.viewportSize();
  const found = [];
  const look = async (name) => {
    const moved = await page.evaluate(() => {
      const app = document.querySelector('.app');
      const now = [window.scrollY, document.body.scrollTop, app.scrollTop, app.querySelector('.side').getBoundingClientRect().top].map(Math.round);
      window.scrollTo(0, 0);
      app.scrollTop = 0;
      return now;
    });
    if (moved.some(Boolean)) found.push(`${name}：視窗 ${moved[0]}、body ${moved[1]}、.app ${moved[2]}、側欄頂端 ${moved[3]}`);
  };
  const target = page.locator(selector).last();
  for (const block of ['nearest', 'end', 'center', 'start']) {
    await target.evaluate((node, value) => node.scrollIntoView({ block: value, behavior: 'instant' }), block);
    await look(`scrollIntoView ${block}`);
  }
  await page.evaluate(() => { document.querySelector('.app').scrollTop = 500; document.body.scrollTop = 500; window.scrollTo(0, 500); });
  await look('直接設定捲動位置');
  await target.focus();
  await look('focus');
  for (const key of ['Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    await look(key);
  }
  for (const height of [400, size.height]) {
    await page.setViewportSize({ ...size, height });
    await look(`視窗高度 ${height}`);
  }
  return found;
}

/** Overview 的流程圖：每個方塊的文字依序排列，以及給螢幕閱讀器的文字與下方的說明。 */
export const howItWorks = (page) => page.evaluate(() => {
  const clean = (node) => node.textContent.replaceAll('\u00a0', ' ').trim();
  const lane = (name) => [...document.querySelectorAll(`.how-${name} .how-box`)].map((box) => [...box.querySelectorAll('b, span, code')].filter((node) => !node.children.length).map(clean));
  const store = [...document.querySelectorAll('.how-store :is(b, span, li, .muted)')].map(clean);
  return { how: { offline: lane('offline'), store, online: lane('online') }, text: clean(document.querySelector('.how-text')), note: [...document.querySelectorAll('.how-note')].map(clean).join(' ') };
});
/** 去掉模型與工具的名稱，用來確認流程圖沒有統計數字。 */
export const withoutNames = (value) => ['FTS5', ...[...MODELS, ...PACKAGES].map(({ name }) => name)].reduce((rest, name) => rest.replaceAll(name, ''), JSON.stringify(value));

/** 流程圖的位置：方塊不重疊、單字不斷開、資料庫連接兩段，迴圈從 View images 回到 Search。 */
export const diagramProblems = (page) => page.evaluate(() => {
  const found = [];
  const at = (node) => node.getBoundingClientRect();
  const boxes = [...document.querySelectorAll('.how-box, .how-store')];
  for (const [i, a] of boxes.entries()) {
    for (const b of boxes.slice(i + 1)) {
      const [x, y] = [at(a), at(b)];
      if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1) found.push(`重疊：${a.textContent} 與 ${b.textContent}`);
    }
  }
  for (const node of document.querySelectorAll('.how b, .how code, .how span:not(:has(*))')) {
    if (!node.checkVisibility() || !node.firstChild) continue;
    for (const { index, 0: word } of node.textContent.matchAll(/[^\s-]+/g)) {
      const range = document.createRange();
      range.setStart(node.firstChild, index);
      range.setEnd(node.firstChild, index + word.length);
      if (range.getClientRects().length > 1) found.push(`單字斷開：${word}`);
    }
  }
  const [offline, online, store, again] = ['.how-offline', '.how-online', '.how-store', '.how-again'].map((s) => at(document.querySelector(s)));
  const [search, , view] = [...document.querySelectorAll('.how-loop > .how-box')].map(at);
  const inside = (value, from, to) => value > from && value < to;
  if (store.left > offline.right) {
    if (!(store.top < offline.bottom && store.bottom > online.top + 20)) found.push('資料庫沒有連接兩段');
    if (!inside(again.left, search.left, search.right) || !inside(again.right, view.left, view.right) || again.top < search.bottom) found.push('迴圈的位置不對');
  } else {
    if (!(store.top >= offline.bottom && store.bottom <= online.top)) found.push('資料庫不在兩段之間');
    if (!inside(again.top, search.top, search.bottom) || !inside(again.bottom, view.top, view.bottom) || again.left < search.right) found.push('迴圈的位置不對');
  }
  return found;
});

/** 找出超出畫面、被裁切或互相重疊的元素，以及外框的位移。 */
export function layoutProblems() {
  const problems = [];
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth) problems.push(`頁面水平捲動 ${root.scrollWidth} > ${root.clientWidth}`);
  if (document.querySelector('.app') && root.scrollHeight > root.clientHeight) problems.push(`頁面垂直捲動 ${root.scrollHeight} > ${root.clientHeight}`);
  // 外框不能位移：只有 .main 與各個清單可以捲動。overflow: hidden 的元素仍然可以由程式捲動。
  const app = document.querySelector('.app');
  if (app) {
    for (const [label, top, left] of [['視窗', window.scrollY, window.scrollX], ['body', document.body.scrollTop, document.body.scrollLeft], ['.app', app.scrollTop, app.scrollLeft]]) {
      if (top || left) problems.push(`${label} 被捲動 ${Math.round(top)}, ${Math.round(left)}`);
    }
    const { top } = app.querySelector('.side').getBoundingClientRect();
    if (top < 0 || top >= window.innerHeight) problems.push(`側欄頂端在畫面外：${Math.round(top)}`);
    if (app.scrollHeight > app.clientHeight) problems.push(`內容超出外框 ${app.scrollHeight} > ${app.clientHeight}`);
  }
  for (const pane of document.querySelectorAll('.main, .panel-body, .units, .links-pane, .history')) {
    if (pane.scrollWidth > pane.clientWidth + 1) problems.push(`${pane.className} 水平捲動 ${pane.scrollWidth} > ${pane.clientWidth}`);
  }
  // 手機全寬的面板會蓋住內容，被蓋住的部分是 inert；收折的側欄只顯示圖示。
  const visible = (node) => node.checkVisibility({ visibilityProperty: true }) && !node.closest('.sr-only, .skip-link, [inert], .side.closed');
  const name = (node) => `${node.tagName.toLowerCase()}.${node.className?.baseVal ?? node.className} "${node.textContent.trim().slice(0, 30)}"`;
  const scope = document.body;
  for (const node of scope.querySelectorAll('*')) {
    if (!visible(node)) continue;
    const box = node.getBoundingClientRect();
    const scrolls = node.parentElement.closest('.md-table, .stage, .track, .graph-scroll, pre');
    if (!scrolls && box.width > 1 && (box.right > root.clientWidth + 1 || box.left < -1)) problems.push(`超出畫面：${name(node)}`);
    const style = getComputedStyle(node);
    if (node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 1 && ['hidden', 'clip'].includes(style.overflowX) && style.textOverflow !== 'ellipsis') {
      problems.push(`內容被裁切：${name(node)}`);
    }
  }
  const controls = [...scope.querySelectorAll('a, button, input, select, textarea, h1, h2, .chip, .stages li, .job-name, .job-files p')].filter(visible)
    .map((node) => [node, node.getBoundingClientRect()]).filter(([, box]) => box.width > 1);
  for (const [i, [a, x]] of controls.entries()) {
    for (const [b, y] of controls.slice(i + 1)) {
      if (a.contains(b) || b.contains(a)) continue;
      // 捲動區內的元素可能被捲到區外，只和同一個捲動區的元素比較。
      const pane = '.units, .links-pane, .graph-scroll, .job-files, .stage, .history, .replay-steps, .panel, .main';
      if (a.closest(pane) !== b.closest(pane)) continue;
      const w = Math.min(x.right, y.right) - Math.max(x.left, y.left);
      const ht = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
      if (w > 2 && ht > 2) problems.push(`重疊：${name(a)} 與 ${name(b)}`);
    }
  }
  return problems;
}
