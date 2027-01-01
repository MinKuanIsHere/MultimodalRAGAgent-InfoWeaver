// 步驟增加時的自動捲動：只有使用者自己的操作會改變是否跟隨。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { post } from './mock-server.mjs';
import { scenario } from './scenario.mjs';

const context = { viewport: { width: 1200, height: 560 } };

/** 開啟一個由測試控制步驟的外部問答，內容已經超過一個畫面。 */
const live = (run) => scenario({}, async ({ page, go, mock }) => {
  const { run_id: id } = await post(mock, 'tools/start', { question: '溫度上限？', agent: 'codex' });
  await go(`runs/${id}`);
  let steps = 1;
  const add = async () => {
    await post(mock, 'tools/search', { run_id: id, query: '。' });
    steps += 1;
    await page.locator('.step').nth(steps - 1).getByText(/Found/).waitFor();
  };
  const jump = page.getByRole('button', { name: 'Jump to latest' });
  const top = () => page.locator('.main').evaluate((node) => node.scrollTop);
  const atEnd = () => page.waitForFunction(() => {
    const node = document.querySelector('.main');
    return node.scrollTop > 0 && node.scrollHeight - node.scrollTop - node.clientHeight <= 2;
  });
  await page.locator('.step').first().waitFor();
  await add();
  await add();
  await atEnd();
  await run({ page, mock, id, add, jump, top, atEnd });
}, { context });

/** 平滑捲動結束後的位置。 */
const settled = async (page, top) => {
  let last = await top();
  for (;;) {
    await page.waitForTimeout(250);
    const now = await top();
    if (now === last) return now;
    last = now;
  }
};

describe('自動跟隨', { concurrency: 4 }, () => {
  test('新的步驟與答案會捲到底部；結束後不再需要 Jump to latest', () => live(async ({ page, mock, id, add, jump, atEnd }) => {
    assert.equal(await jump.isVisible(), false);
    await add();
    await atEnd();
    await post(mock, 'tools/read', { run_id: id, unit_id: 'src1guide-3' });
    await post(mock, 'tools/submit', { run_id: id, answer: '28 °C [src1guide-3]', citations: ['src1guide-3'] });
    await page.locator('.citation').waitFor();
    await atEnd();
    assert.equal(await jump.isVisible(), false);
  }));

  test('往上捲就停止，內容增加不會改變位置；按下按鈕後恢復', () => live(async ({ page, add, jump, top, atEnd }) => {
    await page.mouse.move(700, 250);
    await page.mouse.wheel(0, -200);
    await jump.waitFor();
    const place = await settled(page, top);
    await add();
    await add();
    assert.equal(await settled(page, top), place);
    assert.equal(await jump.isVisible(), true);
    await jump.click();
    await atEnd();
    await jump.waitFor({ state: 'hidden' });
    await add();
    await atEnd();
  }));

  test('自己捲回底部就恢復；鍵盤往上也會停止', () => live(async ({ page, add, jump, atEnd }) => {
    await page.mouse.move(700, 250);
    await page.mouse.wheel(0, -200);
    await jump.waitFor();
    await page.mouse.wheel(0, 2000);
    await jump.waitFor({ state: 'hidden' });
    await add();
    await atEnd();
    await page.locator('.main').focus();
    await page.keyboard.press('PageUp');
    await jump.waitFor();
    await page.keyboard.press('End');
    await jump.waitFor({ state: 'hidden' });
  }));

  test('平滑捲動進行中往上捲：立即停止，不會被拉回去', () => live(async ({ page, add, jump, top }) => {
    // 新的步驟開始平滑捲動後，在還沒到底部的那一格往上捲。
    await page.evaluate(() => {
      const main = document.querySelector('.main');
      const start = main.scrollTop;
      window.__stopped = new Promise((resolve) => {
        const watch = () => {
          const left = main.scrollHeight - main.scrollTop - main.clientHeight;
          if (main.scrollTop > start && left > 30) {
            main.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, bubbles: true }));
            resolve({ top: main.scrollTop, left });
          } else requestAnimationFrame(watch);
        };
        watch();
      });
    });
    await add();
    const stopped = await page.evaluate(() => window.__stopped);
    assert.ok(stopped.left > 30, '捲動還沒有結束');
    await jump.waitFor();
    assert.ok(Math.abs(await settled(page, top) - stopped.top) <= 1, `${stopped.top} → ${await top()}`);
    await add();
    assert.ok(Math.abs(await settled(page, top) - stopped.top) <= 1, '之後的步驟也不會拉回去');
  }));
});
