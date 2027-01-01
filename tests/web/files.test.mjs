// All files：搜尋、篩選、排序與每個檔案的匯入資訊。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { COLUMNS, filterFiles, sortFiles, usageOf } from '../../infoweaver/web/js/file-list.js';
import { layoutProblems } from './browser.mjs';
import { post } from './mock-server.mjs';
import { imports, sources } from './fixtures/content.mjs';
import { preferNarrow, scenario } from './scenario.mjs';

const SIZES = { src1guide: 900, src2panel: 200, src3round: 7000, src4notes: 40, src5scans: null, src6clips: 60 };
const files = sources.map((s, i) => ({ ...s, size: SIZES[s.id], units: i === 5 ? undefined : 10 - i, import: imports[s.id] }));
const ids = (list) => list.map((s) => s.id);

test('搜尋比對檔名與路徑，不分大小寫，可以和類型、狀態一起使用', () => {
  assert.deepEqual(ids(filterFiles(files, { query: ' GREENHOUSE ' })), ['src1guide']);
  assert.deepEqual(ids(filterFiles(files, { query: 'videos/' })), ['src3round', 'src6clips']);
  assert.deepEqual(ids(filterFiles(files, { query: 'round', status: 'failed' })), ['src6clips']);
  assert.deepEqual(ids(filterFiles(files, { type: 'pdf' })), ['src1guide', 'src5scans']);
  assert.deepEqual(filterFiles(files, { type: 'audio' }), []);
  assert.equal(filterFiles(files, {}).length, files.length);
});

test('每個欄位都能升冪與降冪；沒有數值的檔案一律在最後', () => {
  const empty = { size: ['src5scans'], units: ['src6clips'], imported: ['src6clips'], time: ['src6clips'], calls: ['src5scans', 'src6clips'], input: ['src5scans', 'src6clips'], output: ['src5scans', 'src6clips'] };
  const ascending = {
    file: ['src2panel', 'src6clips', 'src1guide', 'src4notes', 'src3round', 'src5scans'],
    type: ['src2panel', 'src1guide', 'src5scans', 'src4notes', 'src3round', 'src6clips'],
    size: ['src4notes', 'src6clips', 'src2panel', 'src1guide', 'src3round'],
    units: ['src5scans', 'src4notes', 'src3round', 'src2panel', 'src1guide'],
    status: ['src1guide', 'src2panel', 'src3round', 'src4notes', 'src5scans', 'src6clips'],
    imported: ['src5scans', 'src3round', 'src1guide', 'src2panel', 'src4notes'],
    time: ['src4notes', 'src2panel', 'src5scans', 'src1guide', 'src3round'],
    calls: ['src4notes', 'src2panel', 'src1guide', 'src3round'],
    input: ['src4notes', 'src2panel', 'src1guide', 'src3round'],
    output: ['src4notes', 'src2panel', 'src3round', 'src1guide'],
  };
  assert.deepEqual(COLUMNS.map((c) => c.id), Object.keys(ascending));
  for (const { id, value } of COLUMNS) {
    const last = empty[id] ?? [];
    assert.deepEqual(ids(sortFiles(files, { column: id })), [...ascending[id], ...last], id);
    const down = sortFiles(files, { column: id, descending: true });
    assert.deepEqual(ids(down).slice(files.length - last.length), last, `${id} 降冪時沒有數值的在最後`);
    const keys = down.slice(0, files.length - last.length).map(value);
    assert.ok(keys.every((key, i) => !i || (typeof key === 'string' ? key.localeCompare(keys[i - 1]) <= 0 : key <= keys[i - 1])), `${id}: ${keys}`);
  }
  assert.equal(sortFiles(files, {}), files, '沒有選擇時維持原本的順序');
});

test('0 是真正的 0；舊紀錄、沒有 import 和沒有回報用量的檔案沒有數值', () => {
  const of = (record) => usageOf({ import: record });
  assert.deepEqual(of(imports.src4notes), { calls: 0, input: 0, output: 0, silent: false, partial: false });
  for (const none of [null, undefined, imports.src5scans]) assert.deepEqual(of(none), { calls: null, input: null, output: null, silent: false, partial: false });
  assert.equal(of({ ...imports.src1guide, finished_at: null }).calls, null, '還沒結束時不是完整的數字');
  assert.deepEqual(of({ finished_at: '2026-01-02T08:00:00Z', model_calls: 2, unreported_calls: 2, input_tokens: 0, output_tokens: 0 }), { calls: 2, input: null, output: null, silent: true, partial: false });
  assert.equal(of(imports.src3round).partial, true);
});

