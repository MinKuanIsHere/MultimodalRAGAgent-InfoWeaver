// 測試、截圖與正式服務核對共用的操作，不依賴 node:test。
export const ask = async (page, question = '溫度有沒有超過上限？') => {
  await page.getByLabel('Question', { exact: true }).fill(question);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
};
export const isFocused = (locator) => locator.evaluate((node) => node === document.activeElement);
/** 使用者選過窄的面板：面板開著時仍要操作頁面的測試使用。在開啟頁面以前呼叫。 */
export const preferNarrow = (page) => page.addInitScript(() => localStorage.setItem('infoweaver-panel-width', 'narrow'));
/** 面板內的影片停在幾秒。 */
export const videoAt = (page) => page.waitForFunction(() => {
  const video = document.querySelector('.panel video');
  return video?.readyState > 0 && !video.seeking && video.currentTime > 0 ? video.currentTime : false;
}).then((handle) => handle.jsonValue());
