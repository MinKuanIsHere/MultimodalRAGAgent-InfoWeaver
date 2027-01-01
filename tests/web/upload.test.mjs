// 上傳：進度、匯入階段、取消、重試與各種失敗。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { layoutProblems } from './browser.mjs';
import { scenario } from './scenario.mjs';

const file = (name, content = `# ${name}\n內容`) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(content) });
const choose = (page, files) => page.locator('#upload-files').setInputFiles(files);
const open = async ({ page, go }) => {
  await go('sources');
  await page.getByRole('button', { name: 'Choose files' }).and(page.locator(':enabled')).waitFor();
  return (name) => page.locator('.uploads > li').filter({ hasText: name });
};
/** 記錄送出的上傳請求。 */
const requests = (page) => {
  const list = [];
  page.on('request', (request) => { if (request.method() === 'PUT') list.push(new URL(request.url()).pathname); });
  return list;
};

describe('上傳', { concurrency: 4 }, () => {
  test('逐一上傳多個檔案，顯示匯入階段，完成後可以開啟', () => scenario({ speed: 4 }, async (env) => {
    const { page, mock } = env;
    const row = await open(env);
    const sent = requests(page);
    await page.getByText('Up to 1.0 MB per file. Supported: .pdf .png .md .txt').waitFor();
    await page.getByText(/File content is sent to the configured model service to describe and index it\./).waitFor();
    mock.control.pauseAfter = 3;
    await choose(page, [file('巡檢 100%.md'), file('second.txt')]);
    await row('巡檢').getByText('Importing').waitFor();
    await row('巡檢').locator('.stages .active').waitFor();
    await row('second').getByText('Waiting for its turn to be imported').waitFor();
    assert.equal(await page.locator('.job').count(), 0, '上傳的檔案不會在匯入進度再顯示一次');
    mock.resume();
    await row('巡檢').getByText('Ready').waitFor();
    await row('second').getByText('Ready').waitFor();
    assert.deepEqual(sent, ['/api/uploads/%E5%B7%A1%E6%AA%A2%20100%25.md', '/api/uploads/second.txt']);
    await page.getByRole('link', { name: 'second.txt' }).click();
    await page.locator('.panel').getByText('1 evidence unit').waitFor();
    assert.match(await page.locator('.panel .raw-text').innerText(), /# second\.txt/);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Clear finished' }).click();
    assert.equal(await page.locator('.uploads > li').count(), 0);
  }));

  test('不符合限制的檔案不送出，並說明原因；其他檔案不受影響', () => scenario({}, async (env) => {
    const { page } = env;
    const row = await open(env);
    const sent = requests(page);
    await choose(page, [file('run.exe'), file('big.md', 'x'.repeat(1024 * 1024 + 1)), file('empty.md', ''), file('good.md')]);
    await row('run.exe').getByText('Files of type .exe are not supported.').waitFor();
    await row('big.md').getByText('The file is larger than the 1.0 MB limit.').waitFor();
    await row('empty.md').getByText('The file is empty.').waitFor();
    await row('good.md').getByText('Ready').waitFor();
    assert.deepEqual(sent, ['/api/uploads/good.md']);
    assert.match(await page.locator('.upload [aria-live]').textContent(), /4 of 4 uploads finished, 3 failed/);
    assert.deepEqual(await page.evaluate(layoutProblems), []);
  }));

  test('服務拒絕、連線中斷與匯入失敗都有原因，可以重試', () => scenario({}, async (env) => {
    const { page, mock } = env;
    const row = await open(env);
    mock.control.uploads = [{ status: 413, detail: 'The file is larger than 1 MB.' }, { status: 415 }, { failure: '檔案內容無法讀取' }];
    mock.control.dropUpload = 'cut.md';
    await choose(page, [file('large.md'), file('type.md'), file('cut.md'), file('broken.md'), file('fine.md')]);
    await row('large.md').getByText('The file is larger than 1 MB.').waitFor();
    await row('type.md').getByText('The service does not support this file type.').waitFor();
    await row('cut.md').getByText('The connection closed before the upload finished.').waitFor();
    await row('broken.md').getByText('檔案內容無法讀取').waitFor();
    await row('fine.md').getByText('Ready').waitFor();
    mock.control.dropUpload = null;
    for (const name of ['large.md', 'type.md', 'cut.md', 'broken.md']) {
      await page.getByRole('button', { name: `Try ${name} again` }).click();
      await row(name).getByText('Ready').waitFor();
    }
    assert.equal(await page.locator('.uploads .reason').count(), 0);
  }, { allowErrors: true }));

  test('可以取消上傳中與等待中的檔案，下一個檔案會繼續', () => scenario({}, async (env) => {
    const { page, mock } = env;
    const row = await open(env);
    mock.control.uploads = ['hold'];
    await choose(page, [file('slow.md'), file('unwanted.md'), file('next.md')]);
    await row('slow.md').getByText('Uploading', { exact: true }).waitFor();
    await row('slow.md').getByRole('progressbar').waitFor();
    await row('unwanted.md').getByText('Waiting', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Cancel unwanted.md' }).click();
    // 離開頁面再回來，上傳仍在進行。
    await env.go('overview');
    await env.go('sources');
    await row('slow.md').getByText('Uploading', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Cancel slow.md' }).click();
    await row('slow.md').getByText('Cancelled').waitFor();
    await row('unwanted.md').getByText('Cancelled').waitFor();
    await row('next.md').getByText('Ready').waitFor();
    await page.getByRole('button', { name: 'Try slow.md again' }).click();
    await row('slow.md').getByText('Ready').waitFor();
  }));

  test('同名但內容不同時，顯示服務使用的名稱', () => scenario({}, async (env) => {
    const { page } = env;
    const row = await open(env);
    await choose(page, [file('note.md', '第一版'), file('note.md', '第二版的內容')]);
    await row('Saved as note (2).md').getByText('Ready').waitFor();
    assert.equal(await page.locator('.uploads > li').count(), 2);
    await page.getByRole('link', { name: 'note (2).md' }).waitFor();
  }));

  test('拖放檔案；資料夾會說明不能上傳', () => scenario({}, async (env) => {
    const { page } = env;
    const row = await open(env);
    const zone = page.locator('.dropzone');
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['拖放的內容'], 'dropped.md', { type: 'text/markdown' }));
      return data;
    });
    await zone.dispatchEvent('dragenter', { dataTransfer: transfer });
    await page.locator('.dropzone.over').waitFor();
    await zone.dispatchEvent('drop', { dataTransfer: transfer });
    await row('dropped.md').getByText('Ready').waitFor();
    assert.equal(await page.locator('.dropzone.over').count(), 0);
    // 瀏覽器不允許程式建立資料夾項目，所以只替換判斷用的方法。
    await page.evaluate(() => {
      const event = new Event('drop', { bubbles: true, cancelable: true });
      const folder = { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) };
      Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], items: [folder], files: [new File([], 'photos')] } });
      document.querySelector('.dropzone').dispatchEvent(event);
    });
    await row('photos').getByText('Folders cannot be uploaded.').waitFor();
  }));

  test('不能上傳時停用並說明原因', async () => {
    for (const [features, reason] of [
      [{ upload: null }, 'this service does not accept uploads'], [{ upload: undefined }, 'this service does not accept uploads'],
      [{ models: false }, 'no model service is set'],
    ]) {
      await scenario({ features }, async ({ page, go }) => {
        await go('sources');
        await page.getByText(`Uploading is off because ${reason}`).waitFor();
        assert.equal(await page.getByRole('button', { name: 'Choose files' }).isDisabled(), true);
      });
    }
  });
});
