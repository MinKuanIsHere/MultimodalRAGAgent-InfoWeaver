// 檔案之間的 link：排列、Links 分頁、整個檔案庫的關聯圖、回答步驟，以及匯入後的狀態。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { libraryLayout } from '../../infoweaver/web/js/graph-layout.js';
import { createLinks, relatedLabel, seenFrom, sourceHash } from '../../infoweaver/web/js/links.js';
import { shortName } from '../../infoweaver/web/js/link-graph.js';
import { runModel } from '../../infoweaver/web/js/timeline.js';
import { layoutProblems } from './browser.mjs';
import { answeredScript, links } from './fixtures/content.mjs';
import { post } from './mock-server.mjs';
import { ask, isFocused, preferNarrow, scenario } from './scenario.mjs';

const withSeq = (script) => script.map((e, i) => ({ ...e, seq: i + 1, ts: new Date(1e12 + i * 1000).toISOString() }));
const phone = { context: { viewport: { width: 390, height: 844 } } };
const tab = (page, name) => page.locator('.evidence-pane .segmented').getByRole('button', { name });
const title = (page) => page.locator('.panel h2').textContent();
const selectedUnit = (page) => page.locator('.units-list > .sel').first().getAttribute('data-unit');

test('114 個檔案的排列每次相同，不受順序影響，而且互不重疊', () => {
  const pair = (a, b) => ({ id: `l${a}-${b}`, ends: [{ source_id: `f${a}` }, { source_id: `f${b}` }] });
  // 大小不同的群組，每個檔案最多 8 個 link，也有彼此全部相連的檔案。
  const made = Array.from({ length: 114 }, (_, i) => i).flatMap((i) => [i % 19 && pair(i, i - 1), i % 19 > 3 && pair(i, i - 4), i % 19 > 7 && pair(i, i - 7)].filter(Boolean));
  const layout = libraryLayout(made);
  assert.equal(layout.nodes.length, 114);
  assert.deepEqual(libraryLayout(made), layout);
  assert.deepEqual(new Map(libraryLayout([...made].reverse()).nodes.map((n) => [n.id, n])), new Map(layout.nodes.map((n) => [n.id, n])));
  for (const [i, a] of layout.nodes.entries()) {
    assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= layout.width && a.y + a.height <= layout.height, a.id);
    for (const b of layout.nodes.slice(i + 1)) assert.ok(Math.abs(a.x - b.x) >= a.width || Math.abs(a.y - b.y) >= a.height, `${a.id} 與 ${b.id} 重疊`);
  }
  assert.deepEqual(libraryLayout([]), { nodes: [], width: 1080, height: 0 });
});

test('太長的檔名省略中間，結尾仍可辨認；網址只帶有值的部分', () => {
  assert.equal(shortName('short.pdf', 20), 'short.pdf');
  const [first, second] = ['annual-report-of-the-greenhouse-2023.pdf', 'annual-report-of-the-greenhouse-2024.pdf'].map((name) => shortName(name, 24));
  assert.match(first, /^annual-report\S*…\S*2023\.pdf$/);
  assert.notEqual(first, second);
  assert.ok([...shortName('中文檔名'.repeat(10), 20)].length <= 11);
  assert.equal(sourceHash(null), '#/sources');
  assert.equal(sourceHash('a', { tab: 'links', unit: undefined }), '#/sources/a?tab=links');
});

test('有方向的 link 從兩邊看的文字不同', () => {
  assert.equal(seenFrom(links[0], 'src4notes').label, 'Mentions');
  const { own, other, label } = seenFrom(links[0], 'src1guide');
  assert.deepEqual([own.unit_id, other.unit_id, label], ['src1guide-1', 'src4notes-1', 'Mentioned by']);
  assert.equal(seenFrom(links[1], 'src3round').label, 'Same view');
  assert.deepEqual([relatedLabel({ type: 'mentions', direction: 'from_related' }), relatedLabel({ type: 'mentions', direction: 'to_related' }), relatedLabel({ type: 'new_type' })], ['Mentioned by', 'Mentions', 'new_type']);
});

