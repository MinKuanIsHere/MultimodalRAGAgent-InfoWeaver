// 頁面開著時，從別處開始的問答與匯入會自動出現，而且不打斷使用者。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { layoutProblems } from './browser.mjs';
import { post } from './mock-server.mjs';
import { scenario } from './scenario.mjs';

const toolCaller = (mock) => (name, args) => post(mock, `tools/${name}`, args);
const nextPoll = (page) => page.waitForResponse((response) => response.url().endsWith('/api/runs'));

describe('自動更新', { concurrency: 4 }, () => {
  test('從別處用 HTTP 工具提問：5 秒內出現，一次點擊看到每一步', () => scenario({}, async ({ page, go, mock }) => {
    const tool = toolCaller(mock);
    const steps = page.locator('.step');
    await go('overview');
    await page.locator('.how').waitFor();
    const started = Date.now();
    const { run_id: runId } = await tool('start', { question: '溫室的溫度上限是多少？', agent: 'codex' });
    const item = page.locator('.history .item.active');
    await item.waitFor();
    assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
    assert.match(await item.innerText(), /溫室的溫度上限[\s\S]*Running/);
    assert.deepEqual(await page.evaluate(layoutProblems), []);

    await item.click();
    await steps.nth(0).waitFor();
    await tool('search', { run_id: runId, query: '溫度' });
    await steps.nth(1).getByText(/Found \d+ units/).waitFor();
    await tool('submit', { run_id: runId, answer: '28 °C [src1guide-3]', citations: ['src1guide-3'] });
    const rejected = page.locator('.step.rejected');
    await rejected.waitFor();
    assert.match(await rejected.innerText(), /Rejected 1 citation[\s\S]*Not seen yet:[\s\S]*src1guide-3/);
    assert.deepEqual(await page.evaluate(layoutProblems), []);
    await tool('read', { run_id: runId, unit_id: 'src1guide-3' });
    await page.locator('.step.tool-read .evidence').waitFor();
    await tool('view', { run_id: runId, unit_id: 'src2panel-2' });
    await page.locator('.step.tool-view .shot img').waitFor();
    assert.equal(await page.locator('.citation').count(), 0);
    await tool('submit', { run_id: runId, answer: '上限是 28 °C [src1guide-3]，當時是 31 °C [src2panel-2]。', citations: ['src1guide-3', 'src2panel-2'] });
    await page.locator('.answer .cite').nth(1).click();
    await page.locator('.panel .region').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await steps.count(), 6);
    await page.locator('.history .tag').waitFor({ state: 'detached' });
  }));

  test('History 自動更新時保留 focus 與內容的捲動位置，也不重複朗讀', () => scenario({}, async ({ page, go, mock }) => {
    const tool = toolCaller(mock);
    for (let i = 1; i <= 12; i += 1) { // 清單夠長，才能捲動
      const { run_id: id } = await tool('start', { question: `較早的問題 ${i}`, agent: 'other' });
      await tool('submit', { run_id: id, answer: '沒有證據', status: 'insufficient' });
    }
    await go('sources');
    await page.locator('.table').waitFor();
    const link = page.locator('.history a[href="#/runs/runhermes1"]');
    await link.focus();
    await page.evaluate(() => {
      document.querySelector('.main').scrollTop = 150;
      window.__link = document.activeElement;
      window.__spoken = [];
      const node = document.querySelector('.news');
      new MutationObserver(() => window.__spoken.push(node.textContent)).observe(node, { childList: true, characterData: true, subtree: true });
    });
    const top = () => page.locator('.main').evaluate((node) => node.scrollTop);
    const focused = () => page.evaluate(() => document.activeElement === window.__link && window.__link.isConnected);
    const inView = () => link.evaluate((node) => {
      const [a, b] = [node, node.closest('.history')].map((n) => n.getBoundingClientRect());
      return a.bottom > b.top && a.top < b.bottom;
    });
    assert.equal(await top(), 150);
    assert.equal(await inView(), true, '捲動後看得到全部歷史');
    const { run_id: runId } = await tool('start', { question: '從終端機提出的問題', agent: 'hermes' });
    await page.locator('.history .item').nth(15).waitFor();
    await page.locator('.history .tag.running').waitFor();
    assert.deepEqual([await focused(), await top()], [true, 150]);
    await tool('submit', { run_id: runId, answer: '沒有證據', status: 'insufficient' });
    await page.locator('.history .tag').waitFor({ state: 'detached' });
    assert.deepEqual([await focused(), await top()], [true, 150]);
    assert.deepEqual(await page.evaluate(() => window.__spoken), ['New question from Hermes: 從終端機提出的問題']);
  }, { context: { viewport: { width: 1440, height: 420 } } }));

  test('自動更新不影響正在輸入的問題與已展開的步驟', () => scenario({}, async ({ page, go, mock }) => {
    const tool = toolCaller(mock);
    await go('ask');
    const input = page.getByLabel('Question', { exact: true });
    await input.fill('還沒寫完的問題');
    await input.evaluate((node) => node.setSelectionRange(2, 4));
    const { run_id: runId } = await tool('start', { question: '別人的問題', agent: 'codex' });
    await page.locator('.history').getByText('別人的問題').waitFor();
    assert.deepEqual(await input.evaluate((node) => [node.value, node === document.activeElement, node.selectionStart, node.selectionEnd]), ['還沒寫完的問題', true, 2, 4]);

    await go(`runs/${runId}`);
    assert.equal(await input.inputValue(), '還沒寫完的問題', '換頁後保留草稿');
    await tool('search', { run_id: runId, query: '。' });
    await page.locator('.step summary').click();
    await tool('read', { run_id: runId, unit_id: 'src1guide-3' });
    await page.locator('.step.tool-read').waitFor();
    await nextPoll(page);
    assert.equal(await page.locator('.step details').evaluate((node) => node.open && node.contains(document.activeElement)), true);
  }));

  test('從別處開始的匯入自動出現，不影響正在輸入的路徑', () => scenario({ speed: 0.7 }, async ({ page, go, mock }) => {
    await go('sources');
    await page.locator('.table').waitFor();
    await page.getByText('Import from the data folder on the server').click();
    const input = page.getByLabel('Path inside the data folder');
    await input.fill('notes/');
    const started = Date.now();
    await post(mock, 'ingest', { path: 'videos' });
    await page.locator('.job').waitFor();
    assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
    await page.getByText('Importing', { exact: true }).waitFor();
    await post(mock, 'ingest', { path: 'notes' }); // 排在目前的匯入之後
    await page.locator('.job').getByText('1 of 1 file').waitFor();
    assert.deepEqual(await input.evaluate((node) => [node.value, node === document.activeElement]), ['notes/', true]);
  }));

  test('外部 agent 一直沒有提交時，說明已等待多久與可能的原因', () => scenario({}, async ({ page, go, mock }) => {
    const { run_id: runId } = await toolCaller(mock)('start', { question: '沒有結束的問題', agent: 'codex' });
    await page.clock.install();
    await go(`runs/${runId}`);
    await page.locator('.step').first().waitFor();
    await page.clock.fastForward(40_000);
    await page.locator('.waited').getByText(/[45]\d s/).waitFor();
    await page.getByText('Codex runs outside this page.').waitFor();
    await page.clock.fastForward(300_000);
    await page.locator('.waited').getByText(/5 min [45]\d s/).waitFor();
    await page.getByText('Codex may have stopped.').waitFor();
    assert.deepEqual(await page.evaluate(layoutProblems), []);
    await page.clock.fastForward(1_800_000);
    await page.locator('.history .tag.stalled').waitFor();
    assert.equal(await page.locator('.history .tag.running').count(), 0);
  }));

  test('服務中斷時保留已有的內容，恢復後自動更新', () => scenario({}, async ({ page, go, mock }) => {
    await go('sources');
    await page.locator('.table').waitFor();
    mock.control.failLists = true;
    const warning = page.getByText('Connection lost. Trying again');
    await warning.waitFor();
    assert.equal(await page.locator('.table tbody tr').count(), 6);
    assert.equal(await page.locator('.history .item').count(), 3);
    mock.control.failLists = false;
    await warning.waitFor({ state: 'detached' });
  }, { allowErrors: true }));
});
