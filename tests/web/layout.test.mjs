// 三種寬度的版面、文字對比與減少動態設定。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { diagramProblems, layoutProblems, shellMoves } from './browser.mjs';
import { scenario } from './scenario.mjs';

const PAGES = [
  ['overview', '.files-card'], ['methods', '.methods-table'], ['sources', '.table'], ['sources/src1guide?unit=src1guide-3', '.panel .region'], ['sources/src3round?unit=src3round-3', '.panel .region'],
  ['sources/src4notes', '.panel .raw-text'], ['ask', '.guide'], ['runs/runcodex1', '.citation .region'], ['runs/runhermes1', '.citation'], ['runs/runbuiltin1', '.answer .notice'],
];

function lowContrast() {
  const parse = (color) => color.match(/[\d.]+/g).map(Number);
  const luminance = (rgb) => rgb.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const found = new Set();
  for (const node of document.querySelectorAll('#app *')) {
    const own = [...node.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    // 停用的按鈕不受對比規定限制；收折的側欄只顯示圖示。
    if (!own || !node.checkVisibility({ visibilityProperty: true }) || node.closest(':disabled, .sr-only, .side.closed')) continue;
    let behind = node;
    while (behind.parentElement && (parse(getComputedStyle(behind).backgroundColor)[3] ?? 1) < 1) behind = behind.parentElement;
    const [a, b] = [getComputedStyle(node).color, getComputedStyle(behind).backgroundColor].map((c) => luminance(parse(c)) + 0.05);
    const ratio = Math.max(a, b) / Math.min(a, b);
    if (ratio < 4.5) found.add(`${node.className || node.tagName} ${ratio.toFixed(2)}`);
  }
  return [...found];
}

describe('版面', { concurrency: 4 }, () => {
  test('App 外框不會位移：scrollIntoView、focus、Tab、直接設定捲動位置與改變視窗高度', () => scenario({}, async ({ page, go }) => {
    await go('runs/runcodex1');
    await page.locator('.citation .region').first().waitFor();
    assert.deepEqual(await shellMoves(page, '.citation'), [], '答案');
    await page.locator('.citation').last().click();
    await page.locator('.panel.on .units-list > li.sel').waitFor();
    assert.deepEqual(await shellMoves(page, '.citation'), [], '面板開啟');
    await page.locator('.panel.on .units-list > li.sel').evaluate((node) => node.scrollIntoView({ block: 'start' }));
    assert.deepEqual(await page.evaluate(layoutProblems), [], '捲動面板內的清單');
    await go('sources');
    await page.locator('.file-row a').last().waitFor();
    assert.deepEqual(await shellMoves(page, '.file-row a'), [], 'Sources');
  }, { context: { viewport: { width: 1920, height: 600 }, reducedMotion: 'reduce' } }));

  for (const [width, height] of [[1920, 1080], [1440, 844], [1024, 844], [390, 844]]) {
    test(`${width}px 沒有溢出、裁切、重疊，文字對比達到 AA`, () => scenario({}, async ({ page, go }) => {
      for (const [hash, ready] of PAGES) {
        await go(hash);
        await page.locator(ready).first().waitFor();
        await page.waitForLoadState('networkidle');
        assert.deepEqual(await page.evaluate(layoutProblems), [], hash);
        assert.deepEqual(await page.evaluate(lowContrast), [], hash);
        assert.equal(await page.evaluate(() => document.getAnimations().length), 0, '減少動態時不應有動畫');
      }
      // 面板開著時的問答，以及全部展開的 Overview。
      await go('runs/runcodex1');
      await page.locator('.answer .cite').first().click();
      await page.locator('.panel .region').waitFor();
      assert.deepEqual(await page.evaluate(layoutProblems), [], '面板與問答');
      await page.locator('.panel').getByRole('button', { name: 'Markdown', exact: true }).click();
      await page.locator('.markdown-view li.sel').waitFor();
      for (const label of ['Markdown', ...(width > 760 ? ['另一種寬度的面板'] : [])]) {
        if (label !== 'Markdown') await page.locator('.widen').click();
        assert.deepEqual(await page.evaluate(layoutProblems), [], label);
        assert.deepEqual(await page.evaluate(lowContrast), [], label);
      }
      await go('overview');
      await page.locator('.how').scrollIntoViewIfNeeded();
      assert.deepEqual(await page.evaluate(layoutProblems), [], 'Overview 的流程圖');
      assert.deepEqual(await page.evaluate(lowContrast), [], 'Overview 的流程圖');
      assert.deepEqual(await diagramProblems(page), []);
    }, { context: { viewport: { width, height }, reducedMotion: 'reduce' } }));
  }
});