test('之後開啟列出過的檔案才標示；列出以前就開過的不標示；舊紀錄不受影響', () => {
  const marks = (events) => runModel(withSeq(events)).steps.filter((s) => s.kind === 'tool').map((s) => s.listed ?? null);
  const run = { id: 'r', question: 'q', agent: 'builtin' };
  // 第 2 步讀 src1guide，列出 src4notes 與 src2panel；第 3 步看 src2panel。
  assert.deepEqual(marks(answeredScript(run)), [null, null, { step: 2, source: 'src1guide' }, null, null, null, null]);
  const read = (id, unit, related) => [
    { type: 'tool.called', payload: { call_id: id, tool: 'read', args: { unit_id: unit } } },
    { type: 'tool.returned', payload: { call_id: id, tool: 'read', ms: 1, unit_ids: [unit], ...(related && { related: related.map((u) => ({ unit_id: u })) }) } },
  ];
  assert.deepEqual(marks([...read('1', 'b-1'), ...read('2', 'a-1', ['b-1', 'c-9']), ...read('3', 'b-2'), ...read('4', 'c-1'), ...read('5', 'c-2')]),
    [null, null, null, { step: 2, source: 'a' }, { step: 2, source: 'a' }]);
  assert.deepEqual(marks([...read('1', 'a-1'), ...read('2', 'b-1')]), [null, null]);
});

test('狀態：等匯入全部結束；失敗時保留上一次的 link；沒有這個功能的服務不讀取', async () => {
  const jobs = [{ id: 'j1', status: 'finished' }];
  let listener;
  let listed = 0;
  let features = { links: true, offline: true };
  const data = {
    mode: 'live', getFeatures: async () => features, listLinks: async () => { listed += 1; return links; }, listSourceLinks: async () => links,
    subscribe: (stream, options) => { listener = { stream, ...options }; return () => { listener = null; }; },
  };
  let change;
  const updates = { load: async () => ({ jobs }), watch: ({ onChange }) => { change = onChange; return () => {}; } };
  const store = createLinks(data, updates);
  const seen = [];
  store.watch(({ status }) => { if (seen.at(-1) !== status) seen.push(status); });
  const stop = store.follow();
  await sleep(20);
  assert.deepEqual([listener.stream, listener.keep, store.state.status], ['job:j1', true, 'ready']);
  listener.onEvent({ seq: 1, type: 'job.finished', payload: {} });
  await sleep(300);
  assert.equal(store.state.status, 'building');
  listener.onEvent({ seq: 2, type: 'links.finished', payload: { files: 0, links: 0, ms: 5, error: 'The disk is full.' } });
  await sleep(300);
  assert.deepEqual([store.state.status, store.state.error, store.state.links.length], ['failed', 'The disk is full.', links.length]);
  const before = listed;
  listener.onEvent({ seq: 3, type: 'links.finished', payload: { files: 6, links: 4, ms: 5, error: null } });
  await sleep(300);
  assert.deepEqual([store.state.status, store.state.result.links, listed > before], ['ready', 4, true]);
  assert.equal(listener, null, '完成後不保持連線');
  change({ jobs: [{ id: 'j2', status: 'running' }, ...jobs] }); // 還有匯入時不跟隨任何一個
  await sleep(20);
  assert.equal(listener, null);
  stop();
  assert.deepEqual(seen, ['ready', 'building', 'failed', 'ready']);

  features = { offline: true };
  const old = createLinks({ ...data, listLinks: () => assert.fail('不應該讀取'), listSourceLinks: () => assert.fail('不應該讀取') }, updates);
  await old.load();
  assert.equal(old.state.status, 'off');
  assert.deepEqual(await old.of('a'), { links: [], off: true, note: null });
});

