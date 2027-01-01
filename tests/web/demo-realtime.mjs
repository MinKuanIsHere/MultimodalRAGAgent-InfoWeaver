// 以預設的 1× 真實速度完整重播一次上傳與第一個問題，量測播放時間和紀錄的差距，並確認等待時畫面持續更新。
// 用法：node tests/web/demo-realtime.mjs <Demo 的 HTML> [截圖的目錄]。兩個重播在不同的頁面同時進行，需要的時間和較長的紀錄相同，通常是幾分鐘。
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readEmbedded } from '../../tools/demo/lib.mjs';
import { launch, layoutProblems, openPage } from './browser.mjs';

const path = process.argv[2];
const bundle = readEmbedded(readFileSync(path, 'utf8'), 'iw-export');
const folder = process.argv[3] ?? path.replace(/\.html$/, '-shots');
mkdirSync(folder, { recursive: true });
const TOLERANCE = 0.01; // 播放時間和紀錄最多差 1%，至少允許 1 秒
const STILL = 1500; // 畫面最久可以多久沒有任何改變（毫秒）
const seconds = (ms) => `${(ms / 1000).toFixed(1)} 秒`;
const at = (event) => Date.parse(event.ts);

/** 重播期間每 250 毫秒記錄一次畫面上的文字，回傳播放時間、最久沒有改變的時間，以及看得到的狀態。 */
const watch = (page, area, done) => page.evaluate(({ area: selector, done: finished }) => new Promise((resolve) => {
  const started = performance.now();
  let [text, changed, still] = ['', started, 0];
  const states = [];
  const timer = setInterval(() => {
    const node = document.querySelector(selector);
    const now = performance.now();
    // 播放控制在內容區以外，它的時鐘不算。
    const shown = [...node.querySelectorAll('*')].filter((n) => !n.children.length && n.checkVisibility()).map((n) => n.textContent).join('|');
    if (shown !== text) [text, changed] = [shown, now];
    still = Math.max(still, now - changed);
    const state = document.querySelector('.stages .active, .steps > li:last-child .step-head b')?.textContent;
    if (state && states.at(-1) !== state) states.push(state);
    if (document.querySelector(finished)) { clearInterval(timer); resolve({ still, states }); }
  }, 250);
}), { area, done });

async function replay(browser, { name, open, start, end, area, done, shot }) {
  const { page, errors, close } = await openPage(browser, 'none:', { offline: true, viewport: { width: 1920, height: 1080 } });
  try {
    await page.goto(pathToFileURL(path).href);
    await page.locator(open).click();
    const bar = page.locator('.demo-banner .replay-bar');
    await bar.getByRole('button', { name: 'Replay', exact: true }).click();
    // 播放時間由頁面內的時鐘量測，不包含測試程式的延遲。
    const begin = await page.evaluate(() => performance.now());
    await bar.getByText('Recorded speed', { exact: true }).waitFor();
    const { still, states } = await watch(page, area, done);
    const played = await page.evaluate((from) => performance.now() - from, begin);
    const recorded = end - start;
    const difference = played - recorded;
    console.log(`${name}：紀錄 ${seconds(recorded)}，1× 播放 ${seconds(played)}，相差 ${(difference / 1000).toFixed(2)} 秒（${(difference / recorded * 100).toFixed(2)}%）；內容最久 ${seconds(still)} 沒有改變；${states.length} 種狀態`);
    assert.ok(Math.abs(difference) <= Math.max(1000, recorded * TOLERANCE), `${name} 的播放時間和紀錄差太多`);
    assert.ok(still <= STILL, `${name} 有 ${seconds(still)} 看不出正在進行`);

    // 完成後停在結果，不自動跳頁或重新開始。
    await bar.getByText('Finished', { exact: true }).waitFor();
    const settled = () => page.evaluate(() => [location.hash, document.querySelector('main').innerText]);
    await page.waitForTimeout(1000);
    const before = await settled();
    await page.waitForTimeout(8000);
    assert.deepEqual(await settled(), before, '完成後畫面改變了');
    assert.deepEqual(await page.evaluate(layoutProblems), []);
    await page.screenshot({ path: join(folder, shot) });
    assert.deepEqual(errors, []);
    console.log(`${name}：完成後停在結果，8 秒內沒有改變；沒有 console 錯誤`);
  } finally {
    await close();
  }
}

const jobs = bundle.uploads.map((u) => ({ ...u, ...bundle.jobs.find((j) => j.job.id === u.job) }));
const [{ run, events }] = bundle.runs;
const browser = await launch();
const results = await Promise.allSettled([
  replay(browser, {
    name: `上傳 ${jobs.length} 個檔案`, open: '.side .item[href="#/sources"]', area: '.upload', done: '.replay-done:not([hidden])', shot: 'realtime-upload.png',
    start: Math.min(...jobs.map((j) => Date.parse(j.job.created_at) - j.ms)), end: Math.max(...jobs.flatMap((j) => j.events).map(at)),
  }),
  replay(browser, {
    name: '問答', open: `.history [data-run="${run.id}"]`, area: 'main', done: '.answer .md, .answer .notice', shot: 'realtime-answer.png',
    start: at(events[0]), end: at(events.at(-1)),
  }),
]);
await browser.close();
for (const { reason } of results.filter((r) => r.status === 'rejected')) {
  console.error(`FAIL ${reason.message}`);
  process.exitCode = 1;
}
