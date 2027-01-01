// 核對匯入的耗時與 token、Markdown 的分段。只使用 GET，不會匯入或提問：
// BASE_URL=http://127.0.0.1:<port> npm run live:metrics
// 期望值直接從 API 的事件計算，不使用畫面的函式；畫面使用這個目錄的網頁檔案，不需要重新部署服務。
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { duration, number } from '../../infoweaver/web/js/format.js';
import { splitMarkdown } from '../../infoweaver/web/js/markdown.js';
import { createApi } from '../../tools/demo/lib.mjs';
import { launch, openPage } from './browser.mjs';

const base = process.env.BASE_URL?.replace(/\/+$/, '');
assert.ok(base, '請設定 BASE_URL');
const WEB = new URL('../../infoweaver/web/', import.meta.url).pathname;
const api = createApi(base);
const [sources, jobs] = await Promise.all([api.get('sources'), api.get('jobs')]);

/** 最後一次執行的合計；重新執行的匯入會有兩個 job.started。 */
function expected(events) {
  const attempt = events.slice(events.findLastIndex((e) => e.type === 'job.started'));
  const calls = attempt.filter((e) => e.type === 'model.called').map((e) => e.payload);
  const sum = (key) => calls.reduce((total, c) => total + (c[key] ?? 0), 0);
  const started = new Map(attempt.filter((e) => e.type === 'source.started').map((e) => [e.payload.source_id, e]));
  // 中斷後接續的匯入會有兩次 source.finished，以最後一次為準。
  const finished = new Map(attempt.filter((e) => e.type === 'source.finished' && started.has(e.payload.source_id)).map((e) => [e.payload.source_id, e]));
  const files = [...finished.values()].map((e) => {
    const from = started.get(e.payload.source_id);
    return { path: from.payload.path, total: Date.parse(e.ts) - Date.parse(from.ts) };
  });
  return { calls: calls.length, input: sum('input_tokens'), output: sum('output_tokens'), elapsed: Date.parse(attempt.at(-1).ts) - Date.parse(attempt[0].ts), files };
}

async function checkJob(browser, job) {
  const wanted = expected(await api.jobEvents(job.id));
  const { page, errors, external, close } = await openPage(browser, base, { viewport: { width: 1920, height: 1080 } });
  try {
    await page.route((url) => !url.pathname.startsWith('/api/'), (route) => {
      const path = join(WEB, new URL(route.request().url()).pathname.replace(/\/$/, '/index.html'));
      return existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404 });
    });
    await page.route('**/api/**', (route) => (route.request().method() === 'GET' ? route.fallback() : route.abort()));
    // Sources 只顯示最新的匯入，所以清單只留下要核對的這一個；問答與這裡無關。
    await page.route('**/api/jobs', (route) => route.fulfill({ json: [job] }));
    await page.route('**/api/runs', (route) => route.fulfill({ json: [] }));
    await page.goto(`${base}/#/sources`);
    await page.locator('.job.past summary').click();
    await page.waitForFunction((n) => document.querySelectorAll('.job-files .file-total').length === n, wanted.files.length, { timeout: 20_000 });
    const usage = await page.locator('.job-usage').innerText();
    for (const text of [duration(wanted.elapsed), ...(wanted.calls ? [number(wanted.calls)] : []), ...(wanted.input ? [number(wanted.input), number(wanted.output)] : [])]) {
      assert.ok(usage.includes(text), `匯入 ${job.id} 的合計應該有 ${text}：${usage}`);
    }
    const shown = await page.locator('.job-files > li').allInnerTexts();
    for (const { path, total } of wanted.files) {
      const name = path.split('/').pop().replace(/\s+/g, ' '); // 畫面上連續的空白只顯示一個
      assert.ok(shown.some((text) => text.includes(name) && text.includes(duration(total))), `${name} 的總耗時應該是 ${duration(total)}`);
    }
    assert.deepEqual([errors, external], [[], []]);
    console.log(`ok   匯入 ${job.id}：畫面的總耗時 ${duration(wanted.elapsed)}、${wanted.calls} 次模型呼叫、${wanted.input} / ${wanted.output} token，以及 ${wanted.files.length} 個檔案的總耗時和事件相同`);
  } finally {
    await close();
  }
}

/** 每個單元都要有一段 Markdown，順序相同。 */
async function checkMarkdown() {
  let units = 0;
  for (let i = 0; i < sources.length; i += 8) {
    await Promise.all(sources.slice(i, i + 8).filter((s) => s.units).map(async (source) => {
      const [own, response] = await Promise.all([api.get(`sources/${source.id}/units`), fetch(`${base}/api/sources/${source.id}/markdown`)]);
      const ids = splitMarkdown(await response.text(), source.id).map((s) => s.id).filter(Boolean);
      assert.deepEqual(ids, own.map((u) => u.id), `${source.id} 的 Markdown 分段和單元不同`);
      units += own.length;
    }));
  }
  console.log(`ok   ${sources.length} 個檔案的 Markdown 分段和 ${units} 個單元一一對應，順序相同`);
}

const browser = await launch();
try {
  await Promise.all([checkMarkdown(), (async () => { for (const job of jobs.filter((j) => j.status === 'finished')) await checkJob(browser, job); })()]);
} finally {
  await browser.close();
}
