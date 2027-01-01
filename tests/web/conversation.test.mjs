// 以真實瀏覽器操作 mock server：提問、步驟、答案、重播與內嵌資料。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ask, isFocused, preferNarrow, scenario, videoAt } from './scenario.mjs';

describe('問答', { concurrency: 4 }, () => {
  test('即時問答：步驟、看過的畫面、被退回的引用與答案', () => scenario({}, async ({ page, go, mock }) => {
    await go('ask');
    mock.control.pauseAfter = 5;
    await ask(page);
    await page.locator('.waiting').getByText('Thinking').waitFor();
    await page.locator('.step.tool-search').waitFor();
    await page.locator('.history .tag.running').waitFor();
    assert.equal(await page.locator('.answer').count(), 0);
    // 執行中只在目前的步驟旁顯示進行中與經過時間，沒有用量。
    assert.match(await page.locator('.waiting').innerText(), /In progress, \d+ s/);
    assert.equal(await page.locator('.run-stats').isVisible(), false);
    assert.doesNotMatch(await page.locator('.run').innerText(), /tokens|tool call/);
    mock.resume();
    await page.locator('.citation').nth(2).waitFor();
    assert.equal(await page.locator('.step').count(), 7);
    assert.equal(await page.locator('.shot img').count(), 2);
    assert.match(await page.locator('.step.rejected').innerText(), /Rejected 1 citation[\s\S]*src3round-3/);
    assert.match(await page.locator('.step').last().innerText(), /Accepted 3 citations/);
    assert.equal(await page.locator('.step.failed').count(), 0);
    assert.equal(await page.locator('.answer .cite').count(), 3);
    // 由上往下是問題、步驟、答案，最後才是狀態與用量。
    const edges = await page.evaluate(() => ['.question', '.steps', '.answer', '.run-stats'].map((s) => { const box = document.querySelector(s).getBoundingClientRect(); return [box.top, box.bottom]; }));
    edges.slice(1).forEach(([top], i) => assert.ok(top >= edges[i][1], `順序不對：${edges}`));
    assert.equal(await page.locator('.waiting').isVisible(), false);
    await page.getByRole('button', { name: 'Hide steps' }).click();
    assert.equal(await page.locator('.step:visible').count(), 0);
    await page.getByRole('button', { name: 'Show steps' }).click();
    assert.equal(await page.locator('.step:visible').count(), 7);
  }));

  test('舊紀錄的中文 summary 以英文顯示，也能判斷被退回的引用', () => scenario({}, async ({ page, go }) => {
    await go('runs/runcodex1');
    assert.match(await page.locator('.step.rejected').innerText(), /Rejected 1 citation[\s\S]*Not seen yet:[\s\S]*src3round-3/);
    assert.match(await page.locator('.step').first().innerText(), /Up to 30 calls/);
  }));

  test('從引用與步驟開啟面板，看到 PDF 頁、圖片區域與影片時間點', () => scenario({}, async ({ page, go }) => {
    await preferNarrow(page);
    await go('runs/runcodex1');
    const panel = page.locator('.panel.on');
    const cites = page.locator('.answer .cite');
    await cites.first().click();
    await panel.getByText('Page 3 / 4').waitFor();
    await panel.locator('.region').waitFor();
    assert.equal(new URL(page.url()).hash, '#/runs/runcodex1', '不離開目前的頁面');
    assert.equal(await page.locator('.answer').isVisible(), true);
    await page.keyboard.press('Escape');
    assert.equal(await isFocused(cites.first()), true, '關閉後 focus 回到引用');

    await cites.nth(1).click();
    await panel.getByText('control-panel.png').waitFor();
    await panel.locator('.region').waitFor();
    const ratio = await panel.locator('.region').evaluate((box) => {
      const [r, p] = [box.getBoundingClientRect(), box.parentElement.getBoundingClientRect()];
      return [(r.left - p.left) / p.width, (r.top - p.top) / p.height, r.width / p.width, r.height / p.height];
    });
    [100 / 1280, 250 / 800, 320 / 1280, 330 / 800].forEach((expected, i) => assert.ok(Math.abs(ratio[i] - expected) < 0.01, `區域位置 ${ratio}`));

    // 面板開著時也能改看別的引用；步驟中的證據使用同一個面板。
    await cites.nth(2).click();
    assert.equal(await videoAt(page), 12);
    const evidence = page.locator('.step.tool-read .evidence').first();
    await evidence.click();
    await panel.locator('h2').getByText('greenhouse-guide.pdf').waitFor();
    await page.getByRole('button', { name: 'Close source' }).click();
    assert.equal(await isFocused(evidence), true);
  }));

  test('打開已完成的問答從問題開始；重播可暫停、逐步與拖曳', () => scenario({}, async ({ page, go }) => {
    await go('runs/runcodex1');
    await page.locator('.citation').nth(2).waitFor();
    assert.equal(await page.locator('.main').evaluate((node) => node.scrollTop), 0);
    assert.equal(await page.locator('.jump:visible, .player').count(), 0);
    const replay = page.locator('.run-actions').getByRole('button', { name: 'Replay' });
    await replay.click();
    await page.locator('.step').nth(1).waitFor();
    await page.getByRole('button', { name: 'Pause' }).click();
    const player = page.locator('.player');
    const range = page.getByLabel('Replay position');
    await range.fill('3');
    assert.equal(await page.locator('.step').count(), 1);
    assert.equal(await page.locator('.citation').count(), 0);
    const start = await player.innerText();
    assert.match(start, /Step 1 \/ 8\s+Real time \d+ ms \/ [\d.]+ s/);
    await page.getByRole('button', { name: 'Next step' }).click();
    assert.match(await player.innerText(), /Step 2 \/ 8/);
    assert.equal(await page.locator('.step').count(), 2);
    await page.getByRole('button', { name: 'Previous step' }).click();
    assert.equal(await player.innerText(), start);
    await page.getByRole('button', { name: 'Close replay' }).click();
    await page.locator('.citation').nth(2).waitFor();
    assert.equal(await isFocused(replay), true);
    // 外部 agent 只有搜尋用的 embedding，不能顯示成它的用量。
    assert.match(await page.locator('.run-stats').innerText(), /Agent token usage not provided/);
    await go('runs/runbuiltin1');
    await page.locator('.run-stats').getByText(/\d tokens in$/).waitFor();
  }));

  test('證據不足與失敗的問答會說明原因', () => scenario({}, async ({ page, go }) => {
    await go('runs/runhermes1');
    await page.getByText('do not hold enough evidence').waitFor();
    await go('runs/runbuiltin1');
    await page.getByText('This run did not finish').waitFor();
    assert.match(await page.locator('.answer').innerText(), /The model call failed: ReadTimeout/);
    assert.match(await page.locator('.step.failed').first().innerText(), /The picture is 900 x 1200 pixels/);
  }));

  test('證據不足、失敗與沒有步驟的問答，也在最後顯示狀態與用量', () => scenario({}, async ({ page, go }) => {
    const last = async (name) => {
      const stats = page.locator('.run-stats');
      await stats.waitFor();
      const [answer, usage] = await page.evaluate(() => ['.answer', '.run-stats'].map((s) => document.querySelector(s).getBoundingClientRect()));
      assert.ok(usage.top >= answer.bottom, name);
      assert.equal(await page.locator('.waiting').isVisible(), false, name);
      return stats.innerText();
    };
    await go('runs/runhermes1');
    assert.match(await last('證據不足'), /Hermes\s+Not enough evidence\s+[\d.]+ m?s total\s+\d+ tool calls/);
    await go('runs/runbuiltin1');
    assert.match(await last('失敗'), /Built-in agent\s+Failed\s+[\d.]+ m?s total\s+2 tool calls\s+[\d,]+ tokens in\s+\d+ tokens out/);
    await page.route('**/api/runs/runbuiltin1/export', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), events: [] } });
    });
    await page.reload();
    await page.getByText('No steps were recorded for this run.').waitFor();
    assert.match(await last('沒有步驟'), /Built-in agent\s+Failed/);
    assert.match(await page.locator('.answer').innerText(), /ReadTimeout/);
  }));

  test('斷線時顯示重新連線，恢復後步驟完整且不重複', () => scenario({ speed: 2 }, async ({ page, go, mock }) => {
    await go('ask');
    await ask(page);
    await page.locator('.step').nth(1).waitFor();
    mock.control.refuseStreams = true;
    mock.dropStreams();
    await page.getByText('Connection lost. Reconnecting').waitFor();
    assert.ok(await page.locator('.step').count() >= 2);
    mock.control.refuseStreams = false;
    await page.locator('.citation').nth(2).waitFor();
    assert.equal(await page.locator('.step').count(), 7);
    assert.equal(await page.getByText('Connection lost').count(), 0);
  }, { allowErrors: true }));

  test('模型回覆較慢時顯示等待的時間', () => scenario({ speed: 0.01 }, async ({ page, go }) => {
    await page.clock.install();
    await go('ask');
    await ask(page);
    await page.locator('.waiting').getByText('Thinking').waitFor();
    await page.clock.runFor(20_000);
    await page.locator('.waited').getByText(/^\s*(19|2\d) s$/).waitFor();
    await page.getByText('One model reply can take more than a minute.').waitFor();
  }));

  test('內嵌 export 不呼叫 API，也能播放與查看引用', () => scenario({}, async ({ page, mock }) => {
    const calls = [];
    page.on('request', (request) => { if (request.url().includes('/api/')) calls.push(request.url()); });
    await page.goto(`${mock.url}/demo#/ask`);
    await page.getByRole('heading', { name: 'Recorded questions' }).waitFor();
    assert.equal(await page.locator('.composer').count(), 0);
    await page.locator('.main .row').first().click();
    await page.locator('.step').nth(1).waitFor();
    await page.goto(`${mock.url}/demo#/runs/runcodex1`);
    await page.locator('.answer .cite').nth(2).click();
    assert.equal(await videoAt(page), 12);
    // 離線資料不能上傳，也不顯示外部的人打不開的 repo。
    await page.goto(`${mock.url}/demo#/sources`);
    await page.locator('.table').waitFor();
    assert.equal(await page.locator('.upload, .path-import').count(), 0);
    await page.goto(`${mock.url}/demo#/overview`);
    await page.locator('.files-card').waitFor();
    assert.equal(await page.locator('.repo').count(), 0);
    assert.deepEqual(calls, []);
  }));

  test('只用鍵盤就能提問、開啟引用與瀏覽單元，focus 看得見', () => scenario({}, async ({ page, go }) => {
    const tabTo = async (locator, limit = 40) => {
      for (let i = 0; i < limit && !await isFocused(locator); i += 1) await page.keyboard.press('Tab');
      assert.equal(await isFocused(locator), true);
      assert.equal(await locator.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
    };
    await go('overview');
    await page.locator('.how').waitFor();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'main');
    await tabTo(page.locator('.how-note a'));
    await page.keyboard.press('Enter');
    await page.locator('.methods').waitFor();

    await go('ask');
    await page.waitForFunction(() => document.activeElement.id === 'question');
    await page.keyboard.type('第一行');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('第二行');
    assert.equal(await page.locator('#question').inputValue(), '第一行\n第二行');
    await page.keyboard.press('Enter');
    const cite = page.locator('.answer .cite').first();
    await cite.waitFor();
    await tabTo(cite);
    await page.keyboard.press('Enter');
    await page.locator('.panel .region').waitFor();
    assert.equal(await isFocused(page.getByRole('button', { name: 'Close source' })), true);
    await tabTo(page.locator('.units-list .unit-head').first());
    await page.keyboard.press('Enter');
    await page.getByText('Page 1 / 4').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await isFocused(cite), true);
  }));
});