const names = (page) => page.locator('.file-row .row-main b').allInnerTexts();
const cells = async (page, name) => {
  const row = page.locator('.file-row').filter({ hasText: name });
  return Object.fromEntries(await Promise.all(COLUMNS.slice(1).map(async ({ id }) => [id, (await row.locator(`.col-${id}`).innerText()).replace(/\s+/g, ' ')])));
};
const ready = async ({ page, go }) => { await go('sources'); await page.locator('.table').waitFor(); };
const FIRST = ['handover.md', 'control-panel.png', 'repair-log.pdf', 'greenhouse-guide.pdf', 'morning-round.webm', 'evening-round.webm'];

describe('All files 的畫面', { concurrency: 4 }, () => {
  test('直接看到匯入時間、耗時、呼叫與 token；沒有紀錄時不顯示 0，並說明原因', () => scenario({}, async (s) => {
    const { page } = s;
    await ready(s);
    assert.deepEqual(await cells(page, 'greenhouse-guide.pdf').then(({ time, calls, input, output }) => [time, calls, input, output]), ['42.1 s', '5', '4,166', '1,240']);
    assert.match((await cells(page, 'greenhouse-guide.pdf')).imported, /^Jan 2, \d\d:\d\d$/);
    assert.deepEqual(await cells(page, 'handover.md').then(({ time, calls, input }) => [time, calls, input]), ['640 ms Cached', '0', '0']);
    assert.deepEqual(await cells(page, 'repair-log.pdf').then(({ time, calls, input, output }) => [time, calls, input, output]), ['15.2 s', '—', '—', '—']);
    assert.deepEqual(await cells(page, 'evening-round.webm').then(({ imported, time, calls }) => [imported, time, calls]), ['—', '—', '—']);
    assert.equal((await cells(page, 'morning-round.webm')).input, '5,406 Incomplete');
    await page.getByText('means the import did not record them for each file').waitFor();
    // 細節：階段、圖片數與說明。
    const open = (name) => page.getByRole('button', { name: `Import details of ${name}` }).click();
    const details = page.locator('.details-row');
    await open('greenhouse-guide.pdf');
    await details.getByText('4 pictures').waitFor();
    assert.match(await details.innerText(), /Parse\s+1\.2 s\s+Describe\s+39\.8 s\s+Index\s+900 ms/);
    await open('greenhouse-guide.pdf');
    assert.equal(await details.count(), 0);
    for (const [name, note] of [
      ['handover.md', /Cached: 2 results came from an earlier import/], ['repair-log.pdf', /Describe\s+—[\s\S]*were not recorded for each file/],
      ['morning-round.webm', /leave out 1 call that reported no usage/], ['control-panel.png', /1 model call failed/], ['evening-round.webm', /No import details are recorded/],
    ]) {
      await open(name);
      assert.match(await details.innerText(), note);
      assert.deepEqual(await page.evaluate(layoutProblems), [], name);
      await open(name);
    }
  }));

  test('即時篩選、件數、沒有結果的說明與一鍵清除', () => scenario({}, async (s) => {
    const { page } = s;
    await ready(s);
    const amount = page.locator('.files-bar [role=status]');
    const clear = page.getByRole('button', { name: 'Clear', exact: true });
    assert.equal(await amount.innerText(), '6 of 6 files');
    assert.equal(await clear.isDisabled(), true);
    await page.getByRole('searchbox').pressSequentially('ROUND');
    assert.deepEqual(await names(page), ['morning-round.webm', 'evening-round.webm']);
    assert.equal(await amount.innerText(), '2 of 6 files');
    await page.getByLabel('Status', { exact: true }).selectOption('failed');
    assert.deepEqual(await names(page), ['evening-round.webm']);
    await page.getByLabel('File type').selectOption('pdf');
    await page.getByText('No files match').waitFor();
    assert.equal(await amount.innerText(), '0 of 6 files');
    await page.getByRole('button', { name: 'Clear search and filters' }).click();
    assert.equal((await names(page)).length, 6);
    assert.deepEqual([await page.getByRole('searchbox').inputValue(), await page.getByLabel('File type').inputValue(), await page.getByLabel('Status', { exact: true }).inputValue()], ['', '', '']);
    assert.equal(await page.getByRole('searchbox').evaluate((node) => node === document.activeElement), true);
  }));

  test('用鍵盤排序，aria-sort 說明目前的順序，focus 留在標題', () => scenario({}, async (s) => {
    const { page } = s;
    await ready(s);
    const header = page.locator('th.col-time');
    assert.equal(await header.getAttribute('aria-sort'), 'none');
    await header.getByRole('button', { name: 'Total time' }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await header.getAttribute('aria-sort'), 'ascending');
    assert.deepEqual(await names(page), FIRST);
    await page.keyboard.press('Space');
    assert.equal(await header.getAttribute('aria-sort'), 'descending');
    assert.deepEqual(await names(page), ['morning-round.webm', 'greenhouse-guide.pdf', 'repair-log.pdf', 'control-panel.png', 'handover.md', 'evening-round.webm']);
    assert.equal(await header.getByRole('button').evaluate((node) => node === document.activeElement), true);
    assert.equal(await page.locator('th[aria-sort$=ending]').count(), 1);
    // 展開的細節跟著自己的檔案。
    await page.getByRole('button', { name: 'Import details of handover.md' }).press('Enter');
    await header.getByRole('button').click();
    assert.match(await page.locator('.table tbody tr').nth(1).innerText(), /Cached: 2 results/);
  }));

  test('匯入進行中、清單更新與開關面板時，搜尋、排序與展開的細節都保留', () => scenario({}, async (s) => {
    const { page, mock } = s;
    await ready(s);
    await page.getByRole('searchbox').fill('a');
    await page.locator('th.col-calls').getByRole('button').click();
    await page.locator('th.col-calls').getByRole('button').click();
    await page.getByRole('button', { name: 'Import details of control-panel.png' }).click();
    const before = await names(page);
    assert.deepEqual(before, ['greenhouse-guide.pdf', 'control-panel.png', 'handover.md', 'repair-log.pdf']);
    const kept = async (label) => {
      assert.equal(await page.getByRole('searchbox').inputValue(), 'a', label);
      assert.equal(await page.locator('th.col-calls').getAttribute('aria-sort'), 'descending', label);
      assert.equal(await page.locator('.details-row').count(), 1, label);
    };
    await page.locator('.file-row a').filter({ hasText: 'greenhouse-guide.pdf' }).click();
    await page.locator('.panel .units-list').waitFor();
    await kept('面板開啟');
    assert.deepEqual(await names(page), before);
    await page.keyboard.press('Escape');
    await page.locator('.panel.on').waitFor({ state: 'detached' });
    await kept('面板關閉');
    // 從別處開始的匯入：輸入中的文字與 focus 不受影響。
    await page.getByRole('searchbox').press('End');
    mock.control.pauseAfter = 2;
    await post(mock, 'ingest', { path: 'manual' });
    await page.locator('.file-row').filter({ hasText: 'greenhouse-guide.pdf' }).getByText('Processing').waitFor();
    await kept('匯入中');
    mock.resume();
    // 完成後換成新的數字：1 個檔案、4 張圖片加上索引。
    await page.locator('.file-row').filter({ hasText: 'greenhouse-guide.pdf' }).locator('.col-output').getByText('800', { exact: true }).waitFor();
    await kept('匯入後');
    const after = await cells(page, 'greenhouse-guide.pdf');
    assert.deepEqual([after.calls, after.input, after.output], ['5', '4,166', '800']);
    await page.keyboard.type('n');
    assert.equal(await page.getByRole('searchbox').inputValue(), 'an', 'focus 還在搜尋欄');
  }));

  test('舊的服務沒有 import 欄位時顯示「—」，仍可搜尋與排序', () => scenario({ oldService: true }, async (s) => {
    const { page } = s;
    await ready(s);
    const { imported, time, calls, input, output } = await cells(page, 'greenhouse-guide.pdf');
    assert.deepEqual([imported, time, calls, input, output], ['—', '—', '—', '—', '—']);
    await page.locator('th.col-time').getByRole('button').click();
    assert.equal((await names(page))[0], 'greenhouse-guide.pdf', '沒有數值時維持原本的順序');
    await page.getByRole('button', { name: 'Import details of greenhouse-guide.pdf' }).click();
    await page.getByText('No import details are recorded for this file.').waitFor();
  }));

  test('變窄時改用選單排序，重要的數字仍直接看得到', async () => {
    const readable = async (page) => {
      const row = page.locator('.file-row').first();
      for (const id of ['imported', 'time', 'calls', 'input', 'output']) assert.equal(await row.locator(`.col-${id}`).isVisible(), true, id);
      await page.getByLabel('Sort by').selectOption('time');
      assert.deepEqual(await names(page), FIRST);
      await page.getByRole('button', { name: 'Ascending' }).click();
      assert.equal((await names(page))[0], 'morning-round.webm');
      await page.getByRole('button', { name: 'Import details of morning-round.webm' }).click();
      await page.locator('.details-row').getByText('4 pictures').waitFor();
      assert.deepEqual(await page.evaluate(layoutProblems), []);
    };
    const reducedMotion = 'reduce';
    await Promise.all([
      ...[[1024, 844], [390, 844]].map(([width, height]) => scenario({}, async (s) => { await ready(s); await readable(s.page); }, { context: { viewport: { width, height }, reducedMotion } })),
      ...[[1440, 900], [1920, 1080]].map(([width, height]) => scenario({}, async ({ page, go }) => {
        await preferNarrow(page);
        await go('sources/src1guide');
        await page.locator('.panel .units-list').waitFor();
        await readable(page);
      }, { context: { viewport: { width, height }, reducedMotion } })),
    ]);
  });
});