describe('Links 分頁', { concurrency: 4 }, () => {
  test('圖與清單內容相同；開啟相關檔案與依據，再回到原本的檔案', () => scenario({}, async ({ page, go }) => {
    await go('sources/src4notes?tab=links');
    await tab(page, 'Links 2').waitFor();
    assert.deepEqual(await page.locator('.star .graph-file').evaluateAll((nodes) => nodes.map((n) => n.textContent)), ['handover.md', 'greenhouse-guide.pdf', 'repair-log.pdf']);
    assert.deepEqual(await page.locator('.star .graph-type').allTextContents(), ['Mentions', 'Same day']);
    // 單一檔案的圖不隱藏 same_day，但樣式較弱。
    assert.deepEqual(await page.locator('.star .graph-line').evaluateAll((nodes) => nodes.map((n) => n.classList.contains('weak'))), [false, true]);
    const rows = page.locator('.link-list > li');
    assert.match(await rows.first().innerText(), /greenhouse-guide\.pdf\s+Mentions\s*handover\.md contains the title of greenhouse-guide\.pdf[\s\S]*In this file\s+已依手冊處理\s+In that file\s+這份手冊/);
    assert.match(await rows.nth(1).innerText(), /repair-log\.pdf\s+Same day/);

    await page.locator('.star .graph-file').nth(1).click();
    await page.getByRole('button', { name: 'Back to handover.md' }).waitFor();
    assert.equal(await title(page), 'greenhouse-guide.pdf');
    assert.equal(await selectedUnit(page), 'src1guide-1');
    assert.equal(new URL(page.url()).hash, '#/sources/src1guide?unit=src1guide-1');
    assert.ok(await isFocused(page.locator('.back')));

    await page.keyboard.press('Enter');
    await tab(page, 'Links 2').waitFor();
    assert.equal(await title(page), 'handover.md');
    assert.ok(await isFocused(tab(page, 'Links 2')));
    assert.equal(await page.locator('.back').isHidden(), true);

    // 清單以鍵盤操作；瀏覽器的上一頁也回到原本的檔案。
    await rows.nth(1).getByRole('button', { name: /^repair-log\.pdf/ }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Back to handover.md' }).waitFor();
    assert.equal(await selectedUnit(page), 'src5scans-1');
    await page.goBack();
    await page.locator('.panel h2').getByText('handover.md').waitFor();
    assert.equal(await tab(page, 'Links 2').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.back').isHidden(), true);
  }));

  test('切換分頁後保留選取的單元與捲動位置；開啟這個檔案的依據時選取該單元', () => scenario({ long: true }, async ({ page, go }) => {
    await go('sources/src7long?unit=src7long-500');
    const list = page.locator('.evidence-pane > .units');
    await page.locator('.units-list > .sel').waitFor();
    await list.evaluate((node) => { node.scrollTop += 137; });
    const top = await list.evaluate((node) => node.scrollTop);
    await tab(page, 'Links').click();
    await page.getByText('No links to other files').waitFor(); // 沒有 link 時仍可點開
    assert.equal(await tab(page, 'Links').textContent(), 'Links 0');
    await tab(page, 'Evidence').click();
    assert.equal(await selectedUnit(page), 'src7long-500');
    assert.ok(Math.abs(await list.evaluate((node) => node.scrollTop) - top) < 2, '捲動位置改變');

    await go('sources/src1guide?unit=src1guide-4');
    await tab(page, 'Links 2').click();
    await page.locator('.link-list').getByRole('button', { name: /^Open the evidence in this file: 查看控制面板/ }).click();
    assert.equal(await tab(page, 'Evidence').getAttribute('aria-pressed'), 'true');
    assert.equal(await selectedUnit(page), 'src1guide-2');
  }));

  test('從回答的引用開啟後切到 Links，開啟相關檔案再回來；關閉後 focus 回到引用', () => scenario({}, async ({ page, go }) => {
    await preferNarrow(page);
    await go('ask/runcodex1');
    const cite = page.locator('.answer .cite').first();
    await cite.click();
    await page.locator('.units-list > .sel').waitFor();
    assert.equal(await selectedUnit(page), 'src1guide-3');
    await tab(page, 'Links 2').click();
    await page.locator('.star .graph-file').nth(1).click();
    await page.getByRole('button', { name: 'Back to greenhouse-guide.pdf' }).click();
    await page.locator('.star').waitFor();
    assert.equal(new URL(page.url()).hash, '#/ask/runcodex1');
    await tab(page, 'Evidence').click();
    assert.equal(await selectedUnit(page), 'src1guide-3');
    // Links 開啟時再點另一個引用，要看到該單元。
    await tab(page, 'Links 2').click();
    await page.locator('.answer .cite').nth(1).click();
    await page.locator('.panel h2').getByText('control-panel.png').waitFor();
    assert.equal(await selectedUnit(page), 'src2panel-2');
    await page.keyboard.press('Escape');
    assert.ok(await isFocused(page.locator('.answer .cite').nth(1)));
  }));

  test('關閉、舊服務、讀取失敗都有說明，失敗可以重試', async () => {
    for (const options of [{ features: { links: false } }, { oldService: true }]) {
      await scenario(options, async ({ page, go }) => {
        await go('sources/src1guide?tab=links');
        await page.locator('.links-pane').getByText('Links are not available').waitFor();
        assert.equal(await tab(page, 'Links').textContent(), 'Links');
        await go('sources?view=links');
        await page.locator('.library-links').getByText('Links are not available').waitFor();
      });
    }
    await scenario({}, async ({ page, mock, go }) => {
      await preferNarrow(page);
      mock.control.failLinks = true;
      await go('sources/src1guide?tab=links&view=links');
      await page.locator('.links-pane').getByText('The links cannot be read.').waitFor();
      await page.locator('.library-links').getByText('The links cannot be read.').waitFor();
      mock.control.failLinks = false;
      await page.locator('.links-pane').getByRole('button', { name: 'Try again' }).click();
      await tab(page, 'Links 2').waitFor();
      await page.locator('.library-links').getByRole('button', { name: 'Try again' }).click();
      await page.locator('.graph:not(.star)').waitFor();
    }, { allowErrors: true });
  });

  test('390px：圖與清單沒有超出或重疊，文字沒有蓋住檔案', () => scenario({}, async ({ page, go }) => {
    await go('sources/src1guide?tab=links');
    await page.locator('.star').waitFor();
    assert.deepEqual(await page.evaluate(layoutProblems), []);
    const covered = await page.evaluate(() => {
      const box = (node) => node.getBoundingClientRect();
      const files = [...document.querySelectorAll('.star .graph-file')].map(box);
      return [...document.querySelectorAll('.star .graph-type')].map(box).filter((a) => files.some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)).length;
    });
    assert.equal(covered, 0);
    await page.locator('.link-list .link-file').first().click();
    await page.getByRole('button', { name: 'Back to greenhouse-guide.pdf' }).waitFor();
    assert.deepEqual(await page.evaluate(layoutProblems), []);
  }, phone));
});

describe('Sources › Links', { concurrency: 4 }, () => {
  test('same_day 預設隱藏並說明數量；點選檔案只突出它的 link，並開啟它的 Links 分頁', () => scenario({}, async ({ page, go }) => {
    await go('sources');
    await page.getByRole('group', { name: 'View of all files' }).getByRole('button', { name: 'Links' }).click();
    const graph = page.locator('.graph:not(.star)');
    await graph.waitFor();
    assert.equal(await page.locator('.files-list').isVisible(), false);
    assert.equal(await page.locator('.hidden-links').textContent(), '1 link hidden: 1 same day.');
    assert.match(await page.locator('.library-links').innerText(), /3 links between 4 files\. 2 other files have no link of the types shown/);
    const day = page.locator('.type-filter[data-type="same_day"]');
    assert.equal(await day.getAttribute('aria-pressed'), 'false');
    await day.click();
    assert.equal(await page.locator('.hidden-links').textContent(), 'No links are hidden.');
    assert.equal(await graph.locator('.graph-file').count(), 5);
    await day.click();

    await graph.locator('.graph-file[data-source="src1guide"]').click();
    await tab(page, 'Links 2').waitFor();
    assert.equal(new URL(page.url()).hash, '#/sources/src1guide?view=links&tab=links');
    assert.equal(await graph.locator('.graph-line.on').count(), 2);
    assert.deepEqual((await graph.locator('.graph-type').allTextContents()).sort(), ['Mentioned by', 'Same name']);
    assert.deepEqual((await graph.locator('.graph-file.on').evaluateAll((nodes) => nodes.map((n) => n.dataset.source))).sort(), ['src1guide', 'src2panel', 'src4notes']);
    assert.ok(await graph.isVisible());
    // 從面板換到另一個檔案，圖也跟著突出；關閉後留在關聯圖。
    await page.locator('.link-list .link-file').first().click();
    await graph.locator('.graph-file.sel[data-source="src4notes"]').waitFor();
    await page.keyboard.press('Escape');
    await graph.locator('.graph-line.on, .graph-type').first().waitFor({ state: 'detached' });
    assert.equal(new URL(page.url()).hash, '#/sources?view=links');
    assert.equal(await graph.locator('.graph-line.on, .graph-type').count(), 0);
    await page.getByRole('group', { name: 'View of all files' }).getByRole('button', { name: 'Files' }).click();
    await page.locator('.files-list').waitFor();
  }));

  test('清單和圖的內容相同，只用鍵盤就能開啟檔案與兩端的依據', () => scenario({}, async ({ page, go }) => {
    await go('sources?view=links');
    await page.getByRole('group', { name: 'Show links as' }).getByRole('button', { name: 'List' }).focus();
    await page.keyboard.press('Enter');
    const rows = page.locator('.link-list.library > li');
    assert.equal(await rows.count(), 3);
    assert.match(await rows.first().innerText(), /Mentions[\s\S]*contains the title[\s\S]*handover\.md[\s\S]*points to[\s\S]*greenhouse-guide\.pdf/);
    for (const unit of ['src4notes-1', 'src1guide-1']) {
      await rows.first().locator(`.quote[data-unit="${unit}"]`).focus();
      await page.keyboard.press('Enter');
      await page.locator(`.units-list > .sel[data-unit="${unit}"]`).waitFor();
    }
    assert.equal(await page.locator('.link-list.library > li.sel').count(), 2);
    await rows.first().getByRole('link', { name: 'handover.md', exact: true }).focus();
    await page.keyboard.press('Enter');
    await tab(page, 'Links 2').waitFor();
    assert.deepEqual(await page.evaluate(layoutProblems), []);
  }));

  test('390px 先顯示清單，也能改看圖；圖在自己的範圍內捲動', () => scenario({}, async ({ page, go }) => {
    await go('sources?view=links');
    await page.locator('.link-list.library').waitFor();
    assert.deepEqual(await page.evaluate(layoutProblems), []);
    await page.getByRole('group', { name: 'Show links as' }).getByRole('button', { name: 'Graph' }).click();
    const area = page.locator('.graph-scroll');
    assert.ok(await area.evaluate((node) => node.scrollWidth > node.clientWidth));
    assert.deepEqual(await page.evaluate(layoutProblems), []);
  }, phone));

  test('沒有 link、所有類型都關閉時有說明', async () => {
    await scenario({ empty: true }, async ({ page, go }) => {
      await go('sources?view=links');
      await page.getByText('No links yet').waitFor();
    });
    await scenario({}, async ({ page, go }) => {
      await go('sources?view=links');
      for (const type of ['mentions', 'same_view', 'same_name']) await page.locator(`.type-filter[data-type="${type}"]`).click();
      await page.getByText('No links of the selected types').waitFor();
      assert.equal(await page.locator('.hidden-links').textContent(), '4 links hidden: 1 mentions, 1 same view, 1 same name, 1 same day.');
    });
  });
});

describe('回答步驟與匯入狀態', { concurrency: 4 }, () => {
  test('read 列出相關檔案，可以展開並開啟；之後開啟的步驟標示先後，不說是原因', () => scenario({}, async ({ page, go }) => {
    await go('ask');
    await ask(page);
    await page.locator('.answer .citations').waitFor();
    const related = page.locator('.step .related');
    assert.equal(await related.count(), 1);
    assert.equal(await related.locator('summary').textContent(), '2 related files listed');
    await related.locator('summary').click();
    assert.match(await related.innerText(), /handover\.md\s+Mentioned by\s+handover\.md contains the title[\s\S]*control-panel\.png\s+Same name/);
    const listed = page.locator('.step-listed');
    assert.equal(await listed.count(), 1);
    assert.match(await listed.innerText(), /^Listed as related\s*Step 2 listed this file when it read greenhouse-guide\.pdf\. This shows the order only, not why the agent opened it\.$/);
    assert.match(await page.locator('.step', { has: listed }).innerText(), /^3\. Look at picture/);
    await related.locator('.related-file').nth(1).click();
    await page.locator('.units-list > .sel[data-unit="src2panel-1"]').waitFor();
  }));

  test('沒有 related 的舊紀錄照常顯示', () => scenario({}, async ({ page, go }) => {
    await go('ask/runcodex1');
    await page.locator('.answer .citations').waitFor();
    assert.equal(await page.locator('.step .related, .step-listed').count(), 0);
  }));

  test('匯入顯示完成之後建立 link：進行中、完成數量，以及失敗的原因', () => scenario({ speed: 30 }, async ({ page, mock, go }) => {
    mock.control.holdLinks = true;
    await go('sources');
    await page.locator('.files-list').waitFor();
    const { id } = await post(mock, 'ingest', { path: 'notes' });
    const state = page.locator('.link-slot');
    await state.getByText('Building links between files').waitFor();
    assert.match(await page.locator('.job').innerText(), /Last import[\s\S]*Finished/);
    mock.control.linksError = 'The disk is full.';
    mock.finishLinks(id);
    await state.getByText('The import is complete, but the links between files could not be built. The disk is full.').waitFor();
    assert.match(await state.innerText(), /The 4 links from before are still shown/);
    assert.match(await page.locator('.job').innerText(), /Finished/);
    assert.doesNotMatch(await page.locator('.job').innerText(), /failed|Stopped/i);
    // 檔案的分頁同樣說明，並保留之前的 link。
    await go('sources/src4notes?tab=links');
    await page.locator('.links-pane').getByText('These are the links from before.').waitFor();
    assert.equal(await page.locator('.links-pane .link-list > li').count(), 2);
    // 服務重新啟動後再建立一次，這次完成。
    mock.control.linksError = null;
    mock.finishLinks(id);
    await state.getByText('4 links found among 5 files after the last import.').waitFor();
    await page.locator('.links-pane').getByText('These are the links from before.').waitFor({ state: 'detached' });
  }));

  test('HTML 只顯示成文字', () => scenario({ hostile: true }, async ({ page, go }) => {
    await preferNarrow(page);
    await go('sources/src1guide?view=links&tab=links');
    await page.locator('.star').waitFor();
    await page.getByRole('group', { name: 'Show links as' }).getByRole('button', { name: 'List' }).click();
    await page.locator('.link-list.library').waitFor();
    await go('ask');
    await ask(page);
    await page.locator('.step .related summary').click();
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
    assert.equal(await page.locator('.related img, .links-pane img, .library-links img').count(), 0);
  }, { allowErrors: true }));

  test('內嵌資料的頁面也有圖、清單與依據', () => scenario({}, async ({ page, mock }) => {
    await page.goto(`${mock.url}/demo#/sources/src1guide?tab=links`);
    await tab(page, 'Links 2').waitFor();
    await page.locator('.link-list .link-file').first().click();
    await page.locator('.units-list > .sel[data-unit="src4notes-1"]').waitFor();
  }));
});
