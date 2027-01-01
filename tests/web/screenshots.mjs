// 在 1920、1440、1024、390 px 截圖並檢查版面。輸出到 workspace/screenshots/。
// 四種寬度各自使用一個 mock server，同時執行。
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture, launch, openPage, panelReady } from './browser.mjs';
import { post, startMock } from './mock-server.mjs';
import { ask } from './scenario-actions.mjs';

const out = join(dirname(fileURLToPath(import.meta.url)), '../../workspace/screenshots');
mkdirSync(out, { recursive: true });
const file = (name, content = '# 巡檢\n內容') => ({ name, mimeType: 'text/plain', buffer: Buffer.from(content) });

async function walk(browser, width) {
  const mock = await startMock({ speed: 3, long: true });
  const height = { 390: 844, 1920: 1080 }[width] ?? 900;
  const { page, errors, external, close } = await openPage(browser, mock.url, { viewport: { width, height } });
  const report = [];
  let failures = 0;
  const shoot = async (name, options) => {
    const path = join(out, `${width}-${name}.png`);
    const problems = await capture(page, path, options);
    failures += problems.length;
    report.push(`${problems.length ? 'FAIL' : 'ok  '} ${path}`, ...problems.map((problem) => `     ${problem}`));
  };
  const go = async (hash, ready) => {
    await page.goto(`${mock.url}/#/${hash}`);
    await page.locator(ready).first().waitFor();
    await page.waitForLoadState('networkidle');
  };
  const regionShown = async () => {
    await page.locator('.panel .region').first().waitFor();
    await panelReady(page);
  };

  await go('overview', '.files-card');
  await shoot('overview', { whole: true });
  await go('methods', '.methods-table');
  await shoot('methods', { whole: true });

  await go('sources', '.table');
  await shoot('sources');
  await page.getByText('Import from the data folder on the server').click();
  mock.control.holdLinks = true;
  await page.getByRole('button', { name: 'Start import' }).click();
  await page.locator('.job-files > li').nth(2).waitFor();
  await shoot('sources-importing', { whole: true });
  await page.locator('.job').getByText('Last import').waitFor();
  // 匯入之後建立 link：進行中、失敗與完成。
  const linked = page.locator('.link-slot');
  const importing = mock.lastJob();
  await linked.getByText('Building links between files').waitFor();
  await shoot('links-building');
  mock.control.linksError = 'The disk is full.';
  mock.finishLinks(importing);
  await linked.getByText('The disk is full.').waitFor();
  await shoot('links-failed');
  mock.control.linksError = null;
  mock.finishLinks(importing);
  await linked.getByText('after the last import').waitFor();
  await shoot('links-finished');
  mock.control.holdLinks = false;
  await go('sources?view=links', '.library-links .graph-file, .library-links .link-list');
  await shoot('library-links', { whole: true });
  await go('sources/src4notes?tab=links', '.panel .star');
  await shoot('panel-links');
  await go('overview', '.files-card');

  // 上傳：完成、匯入中、上傳中、等待與三種失敗。
  await go('sources', '.table');
  const row = (name) => page.locator('.uploads > li').filter({ hasText: name });
  await page.locator('#upload-files').setInputFiles([file('morning-notes.md')]);
  await row('morning-notes.md').getByText('Ready').waitFor();
  await shoot('upload-ready');
  mock.control.uploads = [null, 'hold'];
  mock.control.pauseAfter = 3;
  await page.locator('#upload-files').setInputFiles([file('checklist.txt'), file('evening-notes.md'), file('weekly-report.md')]);
  await row('checklist.txt').locator('.stages .active').waitFor();
  await row('evening-notes.md').getByRole('progressbar').waitFor();
  await shoot('upload-progress');
  mock.control.uploads = [{ status: 413, detail: 'The file is larger than 1 MB.' }, { failure: 'The text could not be read.' }];
  mock.control.dropUpload = 'interrupted.md';
  await page.getByRole('button', { name: 'Cancel weekly-report.md' }).click();
  await page.getByRole('button', { name: 'Cancel evening-notes.md' }).click();
  mock.resume();
  await row('checklist.txt').getByText('Ready').waitFor();
  await page.getByRole('button', { name: 'Clear finished' }).click();
  await page.locator('#upload-files').setInputFiles([
    file('setup.exe'), file('recording.md', 'x'.repeat(1024 * 1024 + 1)), file('refused.md'), file('unreadable.md'), file('interrupted.md'),
  ]);
  await row('interrupted.md').getByText('Failed').waitFor();
  await row('unreadable.md').getByText('The text could not be read.').waitFor();
  await shoot('upload-failed');

  for (const [name, hash, ready] of [
    ['panel-pdf', 'sources/src1guide?unit=src1guide-3', '.panel .region'], ['panel-image', 'sources/src2panel?unit=src2panel-2', '.panel .region'],
    ['panel-video', 'sources/src3round?unit=src3round-3', '.panel .region'], ['panel-text', 'sources/src4notes?unit=src4notes-1', '.stage mark'],
    ['panel-partial', 'sources/src5scans', '.stage img'], ['panel-failed', 'sources/src6clips', '.stage .notice'],
    ['panel-long', 'sources/src7long?unit=src7long-900', '.units-list > li.sel'],
  ]) {
    await go(hash, ready);
    await page.waitForFunction(() => [...document.querySelectorAll('.panel video')].every((v) => v.error || !v.seeking && v.readyState > 1));
    await shoot(name);
  }
  // 原始內容與 Markdown 對照，以及另一種寬度的面板。
  for (const [name, id] of [['pdf', 'src1guide-3'], ['image', 'src2panel-2'], ['video', 'src3round-3']]) {
    await go(`sources/${id.replace(/-\d+$/, '')}?unit=${id}`, '.panel .region');
    await page.locator('.panel').getByRole('button', { name: 'Markdown', exact: true }).click();
    await page.locator('.markdown-view li.sel').waitFor();
    await panelReady(page);
    await shoot(`markdown-${name}`);
    if (width > 760) {
      await page.locator('.widen').click();
      await shoot(`markdown-${name}-other-width`);
      await page.locator('.widen').click();
    }
  }

  await go('ask', '.guide');
  await shoot('ask-empty');
  mock.control.pauseAfter = 5; // 第二段思考文字，還沒有呼叫工具
  await ask(page, '早上巡檢時，溫室溫度有沒有超過手冊上限？人員做了什麼處理？');
  await page.locator('.thought.latest').nth(0).waitFor();
  await page.locator('.thought').nth(1).waitFor();
  await page.waitForTimeout(1500);
  await shoot('thinking-running');
  mock.control.pauseAfter = 11; // 沒有思考文字的模型呼叫
  mock.resume();
  await page.locator('.step').nth(2).waitFor();
  await page.waitForTimeout(1500); // 顯示等待的時間
  await shoot('run-thinking');
  mock.resume();
  await page.locator('.citation').first().waitFor();
  await page.waitForLoadState('networkidle');
  await shoot('run-complete', { whole: true });
  await page.locator('.thought .expand:visible').first().click();
  await page.locator('.thought').nth(2).locator('.expand').click();
  await shoot('thinking-expanded', { whole: true });
  await page.locator('.expand[aria-expanded="true"]').first().click();
  await page.locator('.expand[aria-expanded="true"]').first().click();
  for (const [i, name] of ['pdf', 'image', 'video'].entries()) {
    await page.locator('.citation').nth(i).click();
    await regionShown();
    await shoot(`run-panel-${name}`);
    await page.keyboard.press('Escape');
  }
  // 由回答的引用開啟面板，再切換到 Links；以及 read 步驟列出的相關檔案。
  await page.locator('.citation').first().click();
  await regionShown();
  await page.locator('.panel').getByRole('button', { name: /^Links/ }).click();
  await page.locator('.panel .star').waitFor();
  await shoot('run-panel-links');
  await page.keyboard.press('Escape');
  await page.locator('.related summary').first().click();
  await shoot('run-related', { whole: true });
  await page.locator('.run-actions').getByRole('button', { name: 'Replay' }).click();
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByLabel('Replay position').fill('9');
  await shoot('run-replay');
  for (const id of ['runcodex1', 'runhermes1', 'runbuiltin1']) {
    await go(`runs/${id}`, '.answer');
    await shoot(id, { whole: true });
  }

  // 頁面開著時，外部 agent 用 HTTP 工具開始問答；往上捲後出現 Jump to latest。
  const tool = (name, args) => post(mock, `tools/${name}`, args);
  const { run_id: runId } = await tool('start', { question: '溫室的溫度上限是多少？', agent: 'codex' });
  await go(`runs/${runId}`, '.step');
  await tool('search', { run_id: runId, query: '溫度' });
  await tool('search', { run_id: runId, query: '。' });
  await tool('submit', { run_id: runId, answer: '28 °C [src1guide-3]', citations: ['src1guide-3'] });
  await page.locator('.step.rejected').waitFor();
  await page.waitForTimeout(800);
  await page.mouse.move(width / 2 + 60, 300);
  await page.mouse.wheel(0, -260);
  await page.getByRole('button', { name: 'Jump to latest' }).waitFor();
  await shoot('run-jump');
  const toggle = page.locator('.side-top .icon-btn');
  await toggle.click();
  await shoot(width === 390 ? 'sidebar-open' : 'sidebar-closed');
  await toggle.click();
  await page.clock.install();
  await page.clock.fastForward(320_000);
  await page.reload();
  await page.locator('.step.rejected').waitFor();
  await page.clock.runFor(2000);
  await page.locator('.waiting.long').waitFor();
  await shoot('run-long-wait');

  // 刻意中斷和拒絕的上傳會留下 console 紀錄，不算問題。
  const unexpected = errors.filter((text) => !/413|ERR_EMPTY_RESPONSE|ERR_CONNECTION/.test(text));
  for (const [label, list] of [['console 錯誤', unexpected], ['外部請求', external]]) {
    failures += list.length;
    report.push(`${width}px ${label}：${list.length} ${[...new Set(list)].join('；')}`);
  }
  await close();
  await mock.close();
  console.log(report.join('\n'));
  return failures;
}

const browser = await launch();
const results = await Promise.all([1920, 1440, 1024, 390].map((width) => walk(browser, width)));
await browser.close();
const total = results.reduce((sum, count) => sum + count, 0);
console.log(total ? `發現 ${total} 個問題` : '版面、console 與外部請求檢查通過');
process.exitCode = total ? 1 : 0;
