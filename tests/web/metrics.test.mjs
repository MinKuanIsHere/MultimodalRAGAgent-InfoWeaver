// 耗時、模型用量、快取與 Markdown 分段的純函式，以及它們在畫面上的樣子。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createEmbeddedData } from '../../infoweaver/web/js/data.js';
import { splitMarkdown } from '../../infoweaver/web/js/markdown.js';
import { englishSummary } from '../../infoweaver/web/js/old-format.js';
import { jobModel, runModel } from '../../infoweaver/web/js/timeline.js';
import { layoutProblems } from './browser.mjs';
import { jobScript, units } from './fixtures/content.mjs';
import { ask, scenario, videoAt } from './scenario.mjs';

const at = (seconds, type, payload) => ({ ts: new Date(1e12 + seconds * 1000).toISOString(), type, payload });
const stage = (end, name, ms, detail = null) => at(end, 'source.stage', { source_id: 'v', stage: name, ms, detail });
const call = (purpose, input, output, error = null) => at(0, 'model.called', { purpose, model: `${purpose}-model`, ms: 1, input_tokens: input, output_tokens: output, error });
const begin = [at(0, 'job.started', { id: 'j', total: 1 }), at(1, 'source.started', { source_id: 'v', path: 'clip.mp4' })];
const end = (seconds, status = 'indexed') => [at(seconds, 'source.finished', { source_id: 'v', status, units: 2, assets: 2, error: null }), at(seconds, 'job.finished', { id: 'j', total: 1, status: 'finished', done: 1, failed: 0 })];

test('同時進行的部分只算一次；總耗時是開始到結束', () => {
  // 語音與畫面同時解析：1–3 秒與 1–8 秒；語音在 3–4 秒描述，畫面在 8–20 秒描述。
  const model = jobModel([...begin, stage(3, 'parse', 2000, 'audio'), stage(4, 'describe', 1000, 'speech, 1 parts'), stage(8, 'parse', 7000, '2 frames of 30 s'),
    stage(20, 'describe', 12000, '2 frames'), stage(21, 'index', 900, '3 units'), ...end(22)]);
  const { stages, elapsed } = model.files[0];
  assert.deepEqual([stages.parse.ms, stages.describe.ms, stages.index.ms, elapsed, model.elapsed], [7000, 13000, 900, 21000, 22000]);
  assert.match(stages.parse.detail, /audio; 2 frames/);
});

test('執行中的階段：影片的畫面還在解析時，不會顯示成建立索引', () => {
  const steps = [stage(3, 'parse', 2000, 'audio'), stage(4, 'describe', 1000, 'speech, 1 parts'), stage(8, 'parse', 7000, '2 frames of 30 s'), stage(20, 'describe', 12000, '2 frames'), stage(21, 'index', 900)];
  const active = steps.map((_, i) => jobModel([...begin, ...steps.slice(0, i)]).files[0].active);
  assert.deepEqual([...active, jobModel([...begin, ...steps]).files[0].active], ['parse', 'parse', 'parse', 'describe', 'index', null]);
});

test('token 只加總有回報的呼叫，沒有回報與失敗的分開計算', () => {
  const { usage, reused } = jobModel([...begin, stage(2, 'parse', 10), call('describe', 100, 20), call('describe', null, null, 'HTTP 500'), call('speech', null, null),
    stage(3, 'describe', 10, '1 frames'), call('embed', 7, 0), stage(4, 'index', 5), ...end(5)]);
  assert.deepEqual(usage, { calls: 4, failed: 1, input: 107, output: 20, unreported: { 'describe-model': 1, 'speech-model': 1 } });
  assert.equal(reused, null);
});

test('描述的項目多於模型呼叫時，標示使用了快取', () => {
  const run = (calls, status) => jobModel([...begin, stage(2, 'parse', 10), ...Array.from({ length: calls }, () => call('describe', 5, 5)), stage(3, 'describe', 10, '14 frames'), call('embed', 7, 0), ...end(5, status)]).reused;
  assert.deepEqual(run(0), { count: 14, items: 14, exact: true, certain: true });
  assert.deepEqual(run(11), { count: 3, items: 14, exact: false, certain: true });
  assert.equal(run(14), null);
  assert.equal(run(13, 'partial').certain, false, '不完整的檔案可能是項目無法讀取');
  assert.equal(jobModel([...begin, stage(3, 'describe', 10, '14 frames')]).reused, null, '結束前不能判斷');
});

