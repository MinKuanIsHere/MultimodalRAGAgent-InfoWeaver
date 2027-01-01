// 以正式 API 的虛構資料核對各頁面。先執行 make seed PORT=<port>，再執行：
// BASE_URL=http://127.0.0.1:<port> npm run live
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture, launch, openPage, panelReady } from './browser.mjs';

const base = process.env.BASE_URL;
assert.ok(base, '請設定 BASE_URL');
const out = join(dirname(fileURLToPath(import.meta.url)), '../../workspace/screenshots-live');
mkdirSync(out, { recursive: true });

const get = async (path) => (await fetch(`${base}/api/${path}`)).json();
const [sources, runs, jobs] = await Promise.all(['sources', 'runs', 'jobs'].map(get));
const units = (await Promise.all(sources.map((s) => get(`sources/${s.id}/units`)))).flat();
const run = runs.find((r) => r.status === 'answered');
const cited = run.citations.map((id) => units.find((u) => u.id === id));

async function check(browser, width) {
  const { page, errors, external, close } = await openPage(browser, base, { viewport: { width, height: 900 } });
  page.setDefaultTimeout(8000);
  const unitRequests = [];
  page.on('request', (request) => { if (request.url().endsWith('/units')) unitRequests.push(request.url()); });
  const shoot = async (name, options) => {
    const path = join(out, `${width}-${name}.png`);
    assert.deepEqual(await capture(page, path, options), [], `${width} ${name}`);
    console.log(`ok   ${path}`);
  };
  const visit = async (name, hash, ready, options) => {
    await page.goto(`${base}/#/${hash}`);
    await page.locator(ready).first().waitFor();
    await panelReady(page);
    await shoot(name, options);
  };

  await visit('overview', 'overview', '.files-card', { whole: true });
  await page.locator('.totals').getByText(units.length.toLocaleString('en-US'), { exact: true }).waitFor();
  assert.equal(unitRequests.length, 0, 'Overview 不應該讀取 units');
  await visit('sources', 'sources', '.table');
  assert.equal(await page.locator('.table tbody tr').count(), sources.length);
  await page.locator('.job.past').getByText(new RegExp(`of ${jobs[0].total} files?`)).waitFor();
  for (const source of sources) await visit(`source-${source.path.replace(/\W/g, '-')}`, `sources/${source.id}`, '.panel.on .facts');
  await visit('ask', 'ask', '.guide');
  await visit('run', `runs/${run.id}`, '.citation', { whole: true });
  const { events } = await get(`runs/${run.id}/export`);
  const thinking = events.filter((e) => e.type === 'model.called' && e.payload.thinking).map((e) => e.payload.thinking.trim());
  assert.deepEqual(await page.locator('.thought-text').allTextContents(), thinking, '思考文字和紀錄相同，null 沒有區塊');
  for (const [i, unit] of cited.entries()) {
    await page.locator('.citation').nth(i).click();
    if (unit.locator.t_start !== undefined) {
      await page.waitForFunction((t) => {
        const video = document.querySelector('.panel video');
        return video && !video.seeking && video.currentTime === t;
      }, unit.locator.t_start);
    } else await page.locator('.panel mark').first().waitFor();
    await shoot(`citation-${i + 1}`);
    await page.keyboard.press('Escape');
  }
  await close();
  return { width, errors, external };
}

const browser = await launch();
try {
  const results = await Promise.all([1440, 1024, 390].map((width) => check(browser, width)));
  for (const { width, errors, external } of results) console.log(`${width}px console 錯誤：${errors.length}，外部請求：${external.length}`, ...errors);
  assert.ok(results.every((r) => !r.errors.length && !r.external.length));
  console.log('正式 API 核對通過');
} finally {
  await browser.close();
}
