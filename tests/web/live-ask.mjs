// 以正式服務實際提問並截圖，會呼叫模型。資料先依 tests/online/live/README.md 準備，再執行：
// BASE_URL=http://127.0.0.1:<port> npm run live:ask
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture, launch, openPage, panelReady } from './browser.mjs';
import { post } from './mock-server.mjs';
import { ask } from './scenario-actions.mjs';

const base = process.env.BASE_URL;
assert.ok(base, '請設定 BASE_URL');
const out = join(dirname(fileURLToPath(import.meta.url)), '../../workspace/screenshots-live-ask');
mkdirSync(out, { recursive: true });

const QUESTIONS = [
  ['text', '學員要完成幾次雙人飛行，才可以第一次單人飛行？', 'answered', 1440],
  ['picture', '營地照片裡，安全旗的位置符合規定嗎？', 'answered', 1024],
  ['no-answer', '夜航燈需要幾瓦？', 'insufficient', 390],
];
const ANSWER_LIMIT = 9 * 60 * 1000; // 模型單次回覆可能超過 100 秒

const get = async (path) => (await fetch(`${base}/api/${path}`)).json();

async function openShooter(browser, width) {
  const opened = await openPage(browser, base, { viewport: { width, height: 900 } });
  opened.page.setDefaultTimeout(15000);
  const shoot = async (name, options) => {
    const path = join(out, `${name}.png`);
    assert.deepEqual(await capture(opened.page, path, options), [], name);
    console.log(`ok   ${path}`);
  };
  const finish = async () => {
    assert.deepEqual([opened.errors, opened.external], [[], []], 'console 錯誤與外部請求');
    await opened.close();
  };
  return { page: opened.page, shoot, finish };
}

/** 依序點開每個引用，確認看得到來源。 */
async function openCitations(page, shoot, name) {
  const cards = page.locator('.citation');
  for (let i = 0; i < await cards.count(); i += 1) {
    await cards.nth(i).click();
    await page.locator('.panel .units-list > li.sel').waitFor();
    await panelReady(page);
    await shoot(`${name}-citation-${i + 1}`);
    await page.keyboard.press('Escape');
  }
}

async function askInBrowser(browser, [name, question, expected, width]) {
  const { page, shoot, finish } = await openShooter(browser, width);
  await page.goto(`${base}/#/ask`);
  await ask(page, question);
  await page.locator('.step').first().waitFor({ timeout: ANSWER_LIMIT });
  await shoot(`${name}-running`);
  await page.waitForFunction(() => document.querySelector('.waiting')?.hidden, null, { timeout: ANSWER_LIMIT });
  await shoot(`${name}-finished`, { whole: true });
  await openCitations(page, shoot, name);
  const run = await get(`runs/${new URL(page.url()).hash.split('/').pop()}`);
  console.log(`${name}: ${run.status} ${JSON.stringify(run.usage)}\n     ${run.answer}`);
  const { events } = await get(`runs/${run.id}/export`);
  assert.ok(await page.locator('.step').count() >= events.filter((e) => e.type === 'tool.called').length, '每個工具呼叫都有一個步驟');
  assert.equal(run.status, expected, name);
  await finish();
}

/** 頁面停在 Overview，由外部以 HTTP 工具完成一次問答。只有 search 會呼叫一次 embedding。 */
async function watchExternalAgent(browser) {
  const { page, shoot, finish } = await openShooter(browser, 1440);
  const tool = (name, args) => post({ url: base }, `tools/${name}`, args);
  await page.goto(`${base}/#/overview`);
  await page.locator('.files-card').waitFor();
  const question = '營地規定的安全旗在帳篷的哪一側？';
  const started = Date.now();
  const { run_id: runId } = await tool('start', { question, agent: 'codex' });
  const item = page.locator(`.history a[href$="${runId}"]`);
  await item.locator('.tag.running').waitFor();
  const seconds = (Date.now() - started) / 1000;
  console.log(`codex 的問答在 ${seconds.toFixed(1)} 秒後出現`);
  assert.ok(seconds < 5);
  await shoot('codex-1-overview');
  await item.click();
  const steps = page.locator('.step');
  await steps.first().waitFor();
  const { hits } = await tool('search', { run_id: runId, query: '安全旗' });
  await steps.nth(1).getByText(/Found \d+ units?/).waitFor();
  const text = hits.find((hit) => !hit.asset_id);
  const page1 = hits.find((hit) => hit.kind === 'text' && hit.asset_id);
  await tool('read', { run_id: runId, unit_id: text.id });
  await steps.nth(2).locator('.evidence').first().waitFor();
  const submit = (answer) => tool('submit', { run_id: runId, answer: `${answer} [${page1.id}]`, citations: [page1.id] });
  assert.equal((await submit('在右側。')).accepted, false);
  await page.locator('.step.rejected').waitFor();
  await shoot('codex-2-rejected');
  await tool('view', { run_id: runId, unit_id: page1.id });
  await steps.nth(4).locator('.shot img').waitFor();
  await shoot('codex-3-view');
  assert.equal((await submit('規定的示意圖中，安全旗在帳篷的右側。')).accepted, true);
  await page.locator('.citation').first().waitFor();
  await shoot('codex-4-finished', { whole: true });
  await openCitations(page, shoot, 'codex');
  await finish();
}

const browser = await launch();
try {
  const results = await Promise.allSettled([watchExternalAgent(browser), ...QUESTIONS.map((question) => askInBrowser(browser, question))]);
  const problems = results.filter((result) => result.status === 'rejected');
  for (const { reason } of problems) console.error(reason);
  console.log(problems.length ? `${problems.length} 個情境沒有通過` : '正式服務的問答核對通過');
  process.exitCode = problems.length ? 1 : 0;
} finally {
  await browser.close();
}
