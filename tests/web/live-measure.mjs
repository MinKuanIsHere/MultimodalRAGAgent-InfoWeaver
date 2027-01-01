// 用執行中服務的真實資料，量測目前這份網頁開啟與捲動的速度。只送出 GET，不提問也不匯入：
// BASE_URL=http://127.0.0.1:8080 RUNS="run1 run2" SOURCES="source1" npm run live:measure
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture, launch, openPage, panelReady } from './browser.mjs';

const base = process.env.BASE_URL;
assert.ok(base, '請設定 BASE_URL');
const list = (name) => (process.env[name] ?? '').split(/\s+/).filter(Boolean);
const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, '../../infoweaver/web');
const out = join(here, '../../workspace/screenshots-measure');
mkdirSync(out, { recursive: true });

/** 網頁檔案使用本機的版本，API 使用執行中的服務；GET 以外的請求一律擋下。 */
async function open(browser, width) {
  const opened = await openPage(browser, base, { viewport: { width, height: 900 } });
  const { page } = opened;
  const blocked = [];
  await page.route((url) => !url.pathname.startsWith('/api/'), (route) => {
    const path = join(web, new URL(route.request().url()).pathname.replace(/\/$/, '/index.html'));
    return existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404 });
  });
  await page.route('**/api/**', (route) => {
    if (route.request().method() === 'GET') return route.fallback();
    blocked.push(route.request().url());
    return route.abort();
  });
  // 沒有指定的問答只保留數量，不顯示題目，截圖才不會包含無關的內容。
  await page.route('**/api/runs', async (route) => {
    const runs = await (await route.fetch()).json();
    await route.fulfill({ json: runs.map((run) => (list('RUNS').includes(run.id) ? run : { ...run, question: 'Hidden in this measurement', answer: null })) });
  });
  await page.addInitScript(() => {
    window.longTasks = [];
    new PerformanceObserver((entries) => window.longTasks.push(...entries.getEntries().map((e) => Math.round(e.duration)))).observe({ type: 'longtask', buffered: true });
  });
  return { ...opened, blocked };
}

/** 每個畫面更新捲動一段，回傳每次更新相隔的時間。 */
const scroll = (page, selector) => page.evaluate(async (target) => {
  const node = document.querySelector(target);
  const gaps = [];
  let last = await new Promise(requestAnimationFrame);
  for (let i = 0; i < 240 && node.scrollTop + node.clientHeight < node.scrollHeight - 1; i += 1) {
    node.scrollTop += 240;
    const now = await new Promise(requestAnimationFrame);
    gaps.push(now - last);
    last = now;
  }
  gaps.sort((a, b) => a - b);
  const at = (p) => Math.round(gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] ?? 0);
  return { frames: gaps.length, median: at(0.5), p95: at(0.95), max: at(1), distance: Math.round(node.scrollTop) };
}, selector);

const facts = (page) => page.evaluate(() => ({
  nodes: document.querySelectorAll('*').length, longest: Math.max(0, ...window.longTasks),
}));

async function measure(browser, width, { name, hash, ready, pane }) {
  const { page, errors, external, blocked, close } = await open(browser, width);
  page.setDefaultTimeout(20_000);
  const started = Date.now();
  await page.goto(`${base}/#/${hash}`);
  await page.locator(ready).first().waitFor();
  const opened = Date.now() - started;
  await panelReady(page);
  const path = join(out, `${width}-${name}.png`);
  const problems = await capture(page, path);
  const before = await facts(page);
  const moved = await scroll(page, pane);
  const after = await facts(page);
  assert.deepEqual([problems, errors, external, blocked], [[], [], [], []], `${width} ${name}`);
  await close();
  return { 畫面: name, 寬度: width, '開啟 ms': opened, 'DOM 節點': before.nodes, '捲動後節點': after.nodes, 捲動px: moved.distance,
    '畫面更新次數': moved.frames, '間隔中位數 ms': moved.median, 'p95 ms': moved.p95, '最長 ms': moved.max, '最長工作 ms': after.longest };
}

const targets = [
  ...list('RUNS').map((id) => ({ name: `run-${id}`, hash: `runs/${id}`, ready: '.citation', pane: '.main' })),
  ...list('SOURCES').map((id) => ({ name: `source-${id}`, hash: `sources/${id}`, ready: '.panel .units-list > li', pane: '.panel .units' })),
];
const browser = await launch();
try {
  const rows = [];
  // 逐一量測，避免互相影響。
  for (const target of targets) for (const width of [1440, 390]) rows.push(await measure(browser, width, target));
  console.table(rows);
} finally {
  await browser.close();
}
