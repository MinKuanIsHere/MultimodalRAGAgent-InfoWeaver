// 瀏覽器測試共用的情境：每個測試使用自己的 mock server 與 context，所以可以同時執行。
import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import { launch, openPage } from './browser.mjs';
import { startMock } from './mock-server.mjs';

export * from './scenario-actions.mjs';

let browser;
before(async () => { browser = await launch(); });
after(() => browser?.close());

// 同一台電腦上有容器啟動或停止時，網路介面會改變，Chromium 會中斷所有連線。這和網頁無關，所以重新執行整個情境。
const NETWORK_CHANGED = 'net::ERR_NETWORK_CHANGED';
const ATTEMPTS = 4;

/** 執行情境，最後確認沒有 console 錯誤與外部請求。 */
export async function scenario(options, run, { allowErrors = false, context = {} } = {}, attempt = 1) {
  const mock = await startMock({ speed: 10, ...options });
  const opened = await openPage(browser, mock.url, context);
  opened.page.setDefaultTimeout(12000);
  const interrupted = new Promise((_, reject) => {
    opened.page.on('console', (message) => { if (message.text().includes(NETWORK_CHANGED)) reject(new Error(NETWORK_CHANGED)); });
  });
  try {
    await Promise.race([interrupted, run({ ...opened, mock, go: (hash) => opened.page.goto(`${mock.url}/#/${hash}`) })]);
    assert.deepEqual(opened.external, [], '不應該有外部請求');
    if (!allowErrors) assert.deepEqual(opened.errors, [], '不應該有 console 錯誤');
  } catch (error) {
    if (error.message !== NETWORK_CHANGED || attempt === ATTEMPTS) throw error;
    console.log(`網路介面改變，重新執行（第 ${attempt + 1} 次）`);
  } finally {
    await opened.close();
    await mock.close();
  }
  if (opened.errors.some((text) => text.includes(NETWORK_CHANGED))) await scenario(options, run, { allowErrors, context }, attempt + 1);
}
