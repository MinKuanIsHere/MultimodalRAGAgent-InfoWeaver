// 以真實瀏覽器操作 mock server：外框、Overview、Sources 與右側面板。問答在 conversation.test.mjs。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MODELS, OVERVIEW, TOOLS } from '../../infoweaver/web/js/methods-data.js';
import { howItWorks, layoutProblems, withoutNames } from './browser.mjs';
import { post } from './mock-server.mjs';
import { ask, isFocused, scenario, videoAt } from './scenario.mjs';

describe('外框、Overview 與 Sources', { concurrency: 4 }, () => {
  test('How it works：步驟的順序、共用的模型名稱與兩段共用的資料庫，沒有現況統計', () => scenario({}, async ({ page, go }) => {
    await go('overview');
    await page.locator('.files-card').waitFor(); // 統計已經載入，也不能出現在流程圖
    const { how, text, note } = await howItWorks(page);
    const name = (setting) => MODELS.find((m) => m.setting === setting).name;
    // agent 只有一個方塊，裡面的選項擇一。
    const wanted = {
      offline: [['Upload files', 'FastAPI'], ['Parse', 'pypdfium2, python-docx, ffmpeg'], ['Describe images', 'VLM', name('vision_model'), 'VISION_MODEL'], ['Transcribe speech', 'ASR', name('asr_model'), 'ASR_MODEL'],
        ['Build the index', 'Embedding', name('embed_model'), 'EMBED_MODEL', 'SQLite FTS5'], ['Link files', 'Fixed rules, no model']],
      store: ['Evidence database', 'SQLite', 'Evidence units', 'Keyword index (FTS5)', 'Vectors', 'Links', 'Pictures and original files stay in folders'],
      online: [['Your question'],
        ['Agent', 'One of these for each question', 'Built-in agent', 'Calls the tools directly', 'LLM', name('agent_model'), 'AGENT_MODEL', 'or', 'Codex / Claude Code', 'Uses the skill, over MCP', 'Model set in that agent'],
        ['Search', 'Embedding', name('embed_model'), 'EMBED_MODEL', 'SQLite FTS5, NumPy'], ['Read', 'Also lists linked files'], ['View images', 'Pillow'], ['Submit an answer with citations', 'Checks every citation']],
    };
    assert.deepEqual(how, wanted);
    assert.equal(OVERVIEW.online.again, 'Search again if the evidence is not enough');
    assert.equal(await page.locator('.how-again').innerText(), OVERVIEW.online.again);
    assert.equal(await page.locator('.how-tools code').first().innerText(), TOOLS.map(([tool]) => tool).join(' · '));
    // 螢幕閱讀器讀到的文字有相同的順序；圖本身隱藏，不會讀兩次。
    assert.equal(await page.locator('.how').getAttribute('aria-hidden'), 'true');
    const order = ['Offline, by the platform', 'Upload files', 'Parse', 'Describe images', name('vision_model'), 'Transcribe speech', name('asr_model'), 'Build the index', name('embed_model'), 'Link files (fixed rules, no model)', 'evidence database',
      'Online, for every question', 'Your question', 'same evidence database', 'Built-in agent', name('agent_model'), 'Codex, Claude Code: Uses the skill, over MCP', 'Search', 'Read (also lists linked files)', 'View images', 'Search again', 'Submit an answer'];
    let from = 0;
    for (const part of order) {
      const found = text.indexOf(part, from);
      assert.ok(found >= 0, `文字替代內容缺少或順序不對：${part}`);
      from = found + part.length;
    }
    // 除了模型與工具的名稱，這個區塊沒有任何數字。
    assert.doesNotMatch(withoutNames([how, text, note]), /\d/);
    await page.locator('.how-note').getByRole('link', { name: 'Methods' }).click();
    await page.locator('.methods').waitFor();
  }));

  test('Overview 的檔案數字來自服務', () => scenario({}, async ({ page, go }) => {
    await go('');
    await page.locator('.totals .num').nth(1).getByText('14', { exact: true }).waitFor();
    assert.equal(await page.locator('.totals .num').first().textContent(), '6');
    assert.match(await page.locator('.files-card').innerText(), /Ready 4[\s\S]*Partial 1[\s\S]*Failed 1/);
    const repo = page.locator('.repo');
    assert.match(await repo.innerText(), /Source code[\s\S]*Public/);
    assert.match(await repo.locator('a').getAttribute('href'), /^https:\/\/github\.com\//);
    await page.getByRole('link', { name: 'Open Sources' }).click();
    await page.locator('.table').waitFor();
  }));

  test('側欄可以收折、記住狀態，收折後以提示顯示名稱', () => scenario({}, async ({ page, go }) => {
    await go('overview');
    const width = () => page.locator('.side').evaluate((node) => Math.round(node.getBoundingClientRect().width));
    const settled = (wanted) => page.waitForFunction((w) => Math.round(document.querySelector('.side').getBoundingClientRect().width) === w, wanted);
    assert.equal(await width(), 236);
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await settled(57);
    await page.reload();
    await page.locator('.history .item').first().waitFor();
    assert.equal(await width(), 57, '重新載入後維持收折');
    await page.locator('.history .item').first().hover();
    assert.match(await page.locator('.tip').innerText(), /溫室溫度有沒有超過/);
    // 收折時名稱仍提供給螢幕報讀軟體。
    await page.getByRole('link', { name: 'Sources 6' }).click();
    await page.locator('.table').waitFor();
    assert.equal(await page.locator('.side [aria-current="page"]').getAttribute('data-page'), 'sources');
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await settled(236);
    await page.reload();
    await page.locator('.table').waitFor();
    assert.equal(await width(), 236);
  }));

  test('手機的側欄蓋在內容上，選擇後或按 Esc 會收起', () => scenario({}, async ({ page, go }) => {
    await go('overview');
    const open = page.locator('.side:not(.closed)');
    assert.equal(await open.count(), 0);
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    assert.equal(await open.count(), 1);
    await page.keyboard.press('Escape');
    assert.equal(await open.count(), 0);
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await page.locator('.history .item').nth(1).click();
    await page.locator('.answer').waitFor();
    assert.equal(await open.count(), 0);
  }, { context: { viewport: { width: 390, height: 844 } } }));

  test('舊的網址仍可開啟：ask、runs 與檔案', () => scenario({}, async ({ page, go }) => {
    for (const hash of ['runs/runcodex1', 'ask/runcodex1']) {
      await go(hash);
      await page.locator('.citation').nth(2).waitFor();
      assert.equal(await page.locator('.side [aria-current="page"]').getAttribute('data-run'), 'runcodex1', hash);
    }
    for (const hash of ['runs', 'ask']) {
      await go(hash);
      await page.getByRole('heading', { name: 'Ask about your files' }).waitFor();
      assert.equal(await page.locator('.history .item').count(), 3);
    }
    await go('sources/src1guide?unit=src1guide-3');
    await page.locator('.panel').getByText('Page 3 / 4').waitFor();
    await go('unknown');
    await page.locator('.how').waitFor();
  }));

  test('路徑匯入：依序顯示階段、結果與失敗原因', () => scenario({}, async ({ page, go, mock }) => {
    await go('sources');
    mock.control.pauseAfter = 3;
    await page.getByText('Import from the data folder on the server').click();
    await page.getByRole('button', { name: 'Start import' }).click();
    await page.locator('.stages .active').first().waitFor();
    await page.getByText('Importing', { exact: true }).waitFor();
    mock.resume();
    await page.locator('.job').getByText('Last import').waitFor();
    assert.equal(await page.locator('.job-files > li').count(), 6);
    assert.match(await page.locator('.job').innerText(), /6 of 6 files, 1 failed/);
    assert.match(await page.locator('.job-files > li').first().innerText(), /Not finished[\s\S]*無法讀取影片長度/);
    assert.deepEqual(await page.evaluate(layoutProblems), []);
    assert.match(await page.locator('.table').innerText(), /Partial[\s\S]*Failed/);
    await page.reload();
    await page.locator('.job.past summary').getByText('6 of 6 files, 1 failed').click();
    await page.locator('.job-files > li').first().waitFor();
  }));

  test('重新載入後會顯示排隊中的匯入，並接續下一個', () => scenario({ speed: 2 }, async ({ page, go, mock }) => {
    await go('sources');
    await page.locator('.table').waitFor();
    assert.equal(await page.locator('.job').count(), 0);
    mock.control.holdJobs = true;
    await post(mock, 'ingest', { path: 'notes' });
    await post(mock, 'ingest', { path: 'videos' });
    await page.reload();
    await page.getByText('Waiting to import').waitFor();
    await page.locator('.job').getByText('0 of 1 file').waitFor(); // 先排入的先顯示
    mock.releaseJobs();
    await page.locator('.job').getByText('of 2 files').waitFor();
    await page.locator('.job').getByText('Last import').waitFor();
    await go('overview');
    await page.getByText(/2 files, 1 failed/).waitFor();
  }));

  test('Overview 每種清單只讀取一次，不逐一讀取 units', () => scenario({}, async ({ page, go }) => {
    const paths = [];
    page.on('request', (request) => { if (request.url().includes('/api/')) paths.push(new URL(request.url()).pathname); });
    // 時間由測試控制，電腦較慢時才不會多出一次輪詢。
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 1000);
    await go('overview');
    await page.locator('.totals .num').nth(1).getByText('14', { exact: true }).waitFor();
    await page.waitForLoadState('networkidle');
    // 頁面內容和側欄共用同一份狀態；health 決定輸入框能不能使用。
    assert.deepEqual(paths.sort(), ['/api/health', '/api/jobs', '/api/runs', '/api/sources']);
    paths.length = 0;
    const polled = page.waitForResponse((response) => response.url().endsWith('/api/runs'));
    await page.clock.runFor(3500);
    await polled;
    await page.waitForLoadState('networkidle');
    assert.deepEqual([...new Set(paths)].sort(), ['/api/jobs', '/api/runs'], '沒有新的匯入時，不重新讀取檔案');
  }));

  test('從 Sources 開啟面板：網址、單元、Esc、focus 與上一頁', () => scenario({}, async ({ page, go }) => {
    const closed = () => page.locator('.panel:not(.on)').waitFor({ state: 'attached' });
    await go('sources');
    await page.getByRole('link', { name: 'greenhouse-guide.pdf' }).click();
    await page.locator('.panel.on').getByText('4 evidence units').waitFor();
    assert.equal(new URL(page.url()).hash, '#/sources/src1guide');
    assert.equal(await page.locator('.table').isVisible(), true, '後面的清單仍看得到');
    assert.equal(await page.locator('.unit-id').count(), 4);
    await page.locator('.units-list > li').nth(2).locator('.unit-head').click();
    await page.getByText('Page 3 / 4').waitFor();
    await page.locator('.stage .region').waitFor();
    await page.getByRole('button', { name: 'Next page' }).click();
    await page.getByText('Page 4 / 4').waitFor();
    // 換成另一個檔案時，面板直接更換內容。
    const video = page.getByRole('link', { name: 'morning-round.webm' });
    await video.click();
    await page.locator('.panel').getByText('morning-round.webm').waitFor();
    await page.locator('.units-list > li').nth(2).locator('.unit-head').click();
    assert.equal(await videoAt(page), 12);
    await page.keyboard.press('Escape');
    await closed();
    assert.equal(new URL(page.url()).hash, '#/sources');
    assert.equal(await isFocused(video), true);
    await page.goBack();
    await page.locator('.panel.on').waitFor();
    await page.goForward();
    await closed();
    await go('sources/src4notes?unit=src4notes-2');
    assert.match(await page.locator('.stage mark').innerText(), /二號走道/);
  }));

  test('上千個單元的檔案只畫出附近的部分，捲動時再增加', () => scenario({ long: true }, async ({ page, go }) => {
    const drawn = () => page.locator('.units-list > li').count();
    await go('sources/src7long');
    await page.getByText('1,200 evidence units').waitFor();
    const first = await drawn();
    assert.ok(first <= 60, `${first}`);
    await page.locator('.units').evaluate((node) => { node.scrollTop = node.scrollHeight; });
    await page.waitForFunction((n) => document.querySelectorAll('.units-list > li').length > n, first);
    await go('sources/src7long?unit=src7long-900');
    const card = page.locator('.units-list > li.sel');
    await card.getByText('src7long-900', { exact: true }).waitFor();
    assert.equal(await card.evaluate((node) => {
      const [a, b] = [node, node.closest('.units')].map((n) => n.getBoundingClientRect());
      return a.top >= b.top && a.top < b.bottom;
    }), true, '選取的單元在畫面內');
    // 往上捲 200 px 時會在上方增加一批，正在看的單元只移動 200 px。
    await page.locator('.units').evaluate((node) => { node.scrollTop -= 200; });
    await page.locator('.units-list').getByText('src7long-880', { exact: true }).waitFor({ state: 'attached' });
    assert.equal(await card.evaluate((node) => Math.round(node.getBoundingClientRect().top - node.closest('.units').getBoundingClientRect().top)), 208);
    assert.ok(await drawn() <= 120);
  }));

  test('惡意文字在所有頁面都只顯示成文字', () => scenario({ hostile: true }, async ({ page, go }) => {
    const check = async (label) => {
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(300); // 面板滑動結束後再檢查版面
      const found = await page.evaluate(() => ({
        pwned: window.__pwned,
        scripts: document.querySelectorAll('body script').length,
        injected: document.querySelectorAll('[onerror], img[src="x"]').length,
        shown: document.body.innerText.includes('<script>window.__pwned=1</script>'),
      }));
      assert.deepEqual(found, { pwned: undefined, scripts: 0, injected: 0, shown: true }, label);
      assert.deepEqual(await page.evaluate(layoutProblems), [], label);
    };
    for (const [hash, ready] of [
      ['overview', '.history .item'], ['sources', '.table'], ['sources/src1guide', '.units .md'], ['sources/src5scans', '.panel .notice'],
      ['runs/runcodex1', '.citation'], ['runs/runbuiltin1', '.answer .notice'],
    ]) {
      await go(hash);
      await page.locator(ready).first().waitFor();
      await check(hash);
    }
    await go('ask');
    await ask(page, '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>');
    await page.locator('.citation').nth(2).click();
    await page.locator('.panel .units-list').waitFor();
    await check('ask');
  }));

  test('錯誤可以重試，空資料有說明', async () => {
    await scenario({}, async ({ page, go, mock }) => {
      mock.control.failSources = true;
      await go('sources');
      await page.getByText('The database cannot be read.').waitFor();
      mock.control.failSources = false;
      await page.getByRole('button', { name: 'Try again' }).click();
      await page.locator('.table').waitFor();
      await go('sources/unknown');
      await page.locator('.panel').getByText('This item was not found.').waitFor();
      await page.keyboard.press('Escape');
      await page.getByText('Import from the data folder on the server').click();
      await page.getByLabel('Path inside the data folder').fill('missing');
      await page.getByRole('button', { name: 'Start import' }).click();
      await page.getByText('The import could not start.').waitFor();
    }, { allowErrors: true });
    await scenario({ empty: true }, async ({ page, go }) => {
      await go('overview');
      await page.locator('.main').getByText('No files yet').waitFor();
      await page.getByText('No questions yet').waitFor();
    });
  });

  test('後端尚未提供的功能會先說明，已有的資料仍可查看', () => scenario({ features: { offline: false, online: false, upload: null } }, async ({ page, go }) => {
    await go('sources');
    await page.getByText('Uploading is off because this service cannot import files.').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Choose files' }).isDisabled(), true);
    await page.getByText('Import from the data folder on the server').click();
    assert.equal(await page.getByRole('button', { name: 'Start import' }).isDisabled(), true);
    await page.locator('.table').waitFor();
    await go('ask');
    await page.getByText('This service cannot answer questions yet.').waitFor();
    await page.getByLabel('Question', { exact: true }).fill('測試');
    await page.keyboard.press('Enter');
    assert.equal(new URL(page.url()).hash, '#/ask');
  }));

  test('重新匯入失敗的檔案保留舊單元，並依 API 的順序顯示', () => scenario({}, async ({ page, go }) => {
    await page.route('**/api/sources/src1guide', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), status: 'failed', error: '重新匯入時無法讀取檔案' } });
    });
    await page.route('**/api/sources/src1guide/units', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: (await response.json()).reverse() });
    });
    await go('sources/src1guide');
    await page.getByText('重新匯入時無法讀取檔案').waitFor();
    await page.getByText('from the last successful import').waitFor();
    assert.deepEqual(await page.locator('.unit-id').allTextContents(), [4, 3, 2, 1].map((n) => `src1guide-${n}`));
  }));
});