test('重新執行的匯入不混入中斷前的用量', () => {
  const model = jobModel([...begin, call('describe', 5, 5), ...end(3, 'failed'), ...begin, call('describe', 9, 1), ...end(9)]);
  assert.deepEqual([model.usage.calls, model.usage.input, model.earlierCalls], [1, 9, 1]);
});

test('多個檔案的匯入：合計和事件相同', () => {
  const script = jobScript({ id: 'j', total: 6 });
  const calls = script.filter((e) => e.type === 'model.called').map((e) => e.payload);
  const { usage } = jobModel(script);
  const sum = (key) => calls.reduce((total, c) => total + (c[key] ?? 0), 0);
  assert.deepEqual([usage.calls, usage.input, usage.output], [calls.length, sum('input_tokens'), sum('output_tokens')]);
  assert.deepEqual(usage.unreported, { 'mock-transcribe': 1 });
});

test('Markdown 依單元分段；內容中類似的註解不會被分開', () => {
  const text = 'intro\n\n<!-- a-1 {"page":1} -->\n![page](/api/assets/x)\n\n# T\n\n<!-- b-1 {} -->\nstill a-1\n\n<!-- a-2 {broken} -->\nend\n';
  assert.deepEqual(splitMarkdown(text, 'a').map(({ id, locator }) => [id, locator]), [[null, null], ['a-1', { page: 1 }], ['a-2', null]]);
  assert.match(splitMarkdown(text, 'a')[1].text, /# T\n\n<!-- b-1 \{\} -->\nstill a-1$/);
  assert.deepEqual(splitMarkdown('', 'a'), []);
});

test('內嵌資料的 Markdown 和 API 的格式相同', async () => {
  const own = units.filter((u) => u.source_id === 'src1guide');
  const data = createEmbeddedData({ units: own, sources: [{ id: 'src1guide' }] });
  const segments = splitMarkdown(await data.getMarkdown('src1guide'), 'src1guide');
  assert.deepEqual(segments.map(({ id, locator }) => [id, locator]), own.map(({ id, locator }) => [id, locator]));
  assert.ok(segments[2].text.startsWith('![table](/api/assets/src1guidep3)\n\n| '));
});

test('舊紀錄的摘要換成目前的英文格式，英文摘要不變', () => {
  for (const [old, english] of [
    ['最多查詢 30 次', 'Up to 30 calls'], ['找到 1 個單元', 'Found 1 unit'], ['找到 8 個單元（已降級：只有關鍵字搜尋）', 'Found 8 units (keywords only)'],
    ['a/manual.pdf，第 7 頁，Placement', 'a/manual.pdf, page 7, Placement'], ['clip.mp4，7.4 秒，1920x1080，區域 [1, 2, 3, 4]', 'clip.mp4, 7.4 s · 1920×1080 · region 1, 2, 3, 4'],
    ['m.pdf，第 7 頁，2400x1350，縮為 0.8333 倍', 'm.pdf, page 7 · 2400×1350 · scaled 0.83×'], ['logo.png，550x534', 'logo.png · 550×534'],
    ['clip.mp4，1 到 2.5 秒，共 3 個單元', 'clip.mp4, 1–2.5 s · 3 units'], ['接受 1 個引用', 'Accepted 1 citation'],
  ]) assert.equal(englishSummary(old), english);
  assert.equal(englishSummary('a.png · 550×534'), 'a.png · 550×534');
  assert.equal(englishSummary(undefined), undefined);
});

const file = (name, content = `# ${name}\ncontent`) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(content) });

