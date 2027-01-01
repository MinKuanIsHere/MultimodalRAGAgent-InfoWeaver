// 以正式 API 上傳自製檔案並截圖，會呼叫模型約 5 次。使用自己的資料目錄與較小的上限：
// make up PORT=<port> STATE_DIR=<空目錄> DATA_DIR=<空目錄> MAX_UPLOAD_MB=1
// BASE_URL=http://127.0.0.1:<port> npm run live:upload
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture, launch, openPage, panelReady } from './browser.mjs';
import { buildFixture } from './fixtures/build.mjs';

const base = process.env.BASE_URL;
assert.ok(base, '請設定 BASE_URL');
const out = join(dirname(fileURLToPath(import.meta.url)), '../../workspace/screenshots-live-upload');
mkdirSync(out, { recursive: true });
const get = async (path) => (await fetch(`${base}/api/${path}`)).json();
const { upload: limits, models } = await get('health');
assert.ok(limits && models, '服務需要能匯入，並已設定模型');
assert.ok(limits.max_bytes <= 5e6, '請把 MAX_UPLOAD_MB 設小');

const stamp = Date.now();
const file = (name, content) => ({ name, mimeType: '', buffer: Buffer.from(content) });
const notes = (title) => file(`巡檢 #1 100%.md`, `# ${title}\n\n紀錄編號 ${stamp}。水塔水位 72%，濾網已更換。\n\n## 待辦\n\n- 週五檢查備用幫浦。\n`);
const picture = { name: `panel-${stamp}.png`, mimeType: '', buffer: readFileSync(join(buildFixture(), 'raw/src2panel')) };
const tooBig = file('too-big.md', 'x'.repeat(limits.max_bytes + 1));

const row = (page, name) => page.locator('.uploads > li').filter({ hasText: name });
const choose = (page, files) => page.locator('#upload-files').setInputFiles(files);

async function open(browser, width, { bypass = false } = {}) {
  const opened = await openPage(browser, base, { viewport: { width, height: 900 } });
  const { page } = opened;
  page.setDefaultTimeout(150_000); // 視覺模型單次回覆可能超過 60 秒
  // 讓網頁以為沒有限制，才能看到服務拒絕時的畫面。
  if (bypass) {
    await page.route('**/api/health', async (route) => {
      const body = await (await route.fetch()).json();
      await route.fulfill({ json: { ...body, upload: { max_bytes: 1e12, suffixes: [...limits.suffixes, '.exe'] } } });
    });
  }
  const sent = [];
  page.on('request', (request) => { if (request.method() === 'PUT') sent.push(new URL(request.url()).pathname); });
  const shoot = async (name, options) => {
    const path = join(out, `${width}-${name}.png`);
    assert.deepEqual(await capture(page, path, options), [], name);
    console.log(`ok   ${path}`);
  };
  await page.goto(`${base}/#/sources`);
  await page.locator('.dropzone button:enabled').waitFor();
  return { ...opened, sent, shoot };
}

/** 上傳文字與圖片，另外選兩個不符合限制的檔案；完成後從清單開啟面板。 */
async function succeed(browser) {
  const { page, errors, external, close, sent, shoot } = await open(browser, 1440);
  const note = notes('早班');
  await choose(page, [note, picture, file('setup.exe', 'MZ'), tooBig]);
  await row(page, 'setup.exe').getByText('Files of type .exe are not supported.').waitFor();
  await row(page, 'too-big.md').getByText(/larger than the .* limit/).waitFor();
  await row(page, picture.name).locator('.stages .active').waitFor();
  await shoot('1-importing');
  for (const name of [note.name, picture.name]) await row(page, name).getByText('Ready', { exact: true }).waitFor();
  await shoot('2-finished', { whole: true });
  assert.deepEqual(sent, [note, picture].map(({ name }) => `/api/uploads/${encodeURIComponent(name)}`), '不符合限制的檔案沒有送出');

  // 同名但內容不同：服務會改名，畫面顯示實際的名稱。
  await choose(page, [notes('晚班')]);
  const renamed = row(page, 'Saved as');
  await renamed.getByText('Ready', { exact: true }).waitFor();
  const saved = await renamed.locator('p b').innerText();
  assert.notEqual(saved, note.name);
  assert.ok((await get('sources')).some((source) => source.path === `uploads/${saved}`));
  console.log(`同名檔案顯示為 ${saved}`);
  await shoot('3-renamed', { whole: true });

  for (const [name, view] of [[saved, 'text'], [picture.name, 'image']]) {
    await page.locator('.table a').filter({ hasText: `uploads/${name}` }).click();
    await page.locator('.panel.on').getByText(name, { exact: true }).waitFor();
    await page.locator('.panel .units-list > li').first().waitFor();
    await panelReady(page);
    await shoot(`4-panel-${view}`);
    await page.keyboard.press('Escape');
  }
  assert.deepEqual([errors, external], [[], []]);
  await close();
}

/** 略過網頁的檢查，直接由服務拒絕。檔案較大時，瀏覽器通常只看到連線中斷。 */
async function refused(browser) {
  const { page, external, close, shoot } = await open(browser, 390, { bypass: true });
  const large = (name) => file(name, Buffer.alloc(20e6, 120));
  await choose(page, [file('small.exe', 'MZ'), tooBig, large('large.exe'), large('large.md')]);
  await row(page, 'large.md').getByText('Failed').waitFor();
  for (const name of ['small.exe', 'too-big.md', 'large.exe', 'large.md']) {
    const reason = await row(page, name).locator('.reason').innerText();
    console.log(`${name}: ${reason}`);
    assert.match(reason, /not supported|larger than|connection closed/i);
  }
  assert.equal(await page.getByRole('button', { name: /^Try .* again$/ }).count(), 4);
  await shoot('5-refused-by-service', { whole: true });
  assert.deepEqual(external, []);
  await close();
}

const browser = await launch();
try {
  await Promise.all([succeed(browser), refused(browser)]);
  console.log('正式 API 的上傳核對通過');
} finally {
  await browser.close();
}
