// 匯入因服務重新啟動而中斷，之後又重新執行：畫面要顯示最後的狀態。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { post } from './mock-server.mjs';
import { scenario } from './scenario.mjs';

async function until(check, message) {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return;
    await sleep(50);
  }
  assert.fail(message);
}
const ended = (mock, id) => until(() => !['queued', 'running'].includes(mock.job(id).status), '匯入沒有結束');
const noStreams = (mock) => until(() => mock.openStreams().length === 0, '匯入結束後仍保持連線');
/** 匯入 notes，停在第一個檔案的處理階段。 */
async function importUntilStage(mock) {
  mock.control.pauseAfter = 3;
  const { id } = await post(mock, 'ingest', { path: 'notes' });
  await sleep(150);
  return id;
}

describe('重新執行的匯入', { concurrency: 4 }, () => {
  test('開啟頁面前已重新執行並完成：顯示成功，沒有失敗原因', () => scenario({}, async ({ page, go, mock }) => {
    const id = await importUntilStage(mock);
    mock.interruptJob();
    mock.control.pauseAfter = 0;
    mock.rerunJob(id);
    await ended(mock, id);
    await go('sources');
    const summary = page.locator('.job.past summary');
    await summary.getByText('Finished', { exact: true }).waitFor();
    assert.match(await summary.innerText(), /1 of 1 file/);
    assert.doesNotMatch(await summary.innerText(), /failed|Stopped/);
    await summary.click();
    await page.locator('.job-files').getByText('Ready').waitFor();
    assert.equal(await page.locator('.job-files .reason').count(), 0);
    await noStreams(mock);
  }));

  test('開啟頁面時正在重新執行：顯示目前的進度，完成後更新', () => scenario({}, async ({ page, go, mock }) => {
    const id = await importUntilStage(mock);
    mock.interruptJob();
    mock.rerunJob(id);
    await go('sources');
    const job = page.locator('.job');
    await job.getByText('Importing', { exact: true }).waitFor();
    await job.getByText('0 of 1 file').waitFor();
    assert.equal(await page.locator('.job-files .reason').count(), 0);
    mock.resume();
    await job.getByText('Finished', { exact: true }).waitFor();
    await noStreams(mock);
  }));

  test('正在看的匯入中斷後重新執行：先說明中斷，再接著更新到完成', () => scenario({}, async ({ page, go, mock }) => {
    await go('sources');
    await page.locator('.table').waitFor();
    const id = await importUntilStage(mock);
    const job = page.locator('.job');
    await job.getByText('Importing', { exact: true }).waitFor();
    mock.interruptJob();
    await job.getByText('Stopped', { exact: true }).waitFor();
    await job.getByText('Interrupted by a service restart.').waitFor();
    await noStreams(mock); // 沒有重新執行前不保持連線
    mock.rerunJob(id);
    await job.getByText('Importing', { exact: true }).waitFor();
    assert.equal(await page.locator('.job-files .reason').count(), 0);
    mock.resume();
    await job.getByText('Finished', { exact: true }).waitFor();
    assert.match(await job.innerText(), /1 of 1 file/);
    assert.doesNotMatch(await job.innerText(), /failed/);
    await noStreams(mock);
  }));

  test('兩次更新之間就完成的重新執行，也會顯示最後的結果', () => scenario({ speed: 100 }, async ({ page, go, mock }) => {
    const id = await importUntilStage(mock);
    mock.interruptJob();
    await go('sources');
    await page.locator('.job.past').getByText('Stopped', { exact: true }).waitFor();
    await noStreams(mock);
    mock.control.pauseAfter = 0;
    mock.rerunJob(id);
    await page.locator('.job.past').getByText('Finished', { exact: true }).waitFor();
    await noStreams(mock);
  }));

  test('上傳的檔案在匯入時中斷，重新執行後變成可以使用', () => scenario({}, async ({ page, go, mock }) => {
    await go('sources');
    await page.getByRole('button', { name: 'Choose files' }).and(page.locator(':enabled')).waitFor();
    mock.control.pauseAfter = 3;
    await page.locator('#upload-files').setInputFiles([{ name: 'cut.md', mimeType: 'text/plain', buffer: Buffer.from('# 內容') }]);
    const row = page.locator('.uploads > li');
    await row.locator('.stages .active').waitFor();
    const id = mock.interruptJob();
    await row.getByText('Interrupted by a service restart.').waitFor();
    await noStreams(mock);
    mock.rerunJob(id);
    await row.getByText('Importing', { exact: true }).waitFor();
    assert.equal(await row.locator('.reason').count(), 0);
    mock.resume();
    await row.getByText('Ready', { exact: true }).waitFor();
    assert.equal(await row.getByRole('button').count(), 0);
    await noStreams(mock);
  }));
});
