// 逐一開啟每個 link 兩端的依據：由兩邊檔案的 Links 分頁各開啟一次另一邊，並核對清單與圖。
// 用法：node tests/web/link-check.mjs <網址或 Demo 的 HTML>…，輸出總數。只使用 GET。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fileName } from '../../infoweaver/web/js/format.js';
import { seenFrom, sourceHash, strongestFirst } from '../../infoweaver/web/js/links.js';
import { readEmbedded } from '../../tools/demo/lib.mjs';
import { launch, openPage } from './browser.mjs';

const PAGES = 4;
const DRAWN = 8; // 一個檔案最多顯示幾個 link

/** 一個頁面逐一檢查 ids 的檔案。回傳開啟了幾次依據。 */
async function checkFiles(page, ids, links, names) {
  let opened = 0;
  const showing = (name, unit) => page.waitForFunction(([title, id]) => {
    const panel = document.querySelector('.panel.on');
    return panel?.querySelector('h2')?.textContent === title && (id ? panel.querySelector('.units-list > .sel')?.dataset.unit === id : panel.querySelector('.link-list')?.checkVisibility());
  }, [name, unit]).catch(async () => {
    const shown = await page.evaluate(() => [location.hash, document.querySelector('.panel.on h2')?.textContent, document.querySelector('.panel.on .units-list > .sel')?.dataset.unit]);
    throw new Error(`沒有開啟 ${name} 的${unit ? `單元 ${unit}` : ' Links 分頁'}，目前是 ${shown.join('、')}`);
  });
  for (const id of ids) {
    if (process.env.TRACE) console.error(Math.round(performance.now()), id, opened);
    const own = strongestFirst(links.filter(({ ends }) => ends.some((end) => end.source_id === id)));
    const name = names.get(id);
    await page.evaluate((hash) => { location.hash = hash; }, sourceHash(id, { tab: 'links' }));
    await showing(name);
    const rows = page.locator('.panel.on .link-list > li');
    const wanted = own.map((link) => { const { own: here, other, label } = seenFrom(link, id); return [link.id, names.get(other.source_id), label, link.reason, here.evidence, other.evidence]; });
    assert.deepEqual(await rows.evaluateAll((nodes) => nodes.map((node) => [node.dataset.link, node.querySelector('.link-file b').textContent,
      ...[...node.querySelectorAll('.link-why > span')].map((part) => part.textContent), ...[...node.querySelectorAll('.quote')].map((part) => part.textContent)])), wanted, `${name} 的清單`);
    const drawn = await page.locator('.panel.on .star .graph-file').count();
    assert.equal(drawn, new Set(own.flatMap(({ ends }) => ends.map((end) => end.source_id))).size, `${name} 的圖`);
    assert.ok(drawn <= DRAWN + 1);
    for (const [i, link] of own.entries()) {
      const { other } = seenFrom(link, id);
      await rows.nth(i).locator('.link-file').click();
      await showing(names.get(other.source_id), other.unit_id);
      opened += 1;
      await page.locator('.panel.on .back').click();
      await showing(name);
    }
  }
  return opened;
}

/** open() 回傳已經可以使用 Sources 的頁面。回傳 { links, files, ends }。 */
export async function checkLinks(open, links, sources) {
  const names = new Map(sources.map((s) => [s.id, fileName(s.path)]));
  const files = [...new Set(links.flatMap(({ ends }) => ends.map((end) => end.source_id)))];
  const groups = Array.from({ length: Math.min(PAGES, files.length) }, (_, n) => files.filter((_id, i) => i % PAGES === n));
  const opened = await Promise.all(groups.map(async (ids) => {
    const { page, close } = await open();
    const ends = await checkFiles(page, ids, links, names);
    await close();
    return ends;
  }));
  const ends = opened.reduce((sum, n) => sum + n, 0);
  assert.equal(ends, links.length * 2, '每個 link 的兩端都要開啟');
  return { links: links.length, files: files.length, ends };
}

async function main(target) {
  const browser = await launch();
  const offline = target.endsWith('.html');
  const get = async (path) => (await fetch(`${target}/api/${path}`)).json();
  try {
    const { links, sources } = offline ? readEmbedded(readFileSync(target, 'utf8'), 'iw-export') : { links: await get('links'), sources: await get('sources') };
    const url = offline ? pathToFileURL(target).href : `${target}/`;
    const found = [];
    const result = await checkLinks(async () => {
      const opened = await openPage(browser, offline ? 'none:' : target, { offline, viewport: { width: 1440, height: 900 } });
      const { page } = opened;
      page.setDefaultTimeout(30_000);
      await page.goto(`${url}#/sources`);
      if (offline) {
        await page.locator('.side .item').filter({ hasText: 'Sources' }).click();
        await page.getByRole('button', { name: 'Skip to end' }).click();
        await page.locator('.replay-done').waitFor();
      }
      await page.locator('.file-row').first().waitFor();
      return { page, close: async () => { found.push(...opened.errors, ...opened.external.filter((request) => request.split('#')[0] !== url)); await opened.close(); } };
    }, links, sources);
    assert.deepEqual(found, [], 'console 錯誤或外部請求');
    console.log(`ok   ${offline ? target.split('/').at(-1) : '網站'}：${result.links} 個 link、${result.files} 個檔案，開啟兩端的依據 ${result.ends} 次（應為 ${result.links} × 2），錯誤與外部請求 0`);
  } finally {
    await browser.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const target of process.argv.slice(2)) {
    await main(target.replace(/\/$/, '')).catch((error) => {
      console.error(`FAIL ${target}：${error.message}`);
      process.exitCode = 1;
    });
  }
}
