// 模型回傳的思考文字：執行中、完成、展開、沒有資料，以及很長的文字與自動跟隨。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { runModel, shownSteps } from '../../infoweaver/web/js/timeline.js';
import { LONG_THOUGHT, answeredScript, failedScript } from './fixtures/content.mjs';
import { ask, scenario } from './scenario.mjs';

const RUN = { id: 'r1', question: 'q', agent: 'builtin' };
const withSeq = (script) => script.map((e, i) => ({ ...e, seq: i + 1, ts: new Date(1e12 + i * 1000).toISOString() }));
const thoughts = (events) => events.filter((e) => e.type === 'model.called').map((e) => e.payload.thinking);

test('思考文字排在它引發的工具步驟之前，不算成工具呼叫', () => {
  const model = runModel(withSeq(answeredScript(RUN)));
  const order = shownSteps(model.steps).map((s) => (s.thinking ? 'thinking' : s.tool));
  assert.deepEqual(order, ['thinking', 'search', 'thinking', 'read', 'thinking', 'view', 'search', 'thinking', 'submit', 'thinking', 'view', 'thinking', 'submit']);
  assert.equal(model.toolCalls, 7);
});

test('沒有欄位、null、空白或不是文字時，沒有思考的步驟', () => {
  for (const [name, events] of [['舊紀錄', failedScript(RUN)], ['外部 agent', answeredScript({ ...RUN, agent: 'codex' })]]) {
    assert.ok(events.every((e) => !('thinking' in e.payload)), name);
    assert.ok(shownSteps(runModel(withSeq(events)).steps).every((s) => !s.thinking), name);
  }
  for (const thinking of [null, '', ' \n ', 5, undefined]) {
    const [step] = runModel([{ type: 'model.called', payload: { purpose: 'agent', model: 'm', ms: 1, error: null, thinking } }]).steps;
    assert.equal(step.thinking, null);
  }
});

const blocks = (page) => page.locator('.thought');
const height = (locator) => locator.evaluate((node) => node.getBoundingClientRect().height);

describe('思考文字的畫面', { concurrency: 4 }, () => {
  test('執行中最新的一段顯示比較多行，下一段出現後收起；等待時仍顯示 Thinking', () => scenario({}, async ({ page, go, mock }) => {
    await go('ask');
    mock.control.pauseAfter = 8; // 第三次模型呼叫，還沒有呼叫工具
    await ask(page);
    await blocks(page).nth(2).waitFor();
    assert.deepEqual(await blocks(page).evaluateAll((nodes) => nodes.map((n) => n.classList.contains('latest'))), [false, false, true]);
    const [second, third] = [blocks(page).nth(1).locator('.thought-text'), blocks(page).nth(2).locator('.thought-text')];
    assert.ok(await height(third) > 2 * await height(second), '最新的一段比較高');
    assert.ok(await height(third) < 260, '很長的文字不會佔滿畫面');
    assert.match(await blocks(page).nth(2).innerText(), /Thinking\s+Model’s own notes, unverified[\s\S]*Show all[\s\S]*Only the first 20,000 characters were recorded/);
    await page.locator('.waiting').getByText('Thinking').waitFor();
    // 跟隨到底部，看得到目前的狀態。
    await page.waitForFunction(() => { const m = document.querySelector('.main'); return m.scrollHeight - m.scrollTop - m.clientHeight <= 2; });
    mock.resume();
    await page.locator('.citation').first().waitFor();
    assert.equal(await page.locator('.thought.latest').count(), 0);
    assert.equal(await blocks(page).count(), 6);
    assert.equal(await page.locator('.run-stats').getByText(/^7 tool calls$/).count(), 1);
    assert.ok(await height(third) < 80, '完成後只顯示開頭幾行');
  }));

  test('可以用鍵盤展開與收起；全文和紀錄相同，很長時在自己的範圍內捲動', () => scenario({ speed: 40 }, async ({ page, go }) => {
    await go('ask');
    await ask(page);
    await page.locator('.citation').first().waitFor();
    // submit 前的草稿含有引用標記，但不能點開。
    assert.match(await blocks(page).nth(3).textContent(), /Draft: [\s\S]*\[src2panel-2\]/);
    assert.equal(await page.locator('.thought .cite, .thought a').count(), 0);
    const long = blocks(page).nth(2);
    const more = long.locator('.expand');
    await more.press('Enter');
    assert.equal(await more.getAttribute('aria-expanded'), 'true');
    assert.equal(await more.innerText(), 'Show less');
    const text = long.getByRole('group', { name: 'Thinking' });
    assert.equal(await text.textContent(), LONG_THOUGHT.trim());
    const box = await text.evaluate((n) => [n.clientHeight, n.scrollHeight]);
    assert.ok(box[0] <= 420 && box[1] > 5000, `${box}`);
    await text.press('PageDown');
    await page.waitForFunction(() => document.querySelector('.thought-text.open').scrollTop > 0);
    await more.press('Enter');
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    assert.ok(await height(long.locator('.thought-text')) < 80);
    // 已經完整顯示的短文字沒有按鈕。
    await more.waitFor();
    assert.equal(await blocks(page).first().locator('.expand').isVisible(), false);
  }));

  test('展開或往上捲之後，新的內容不會改變正在看的位置', () => scenario({}, async ({ page, go, mock }) => {
    await go('ask');
    mock.control.pauseAfter = 8;
    await ask(page);
    const expand = blocks(page).nth(1).locator('.expand');
    await expand.waitFor();
    await blocks(page).nth(2).waitFor();
    await expand.click();
    await page.getByRole('button', { name: 'Jump to latest' }).waitFor();
    const place = () => blocks(page).nth(2).evaluate((n) => [n.getBoundingClientRect().top, n.querySelector('.thought-text').clientHeight].map(Math.round));
    await page.waitForTimeout(300);
    const before = await place();
    mock.resume();
    await page.locator('.citation').first().waitFor();
    assert.deepEqual(await place(), before);
    await page.getByRole('button', { name: 'Jump to latest' }).waitFor({ state: 'hidden' });
  }, { context: { viewport: { width: 1200, height: 620 } } }));

  test('舊紀錄與外部 agent 沒有思考的區塊', () => scenario({}, async ({ page, go }) => {
    for (const id of ['runcodex1', 'runbuiltin1']) {
      await go(`runs/${id}`);
      await page.locator('.answer').waitFor();
      assert.equal(await blocks(page).count(), 0, id);
      assert.equal(await page.getByText('own notes, unverified').count(), 0, id);
    }
  }));

  test('思考文字只顯示成文字，不執行 HTML，也不解析 Markdown', () => scenario({ hostile: true, speed: 40 }, async ({ page, go }) => {
    await go('ask');
    await ask(page);
    await page.locator('.citation').first().waitFor();
    assert.match(await blocks(page).first().locator('.thought-text').textContent(), /^<img src=x onerror=.*<script>/);
    assert.equal(await page.locator('.thought-text *').count(), 0);
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
  }));
});

test('事件的順序與文字和紀錄相同', () => {
  const events = withSeq(answeredScript(RUN));
  assert.deepEqual(runModel(events).steps.filter((s) => s.thinking).map((s) => s.thinking), thoughts(events).filter(Boolean));
});