describe('畫面上的耗時、用量與 Markdown', { concurrency: 4 }, () => {
  test('上傳：顯示階段、總耗時、呼叫與 token；快取與沒有回報的模型會說明', () => scenario({}, async ({ page, go, mock }) => {
    await go('sources');
    await page.locator('.dropzone button:enabled').waitFor();
    mock.control.uploads = [null, { cached: true }, { silent: true }];
    await page.locator('#upload-files').setInputFiles([file('fresh.md'), file('again.md'), file('voice.md')]);
    const row = (name) => page.locator('.uploads > li').filter({ hasText: name });
    await row('voice.md').getByText('Ready', { exact: true }).waitFor();
    const text = (name) => row(name).locator('.upload-metrics').innerText();
    assert.match(await text('fresh.md'), /380 ms[\s\S]*420 ms[\s\S]*90 ms[\s\S]*total\s+2 model calls\s+1,260 tokens in\s+340 tokens out$/);
    assert.match(await text('again.md'), /1 model call\s+60 tokens in[\s\S]*Cached: all 1 description came from an earlier import/);
    assert.match(await text('voice.md'), /2 model calls\s+60 tokens in[\s\S]*leave out 1 call to mock-describe, which reported no usage/);
    assert.deepEqual(await page.evaluate(layoutProblems), []);
  }));

  test('匯入中就有經過時間與累計的用量', () => scenario({}, async ({ page, go, mock }) => {
    await go('sources');
    await page.locator('.dropzone button:enabled').waitFor();
    mock.control.pauseAfter = 4; // describe 的呼叫已經回來，階段還沒結束
    await page.locator('#upload-files').setInputFiles([file('slow.md')]);
    const metrics = page.locator('.upload-metrics');
    await metrics.getByText('1,200 tokens in').waitFor();
    await metrics.getByText(/^\d+ s so far$/).waitFor();
    mock.resume();
    await metrics.getByText(/total$/).waitFor();
  }));

  test('多個檔案的匯入只顯示整體的用量，並說明原因', () => scenario({}, async ({ page, go }) => {
    await go('sources');
    await page.getByText('Import from the data folder on the server').click();
    await page.getByRole('button', { name: 'Start import' }).click();
    await page.locator('.job').getByText('Last import').waitFor();
    const usage = jobModel(jobScript({ id: 'j' })).usage;
    const shown = await page.locator('.job-usage').innerText();
    for (const value of [usage.calls, usage.input, usage.output]) assert.ok(shown.includes(value.toLocaleString('en-US')), `${value}: ${shown}`);
    assert.match(shown, /totals for the whole import/);
    assert.match(shown, /leave out 1 call to mock-transcribe/);
    assert.equal(await page.locator('.job-files .file-total').count(), 6);
    assert.doesNotMatch(await page.locator('.job-files').innerText(), /token/);
  }));

  test('問答執行中只顯示經過時間，結束後才顯示總時間、工具次數與 token', () => scenario({}, async ({ page, go, mock }) => {
    await go('ask');
    mock.control.pauseAfter = 5;
    await ask(page);
    const stats = page.locator('.run-stats');
    await page.locator('.so-far').getByText(/^[1-9]\d* s$/).waitFor();
    assert.equal(await stats.isVisible(), false);
    assert.equal(await stats.textContent(), '');
    mock.resume();
    await page.locator('.citation').first().waitFor();
    assert.match(await stats.innerText(), /[\d.]+ m?s total\s+7 tool calls\s+6,300 tokens in\s+420 tokens out/);
  }));

  test('Markdown 對照：點一段會移到原始頁面，換檢視時保留選取的位置', () => scenario({}, async ({ page, go }) => {
    await go('sources/src1guide');
    const panel = page.locator('.panel');
    await panel.getByRole('button', { name: 'Markdown', exact: true }).click();
    const parts = panel.locator('.markdown-view .units-list > li');
    await parts.nth(3).waitFor();
    assert.equal(await parts.count(), 4);
    assert.equal(await parts.nth(2).locator('table').count(), 1);
    await parts.nth(2).locator('table').click();
    await panel.getByText('Page 3 / 4').waitFor();
    await panel.locator('.region').waitFor();
    assert.equal(await parts.nth(2).evaluate((node) => node.classList.contains('sel')), true);
    // 換頁時，旁邊的 Markdown 也跟著移動。
    await panel.getByRole('button', { name: 'Next page' }).click();
    await panel.locator('.markdown-view li.sel').getByText('src1guide-4').waitFor();
    await panel.getByRole('button', { name: 'Evidence', exact: true }).click();
    await panel.locator('.units-list > li.sel').getByText('src1guide-4').first().waitFor();
    // 換成影片時維持選擇的檢視，並以鍵盤移到時間點。
    await panel.getByRole('button', { name: 'Markdown', exact: true }).click();
    await go('sources/src3round');
    await panel.getByText('morning-round.webm').waitFor();
    await parts.nth(2).locator('.unit-head').press('Enter');
    assert.equal(await videoAt(page), 12);
  }));

  test('上千個單元的 Markdown 只畫出附近的部分', () => scenario({ long: true }, async ({ page, go }) => {
    await go('sources/src7long?unit=src7long-900');
    await page.locator('.panel').getByRole('button', { name: 'Markdown', exact: true }).click();
    const parts = page.locator('.markdown-view .units-list > li');
    await page.locator('.markdown-view li.sel').getByText('src7long-900', { exact: true }).waitFor();
    assert.ok(await parts.count() <= 120, `${await parts.count()}`);
    // 加寬後文字重新換行，選取的一段仍在最上面。
    for (const name of ['Narrow panel', 'Widen panel to compare side by side']) {
      await page.getByRole('button', { name }).click();
      await page.waitForFunction(() => {
        const [pane, chosen] = ['.markdown-view .units', '.markdown-view li.sel'].map((s) => document.querySelector(s).getBoundingClientRect().top);
        return !document.getAnimations().length && Math.abs(chosen - pane - 8) <= 2;
      });
    }
  }));

  const WIDTH_KEY = 'infoweaver-panel-width';
  const WIDEN = 'Widen panel to compare side by side';
  /** old：舊版在載入時寫入的值，不代表使用者的選擇。 */
  for (const old of [null, 'normal']) {
    test(`面板預設是寬的，按 Narrow 後重新載入仍是窄的；${old ? `瀏覽器存有舊的 ${old}` : '新的瀏覽器'}`, () => scenario({}, async ({ page, go }) => {
      if (old) await page.addInitScript((value) => localStorage.setItem('infoweaver-panel', value), old);
      const stored = () => page.evaluate((key) => localStorage.getItem(key), WIDTH_KEY);
      const width = () => page.locator('.panel').evaluate((node) => node.getBoundingClientRect().width);
      await go('sources/src1guide?unit=src1guide-3');
      await page.locator('.panel .region').waitFor();
      assert.ok(await width() >= 900, '第一次開啟是寬的');
      assert.equal(await stored(), null, '沒有按過按鈕時不寫入');
      await page.getByRole('button', { name: 'Narrow panel' }).click();
      assert.ok(await width() <= 620);
      await page.reload();
      await page.getByRole('button', { name: WIDEN }).waitFor();
      assert.ok(await width() <= 620, '重新載入後仍是窄的');
      await page.getByRole('button', { name: WIDEN }).click();
      await page.reload();
      await page.getByRole('button', { name: 'Narrow panel' }).waitFor();
      assert.ok(await width() >= 900, '改回寬的也會記住');
    }, { context: { viewport: { width: 1440, height: 844 }, reducedMotion: 'reduce' } }));
  }

  test('視窗不夠寬時預設維持窄的，仍可以加寬；視窗變寬時跟著改變，使用者的選擇優先', () => scenario({}, async ({ page, go }) => {
    await go('sources/src1guide?unit=src1guide-3');
    await page.getByRole('button', { name: WIDEN }).waitFor();
    await page.setViewportSize({ width: 1440, height: 844 });
    await page.getByRole('button', { name: 'Narrow panel' }).waitFor();
    await page.setViewportSize({ width: 1024, height: 844 });
    await page.getByRole('button', { name: WIDEN }).click();
    assert.deepEqual(await page.evaluate(layoutProblems), []);
    await page.reload();
    await page.getByRole('button', { name: 'Narrow panel' }).waitFor();
  }, { context: { viewport: { width: 1024, height: 844 }, reducedMotion: 'reduce' } }));

  test('寬的面板左右並排，1920 px 時不蓋住內容；手機沒有這個按鈕', async () => {
    const boxes = (page) => page.evaluate(() => ['.panel .viewer', '.panel .evidence-pane', '.panel', '.content'].map((s) => { const { left, right, top } = document.querySelector(s).getBoundingClientRect(); return { left, right, top }; }));
    const settled = (page, min) => page.waitForFunction((w) => document.querySelector('.panel.on').getBoundingClientRect().width >= w && !document.getAnimations().length, min);
    await scenario({}, async ({ page, go }) => {
      await go('sources/src1guide?unit=src1guide-3');
      await page.locator('.panel .region').waitFor();
      await settled(page, 1200);
      const [viewer, pane, panel, content] = await boxes(page);
      assert.ok(viewer.right <= pane.left + 1 && Math.abs(viewer.top - pane.top) < 2, '左右並排');
      assert.ok(content.right <= panel.left + 1, '1920 px 時內容沒有被面板蓋住');
      assert.deepEqual(await page.evaluate(layoutProblems), []);
      await page.getByRole('button', { name: 'Narrow panel' }).click();
      await page.waitForFunction(() => document.querySelector('.panel').getBoundingClientRect().width <= 720);
    }, { context: { viewport: { width: 1920, height: 1080 }, reducedMotion: 'reduce' } });
    await scenario({}, async ({ page, go }) => {
      await go('sources/src1guide');
      await page.locator('.panel .units-list').waitFor();
      assert.equal(await page.locator('.widen').isVisible(), false);
    }, { context: { viewport: { width: 390, height: 844 } } });
  });
});
