// 以離線的瀏覽器從 file:// 開啟 Demo，依序完成整個操作流程，和內嵌的紀錄比對，並在每一步截圖。
// 用法：node tests/web/demo-check.mjs <Demo 的 HTML> [截圖的目錄]。預設放在 HTML 旁邊的 <名稱>-shots/。
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NAME } from '../../infoweaver/web/js/config.js';
import { AGENTS, bytes, clock, count, duration, family, fileName, locatorLabel, number, plainText, printable, sourceIdOf, when } from '../../infoweaver/web/js/format.js';
import { FORMATS, JUDGE, MODELS, OVERVIEW, PACKAGES } from '../../infoweaver/web/js/methods-data.js';
import { runModel, shownSteps } from '../../infoweaver/web/js/timeline.js';
import { readEmbedded } from '../../tools/demo/lib.mjs';
import { EARLIER } from '../../tools/demo/replay-data.js';
import { statusText } from '../../tools/demo/step-title.js';
import { diagramProblems, howItWorks, launch, layoutProblems, openPage, shellMoves, withoutNames } from './browser.mjs';
import { chineseInDemo } from './chinese-text.mjs';
import { checkLinks } from './link-check.mjs';

const OPEN_LIMIT = 3000; // 開啟後多久要能操作（毫秒）
const REACT_LIMIT = 400; // 搜尋與排序的反應時間（毫秒）

/** 只留下文字，忽略 Markdown 符號、空白與引用標記。 */
const words = (text) => text.replace(/\[[a-z0-9]+-\d+\]/g, '').replace(/^\s*\d+[.)]\s/gm, '').replace(/[\s*#`>|_-]/g, '');
const flat = (text) => text.replace(/\s+/g, ' ');
const at = (event) => Date.parse(event.ts);
const sum = (calls, key) => calls.reduce((total, c) => total + (c[key] ?? 0), 0);
const callsOf = (events) => events.filter((e) => e.type === 'model.called').map((e) => e.payload);
const lengthOf = (events) => duration(at(events.at(-1)) - at(events[0]));

/** 頁面上的中文都必須來自紀錄或 SKILL.md，不能是介面或說明。 */
async function onlyOriginalChinese(page, originals) {
  const shown = await page.evaluate(() => {
    const found = [document.title, document.documentElement.lang];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('script, style')) found.push(walker.currentNode.data);
    for (const node of document.querySelectorAll('[aria-label], [title], [alt], [placeholder]')) {
      for (const name of ['aria-label', 'title', 'alt', 'placeholder']) found.push(node.getAttribute(name) ?? '');
    }
    return found;
  });
  const foreign = shown.flatMap((text) => text.match(/[\p{Script=Han}，。：；「」（）]+/gu) ?? []).filter((part) => !originals.includes(part));
  assert.deepEqual([...new Set(foreign)], [], '有檔案原文以外的中文');
}

/** 應該依序顯示的內容：思考文字，以及每個步驟的狀態、耗時與工具的摘要。只由事件與單元的位置決定。 */
function expectedItems(events, units) {
  let index = 0;
  return shownSteps(runModel(events).steps).map((step) => {
    if (step.kind === 'model') return { thinking: step.thinking ? printable(step.thinking.trim()) : null, cut: step.thinking_truncated ? step.thinking.length : null, title: step.error ? 'Model call failed' : 'Thinking', time: duration(step.ms), summary: step.error };
    index += 1;
    const id = step.args.unit_id ?? step.result?.unit_ids[0];
    const unit = ['read', 'view'].includes(step.tool) ? units.get(String(id)) ?? null : null;
    return { thinking: null, cut: null, title: `${index}. ${statusText(step, unit)}`, time: step.result ? duration(step.result.ms) : 'Not finished', summary: step.result?.error ?? step.result?.summary ?? null };
  });
}
const shownItems = (page) => page.locator('.steps > li').evaluateAll((nodes) => nodes.map((node) => ({
  title: node.querySelector('.step-head b').textContent, time: node.querySelector('.ms').textContent,
  thinking: node.querySelector('.thought-text')?.textContent ?? null, text: node.textContent,
})));

/** 上方 Demo 列的每個控制都看得到、沒有被蓋住，而且不蓋住內容與面板。 */
const coveredControls = (page) => page.evaluate(() => {
  const banner = document.querySelector('.demo-banner');
  const { bottom } = banner.getBoundingClientRect();
  const found = [...banner.querySelectorAll('button, select, input, a')].filter((node) => {
    const box = node.getBoundingClientRect();
    return !node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }).map((node) => `被蓋住：${node.getAttribute('aria-label') ?? node.textContent}`);
  for (const selector of ['.main', '.panel.on']) {
    const node = document.querySelector(selector);
    if (node && node.getBoundingClientRect().top < bottom - 1) found.push(`Demo 列蓋住 ${selector}`);
  }
  return found;
});

/** 回傳檢查結果的說明；有任何不符合時拋出錯誤。 */
export async function checkDemo(browser, path, folder = path.replace(/\.html$/, '-shots')) {
  const html = readFileSync(path, 'utf8');
  const bundle = readEmbedded(html, 'iw-export');
  const { meta, skill, story } = readEmbedded(html, 'iw-story');
  const url = pathToFileURL(path).href;
  const byId = (list) => new Map(list.map((u) => [u.id, u]));
  const current = byId(bundle.units);
  // 檔案重新匯入以前的問答，要顯示當時的單元，不能換成目前的內容。
  const reimported = new Set(bundle.older?.sources.map((s) => s.id));
  const before = bundle.older && byId([...bundle.units.filter((u) => !reimported.has(u.source_id)), ...bundle.older.units]);
  const isOlder = (id) => Boolean(bundle.older?.runs.includes(id));
  const unitsOf = (id) => (isOlder(id) ? before : current);
  let olderRows = 0; // 比對過幾個內容和目前不同的搜尋結果
  let relatedRows = 0; // 比對過幾個 read 列出的相關檔案
  const uploaded = bundle.uploads.map((u) => bundle.sources.find((s) => s.id === u.source));
  const jobs = new Map(bundle.jobs.map((j) => [j.job.id, j]));
  const library = bundle.sources.filter((s) => !uploaded.includes(s));
  const [first] = bundle.runs;
  const originals = JSON.stringify([bundle, skill.source]);
  mkdirSync(folder, { recursive: true });
  const report = [];
  const problems = { errors: [], external: [] };

  const open = async (options) => {
    // openPage 會記錄 origin 以外的請求；這裡的 origin 不存在，所以排除檔案本身後，其他都是外部請求。
    const opened = await openPage(browser, 'none:', { offline: true, viewport: { width: 1920, height: 1080 }, ...options });
    const { page } = opened;
    page.setDefaultTimeout(60_000);
    await page.goto(url, { waitUntil: 'commit' });
    await page.waitForFunction(() => document.documentElement.dataset.ready);
    return {
      page,
      close: async () => {
        problems.errors.push(...opened.errors);
        problems.external.push(...opened.external.filter((request) => request.split('#')[0] !== url));
        await opened.close();
      },
    };
  };
  const go = (page, name) => page.locator('.side .item').filter({ hasText: new RegExp(`^\\s*${name}`) }).first().click();
  /** 從側欄的 History 開啟一個問答。 */
  const openRun = async (page, id) => {
    await page.locator(`.history [data-run="${id}"]`).click();
    await page.locator('.run .question').waitFor();
    await page.locator('.steps > li, .waiting:visible').first().waitFor();
  };
  const amount = (page, n) => page.locator('.amount').getByText(`${number(n)} of ${count(n, 'file')}`).waitFor();
  const uploadPanel = (page) => page.getByRole('region', { name: 'Upload replay' });
  const bar = (page) => page.locator('.demo-banner .replay-bar');
  const press = (page, name) => bar(page).getByRole('button', { name, exact: true }).click();
  const pace = (page, text) => bar(page).locator('.pace').getByText(text, { exact: true }).waitFor();
  /** 跳到完成。很短的紀錄可能在按下以前就播放完，所以只要求很快看到結果；真實紀錄有好幾分鐘，按鈕無效時仍然會失敗。 */
  const skipToEnd = async (page, result) => {
    await bar(page).getByRole('button', { name: 'Skip to end' }).click({ timeout: 8000 }).catch(() => {});
    await result.first().waitFor({ timeout: 20_000 });
  };
  const finishUpload = (page) => skipToEnd(page, uploadPanel(page).locator('.replay-done'));
  /** 從頭播放，出現第一個步驟或思考文字後暫停。測試用的紀錄只有幾秒，所以在頁面內一看到就暫停。 */
  const playThenPause = (page) => bar(page).evaluate((node) => new Promise((resolve, reject) => {
    const button = (name) => [...node.querySelectorAll('button')].find((b) => b.textContent === name);
    button('Replay').click();
    const started = performance.now();
    const look = () => {
      if (document.querySelector('.waiting:not([hidden])') && document.querySelector('.steps > li')) { button('Pause').click(); resolve(); } else if (performance.now() - started > 60_000) reject(new Error('重播沒有出現第一個步驟'));
      else requestAnimationFrame(look);
    };
    look();
  }));
  /** 一個重播目前的進度與設定。 */
  const progress = (page) => page.evaluate(() => {
    const node = document.querySelector('.replay-bar');
    return {
      button: node.querySelector('.play').textContent, clock: node.querySelector('.recorded').textContent, pace: node.querySelector('.pace').textContent,
      speed: node.querySelector('select').value, shorten: node.querySelector('input').checked, steps: document.querySelectorAll('.steps > li').length, answers: document.querySelectorAll('.answer').length,
    };
  });
  const tagOf = (page, id) => page.locator(`.history [data-run="${id}"] .tag`);
  const showing = (page) => page.waitForFunction(() => document.querySelector('.panel.on .stage img')?.naturalWidth > 0);
  const shoot = async (page, name) => {
    await page.waitForFunction(() => !document.getAnimations().some((a) => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity));
    await page.waitForFunction(() => [...document.images].every((img) => !img.checkVisibility() || img.complete));
    assert.deepEqual([...new Set(await page.evaluate(layoutProblems))], [], `${name} 的版面有問題`);
    assert.deepEqual(await coveredControls(page), [], `${name} 的 Demo 列有問題`);
    await page.screenshot({ path: join(folder, `${name}.png`) });
  };

  /** 每個上傳的檔案：三個階段、總耗時、呼叫次數與 token，由事件直接計算。 */
  async function compareUploads(page) {
    for (const { name, size, job } of bundle.uploads) {
      const { events } = jobs.get(job);
      const text = flat(await uploadPanel(page).locator('.uploads > li').filter({ hasText: name }).innerText());
      const calls = callsOf(events);
      const silent = calls.filter((c) => c.input_tokens === null && c.output_tokens === null);
      const total = at(events.findLast((e) => e.type === 'source.finished')) - at(events.find((e) => e.type === 'source.started'));
      const { status, error } = events.findLast((e) => e.type === 'source.finished').payload;
      // 只有部分內容時，清單要標示並說明原因。
      if (error) assert.ok((await page.locator('.file-row').filter({ hasText: name }).innerText()).includes(error), `${name} 沒有顯示原因`);
      const wanted = [bytes(size), status === 'partial' ? 'Partial' : 'Ready', `${duration(total)} total`, count(calls.length, 'model call'),
        ...(silent.length < calls.length ? [`${number(sum(calls, 'input_tokens'))} tokens in`, `${number(sum(calls, 'output_tokens'))} tokens out`] : []),
        ...(silent.length ? [silent.length < calls.length ? 'reported no usage' : 'Tokens not reported'] : [])];
      for (const stage of ['parse', 'describe', 'index']) {
        const parts = events.filter((e) => e.type === 'source.stage' && e.payload.stage === stage);
        if (parts.length === 1) wanted.push(duration(parts[0].payload.ms));
      }
      for (const value of wanted) assert.ok(text.includes(value), `${name} 缺少「${value}」：${text}`);
    }
  }

  /** 播放到一半時：已經出現的思考文字與步驟，是紀錄開頭的那幾個；沒有答案與用量，只有進行中與經過時間。 */
  async function comparePartial(page, { run, events }) {
    const shown = await shownItems(page);
    const pick = ({ title, thinking }) => ({ title, thinking });
    assert.ok(shown.length > 0, `${run.id} 播放中沒有內容`);
    assert.deepEqual(shown.map(pick), expectedItems(events, unitsOf(run.id)).slice(0, shown.length).map(pick), `${run.id} 播放中的順序或思考文字和紀錄不同`);
    assert.equal(await page.locator('.answer').count(), 0);
    assert.equal(await page.locator('.run-stats').isVisible(), false, '播放中不應該顯示用量');
    assert.match(await page.locator('.waiting').innerText(), /In progress, \d+/);
    assert.ok(meta.thinking || !shown.some((item) => item.thinking));
  }

  async function compareRun(page, { run, events }) {
    await page.locator('.answer').waitFor();
    const shown = await shownItems(page);
    const expected = expectedItems(events, unitsOf(run.id));
    const pick = ({ title, time, thinking }) => ({ title, time, thinking });
    assert.deepEqual(shown.map(pick), expected.map(pick), `${run.id} 的步驟、耗時或思考文字和紀錄不同`);
    expected.forEach(({ summary, cut }, i) => {
      assert.ok(!summary || shown[i].text.includes(summary), `${run.id} 第 ${i + 1} 項的結果和紀錄不同`);
      assert.equal(/Only the first ([\d,]+) characters were recorded/.exec(shown[i].text)?.[1] ?? null, cut && number(cut), `${run.id} 第 ${i + 1} 項的截斷標示不對`);
    });
    const thoughts = expected.filter((item) => item.thinking).length;
    if (!meta.thinking) assert.equal(thoughts, 0, '關閉時不應該內嵌思考文字');
    assert.equal(await page.getByText('Model’s own notes, unverified').count(), thoughts, '思考文字沒有標示為未驗證');
    const calls = callsOf(events);
    const stats = flat(await page.locator('.run-stats').innerText());
    const agent = { answered: 'Answered', insufficient: 'Not enough evidence', failed: 'Failed' }[run.status];
    for (const text of [agent, `${lengthOf(events)} total`, count(events.filter((e) => e.type === 'tool.called').length, 'tool call'),
      ...(run.agent === 'builtin' ? [`${number(run.usage?.input_tokens ?? sum(calls, 'input_tokens'))} tokens in`, `${number(run.usage?.output_tokens ?? sum(calls, 'output_tokens'))} tokens out`] : [])]) {
      assert.ok(stats.includes(text), `${run.id} 缺少「${text}」：${stats}`);
    }
    // 狀態與用量只在最後出現一次。
    const order = await page.evaluate(() => ['.question', '.steps', '.answer', '.run-stats'].map((s) => [document.querySelectorAll(s).length, document.querySelector(s).getBoundingClientRect().top]));
    assert.ok(order.every(([n, top], i) => n === 1 && (!i || top > order[i - 1][1])), `${run.id} 的順序不對`);
    assert.equal(await page.locator('.waiting').isVisible(), false);
    if (run.answer && run.status !== 'failed') {
      const text = await page.locator('.answer > .md').evaluate((node) => {
        const copy = node.cloneNode(true);
        copy.querySelectorAll('.cite').forEach((cite) => cite.remove());
        return copy.textContent;
      });
      assert.equal(words(text), words(run.answer), `${run.id} 的答案和紀錄不同`);
    }
    assert.deepEqual(await page.locator('.citation').evaluateAll((nodes) => nodes.map((node) => node.dataset.unit)), run.citations, `${run.id} 的引用和紀錄不同`);
    // read 列出的相關檔案和紀錄相同；之後才開啟的檔案有標示。
    const related = shownSteps(runModel(events).steps).filter((step) => step.kind === 'tool');
    assert.deepEqual(await page.locator('.related').evaluateAll((nodes) => nodes.map((node) => [...node.querySelectorAll('.related-file')].map((file) => file.dataset.unit))),
      related.map((step) => (step.result?.error ? [] : step.result?.related ?? []).map((item) => item.unit_id)).filter((ids) => ids.length), `${run.id} 列出的相關檔案`);
    assert.equal(await page.locator('.step-listed').count(), related.filter((step) => step.listed).length, `${run.id} 先前列出過的標示`);
    relatedRows += await page.locator('.related-file').count();
    // 搜尋結果與引用旁的摘要來自這個問答當時的單元。
    const rows = await page.locator('.evidence[data-unit]').evaluateAll((nodes) => nodes.map((node) => [node.dataset.unit, node.querySelector('.ev-text').textContent]));
    for (const [id, text] of rows) {
      const unit = unitsOf(run.id).get(id);
      assert.equal(text, plainText(unit.text).slice(0, 120), `${run.id} 的 ${id} 不是當時的內容`);
      if (unit.text !== current.get(id)?.text) olderRows += 1;
    }
    const expectedRefusal = run.status === 'insufficient' && bundle.checks?.[run.id]?.this_run;
    assert.equal(await page.locator('.answer .correct-refusal').count(), expectedRefusal ? 1 : 0, `${run.id} 證據不足的說明`);
    return { steps: expected.length - thoughts, thoughts };
  }

  /** 點開引用後，檔名、位置、畫面與影片的時間都要正確。 */
  async function openCitation(page, runId, index, id, shot) {
    await page.locator('.citation').nth(index).click();
    const unit = unitsOf(runId).get(id);
    const panel = page.locator('.panel.on');
    await panel.locator('.units-list > li.sel').getByText(id, { exact: true }).waitFor();
    assert.equal(await panel.getByText(EARLIER).count(), isOlder(runId) && reimported.has(sourceIdOf(id)) ? 1 : 0, `${id} 的版本標示`);
    assert.equal(await panel.locator('h2').first().textContent(), fileName(bundle.sources.find((s) => s.id === sourceIdOf(id)).path));
    assert.equal(await panel.locator('header .place').textContent(), locatorLabel(unit.locator));
    if (unit.asset_id) await showing(page);
    if (unit.locator.t_start !== undefined && await panel.locator('video').count()) {
      await page.waitForFunction((t) => { const v = document.querySelector('.panel.on video'); return !v.seeking && Math.abs(v.currentTime - t) < 0.05; }, unit.locator.t_start);
    }
    if (shot) await shoot(page, shot);
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
  }

  /** 逐一查看上傳的檔案：原始內容、證據、Markdown，以及並排對照。 */
  async function viewUploaded(page, source, i) {
    const panel = page.locator('.panel.on');
    const own = bundle.units.filter((u) => u.source_id === source.id);
    const name = fileName(source.path);
    /** 清單從選取的位置開始，隨捲動往前後分批加入，所以捲到兩端直到全部出現。 */
    const ids = async (view) => {
      const items = panel.locator(`${view} .units-list > li`);
      await items.first().waitFor();
      return items.first().evaluate(async (node, total) => {
        const list = node.closest('.units-list');
        const scroller = list.closest('.units');
        const end = performance.now() + 20_000;
        while (list.children.length < total && performance.now() < end) {
          for (const top of [scroller.scrollHeight, 0]) {
            scroller.scrollTop = top;
            await new Promise((done) => { setTimeout(done, 100); });
          }
        }
        scroller.scrollTop = 0;
        return [...list.children].map((n) => n.dataset.unit);
      }, own.length);
    };
    await page.locator('.file-row a').filter({ hasText: name }).click();
    await panel.locator('.units-list > li').first().waitFor();
    assert.equal(await panel.locator('.preview-note').count(), 0, '上傳的檔案是完整的');
    assert.deepEqual(await ids('.evidence-pane > .units'), own.map((u) => u.id));
    const kind = family(source.media_type).id;
    if (kind === 'pdf') {
      const pages = Math.max(...own.map((u) => u.locator.page ?? 1));
      for (let n = 1; n <= pages; n += 1) {
        await panel.getByText(`Page ${n} / ${pages}`, { exact: true }).waitFor();
        await showing(page);
        if (n < pages) await panel.getByRole('button', { name: 'Next page' }).click();
      }
      report.push(`${name}：全部 ${pages} 頁都有畫面`);
    }
    if (kind === 'video') {
      const { moved, length, error } = await panel.locator('video').evaluate(async (video) => {
        video.muted = true;
        await video.play();
        await new Promise((done) => { setTimeout(done, 600); });
        video.pause();
        return { moved: video.currentTime > 0, length: video.duration, error: video.error?.message ?? null };
      });
      assert.ok(moved && !error, `影片無法播放：${error}`);
      report.push(`${name}：影片可以播放，長度 ${clock(length)}`);
    }
    if (kind === 'image') await showing(page);
    if (!i) await panel.getByRole('button', { name: 'Narrow panel' }).waitFor(); // 第一次開啟就是寬的
    await shoot(page, `08-file-${i + 1}-evidence`);
    await panel.getByRole('button', { name: 'Markdown', exact: true }).click();
    await panel.locator('.markdown-view .units-list > li').first().waitFor();
    assert.deepEqual(await ids('.markdown-view'), own.map((u) => u.id));
    await shoot(page, `08-file-${i + 1}-markdown`);
    await onlyOriginalChinese(page, originals);
    await panel.getByRole('button', { name: 'Evidence', exact: true }).click();
    if (i === uploaded.length - 1) await panel.getByRole('button', { name: 'Narrow panel' }).click();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
  }

  /** History 一開始就有全部的問答，依設定的順序，都沒有進行中的標示。 */
  const fullHistory = async (page) => {
    await page.locator('.history .item').nth(bundle.runs.length - 1).waitFor();
    assert.deepEqual(await page.locator('.history .item').evaluateAll((nodes) => nodes.map((n) => [n.dataset.run, n.querySelector('.label').textContent])), bundle.runs.map(({ run }) => [run.id, run.question]));
    assert.equal(await page.locator('.history .tag').count(), 0);
  };
  /** 沒有可以重播的過程時，Demo 列只有前往重播的連結。 */
  const onlyLinks = async (page) => {
    assert.equal(await bar(page).count(), 0);
    assert.deepEqual(await page.locator('.replay-links a').allTextContents(), ['Go to upload replay', 'Go to question replay']);
  };

  /** 完整的操作流程：Overview、Methods、上傳、三個問答、引用、Skill、還原。 */
  async function walk() {
    const { page, close } = await open();
    await page.getByText('Replay of a real recording').first().waitFor();
    assert.equal(flat(await page.locator('.demo-label').evaluate((node) => [...node.children].map((n) => n.textContent).join(' · '))), `Demo · Replay of a real recording · ${story.label}`);

    // Overview：數字是上傳前的檔案庫，每一步可以點開。
    const totals = [number(library.length), number(library.reduce((total, s) => total + s.units, 0))];
    const atStart = () => page.waitForFunction((wanted) => {
      const shown = [...document.querySelectorAll('.totals .num')].map((n) => n.textContent);
      return wanted.every((value, i) => shown[i] === value);
    }, totals);
    await atStart();
    await fullHistory(page);
    await onlyLinks(page);
    assert.equal(await page.title(), `Overview · ${NAME.join(' ')}`);
    await page.getByRole('heading', { level: 1, name: NAME.join(' '), exact: true }).waitFor();
    await shoot(page, '01-overview');
    // 流程圖和平台相同，模型名稱來自同一份資料，沒有這個檔案庫的數字。
    const { how, text: spoken, note } = await howItWorks(page);
    const inDiagram = ({ name, names, access, model, uses, detail, note: extraNote }) => {
      const used = MODELS.find((m) => m.setting === model);
      return [name ?? names.join(' / '), access, ...used ? [/\((.+)\)/.exec(used.role)?.[1] ?? used.role, used.name, model.toUpperCase()] : [], uses?.join(', '), detail, extraNote].filter(Boolean);
    };
    const { store, online } = OVERVIEW;
    assert.deepEqual(how, {
      offline: OVERVIEW.offline.steps.flat().map(inDiagram),
      store: [store.name, store.engine, ...store.holds, store.beside],
      online: [[online.question], [online.agent.name, online.agent.pick, ...online.agent.options.flatMap((option, i) => [...i ? ['or'] : [], ...inDiagram(option)])], ...online.steps.map(inDiagram)],
    });
    assert.doesNotMatch(withoutNames([how, spoken, note]), /\d/, 'How it works 不應該有統計數字');
    assert.deepEqual(await diagramProblems(page), []);
    await page.locator('.how-section').evaluate((node) => node.scrollIntoView());
    await shoot(page, '02-overview-how-it-works');
    await page.locator('.about').evaluate((node) => node.scrollIntoView());
    const about = await page.locator('.about').innerText();
    for (const text of ['recorded separately: the upload', ...[0, -1].map((i) => when(bundle.runs.map(({ run }) => run.started_at).sort().at(i))),meta.thinking ? 'own notes are included' : 'own notes are not included', story.label, ...story.credits ?? [], ...story.limits ?? [], ...bundle.older ? [EARLIER] : []]) assert.ok(about.includes(text), `About 缺少：${text}`);
    // 錄製時的 agent 與模型由紀錄取得；資料庫與檔案庫的來源也要寫出來。
    const agents = [...new Set(bundle.runs.map(({ run }) => run.agent))];
    const models = [...new Set(bundle.runs.flatMap(({ events }) => events.filter((e) => e.type === 'model.called' && e.payload.purpose === 'agent').map((e) => e.payload.model)))];
    for (const text of [...agents.map((agent) => AGENTS[agent].label.toLowerCase()), ...models, 'SQLite database', `The library has ${count(library.length + uploaded.length, 'file')}`, story.library].filter(Boolean)) assert.ok(about.toLowerCase().includes(text.toLowerCase()), `About 缺少：${text}`);
    assert.equal(about.includes('not used for these recordings'), agents.every((agent) => agent === 'builtin'), '沒有使用的 agent');
    // 專案審查的題目不能寫成由模型評分；沒有驗收結果時不說明。
    const checks = Object.values(bundle.checks ?? {});
    const reviewed = checks.filter((check) => check.reviewed).length;
    assert.equal(about.includes('An acceptance check compares'), checks.length > 0);
    assert.equal(about.includes(`For ${count(reviewed, 'question')}`) &&about.includes('not scored by a model'), reviewed > 0, '專案審查的說明');
    assert.equal(about.includes('the evaluation model listed in Methods scored the answers'), checks.length > reviewed, '評分模型的說明');
    assert.deepEqual(await page.locator('.repo a').evaluateAll((nodes) => nodes.map((n) => n.href)), story.repo ? [story.repo] : [], 'repo 的連結');
    await shoot(page, '03-overview-about');

    // Methods。
    await go(page, 'Methods');
    await page.getByRole('heading', { name: 'Methods', exact: true }).waitFor();
    await onlyLinks(page);
    const methods = await page.locator('.methods').evaluate((node) => node.textContent);
    for (const text of [...FORMATS, ...MODELS, ...PACKAGES, JUDGE].map(({ name }) => name)) assert.ok(methods.includes(text), `Methods 缺少：${text}`);
    await shoot(page, '04-methods');
    for (const [i, name] of ['File formats', 'Models', 'Software', 'Database'].entries()) {
      await page.locator('.on-page').getByRole('button', { name, exact: true }).click();
      await shoot(page, `04-methods-${i + 2}-${name.toLowerCase().replace(' ', '-')}`);
    }

    // Sources：重播上傳，改變速度、暫停，然後播放到完成。
    await go(page, 'Sources');
    await amount(page, library.length);
    const panel = uploadPanel(page);
    assert.equal(await page.locator('.dropzone, input[type=file], .path-import').count(), 0, '不能使用的上傳功能不應該出現');
    assert.equal(await page.locator('.main, .dock').locator('.replay-bar, .player, button:has-text("Replay")').count(), 0, '頁面內不應該有第二組控制');
    await shoot(page, '05-sources-before');
    await press(page, 'Replay');
    await pace(page, 'Recorded speed'); // 預設是真實速度；加速由使用者選擇，而且要標示
    await panel.locator('.stages .active').first().waitFor();
    await press(page, 'Pause');
    await bar(page).getByLabel('Shorten waits').check();
    await bar(page).getByLabel('Replay speed').selectOption('2');
    // 測試用的紀錄只有幾秒，所以在同一個動作中繼續、讀取標示並暫停。
    const resumed = await bar(page).evaluate((node) => {
      const toggle = node.querySelector('.play');
      toggle.click();
      const text = node.innerText;
      toggle.click();
      return text;
    });
    assert.ok(/Pause[\s\S]*Faster than recorded/.test(resumed), `加速時沒有標示：${resumed}`);
    await page.waitForTimeout(500); // 經過時間每 200 毫秒更新一次，暫停後最多還會更新一次
    const still = async () => [await panel.innerText(), await progress(page)];
    const paused = await still();
    assert.deepEqual([paused[1].button, paused[1].pace, paused[1].speed, paused[1].shorten], ['Resume', 'Paused', '2', true]);
    await shoot(page, '06-upload-replay');
    await page.waitForTimeout(700);
    assert.deepEqual(await still(), paused, '暫停時畫面與時間不應該改變');
    await bar(page).getByLabel('Replay speed').selectOption('4');
    await press(page, 'Resume');
    await panel.locator('.replay-done').waitFor({ timeout: 180_000 });
    await compareUploads(page);
    await amount(page, bundle.sources.length);
    await shoot(page, '07-upload-finished');
    report.push(`上傳重播：${library.length} 個檔案變成 ${bundle.sources.length} 個；${bundle.uploads.length} 個檔案的階段、耗時、模型呼叫與 token 和事件相同；可以重播、暫停、繼續、加速與縮短等待`);
    for (const [i, source] of uploaded.entries()) await viewUploaded(page, source, i);

    // 三個不同的問答：各自播放、暫停、切換、回來繼續。
    const chosen = bundle.runs.slice(0, 3);
    const saved = [];
    for (const [i, recording] of chosen.entries()) {
      const { run, events } = recording;
      await openRun(page, run.id);
      await compareRun(page, recording);
      assert.equal(await page.locator('.composer').isVisible(), false, '看問答時不顯示另一個問題的輸入框');
      assert.deepEqual(await progress(page).then(({ button, clock: time, speed, shorten }) => [button, time, speed, shorten]), ['Replay', `Recorded time ${lengthOf(events)}`, '1', false]);
      if (!i) await shoot(page, '09-history-1-open');
      await playThenPause(page);
      await bar(page).getByLabel('Replay speed').selectOption(['1', '2', '4'][i]);
      if (i === 1) await bar(page).getByLabel('Shorten waits').check();
      await comparePartial(page, recording);
      await page.waitForTimeout(400);
      saved.push(await progress(page));
      await shoot(page, `09-history-${i + 1}-paused`);
      if (i) assert.equal(await tagOf(page, chosen[i - 1].run.id).textContent(), 'Paused');
    }
    for (const [i, { run }] of chosen.entries()) {
      await openRun(page, run.id);
      await pace(page, 'Paused');
      assert.deepEqual(await progress(page), saved[i], `回到第 ${i + 1} 個問答後，進度或設定改變了`);
    }
    report.push(`開啟 ${chosen.length} 個問答並各自播放到一半：切換後回來，步驟、時間、速度與縮短等待都保留，互不影響`);

    // 回到第一個：繼續、自動跟隨、手動停止，再跳到最新。
    await openRun(page, first.run.id);
    await bar(page).getByLabel('Replay speed').selectOption('4');
    await press(page, 'Resume');
    const following = () => page.waitForFunction(() => { const m = document.querySelector('main'); return m.scrollHeight - m.scrollTop - m.clientHeight <= 24; });
    await page.locator('.step').nth(2).waitFor();
    await press(page, 'Pause');
    await comparePartial(page, first);
    await shoot(page, '10-history-1-resumed');
    // 較矮的視窗一定需要捲動。往上捲動後不再跟隨，按 Jump to latest 後繼續。
    await page.setViewportSize({ width: 1920, height: 480 });
    await following();
    await page.locator('main').hover();
    await page.mouse.wheel(0, -300);
    const jump = page.getByRole('button', { name: 'Jump to latest' });
    await jump.waitFor();
    await jump.click();
    await jump.waitFor({ state: 'hidden' });
    await following();
    await page.setViewportSize({ width: 1920, height: 1080 });
    await press(page, 'Resume');
    await page.locator('.answer .md, .answer .notice').first().waitFor({ timeout: 180_000 });
    await following();
    const { steps, thoughts } = await compareRun(page, first);
    await pace(page, 'Finished');
    await shoot(page, '11-answer');
    assert.deepEqual(await shellMoves(page, '.citation'), [], 'App 外框位移');
    await page.locator('.citation').last().click();
    await page.locator('.panel.on .units-list > li.sel').waitFor();
    assert.deepEqual(await shellMoves(page, '.citation'), [], '面板開啟時 App 外框位移');
    await page.locator('.panel.on').getByRole('button', { name: 'Close' }).click();
    await page.locator('.panel.on').waitFor({ state: 'detached' });
    report.push('scrollIntoView、focus、Tab、直接設定捲動位置與改變視窗高度都不會讓 App 外框位移，面板開啟時也相同');
    report.push(`問答重播：${steps} 個步驟的狀態、順序、耗時與摘要，${thoughts} 段思考文字，總時間、token、答案與 ${first.run.citations.length} 個引用和紀錄相同；用量只在答案下方出現；可加速、暫停、手動停止跟隨`);
    const units = unitsOf(first.run.id);
    const pageCited = first.run.citations.find((id) => units.get(id).locator.page !== undefined);
    const frameCited = first.run.citations.find((id) => units.get(id).kind === 'frame');
    for (const [i, id] of first.run.citations.entries()) {
      await openCitation(page, first.run.id, i, id, id === pageCited ? '12-citation-page' : id === frameCited ? '13-citation-frame' : null);
    }
    report.push(`點開 ${first.run.citations.length} 個引用都顯示正確的檔案、位置與畫面`);
    await onlyOriginalChinese(page, originals);

    // Skill。
    await go(page, 'Skill');
    await onlyLinks(page);
    const commands = await page.locator('.command code').allTextContents();
    assert.deepEqual(commands, skill.agents.flatMap((a) => a.commands.map((c) => c.command)));
    await page.getByRole('button', { name: /^Copy/ }).first().click();
    await page.getByText(/Copied|Press Ctrl\+C to copy/).first().waitFor();
    await shoot(page, '14-skill');
    await page.getByText('Full text of SKILL.md').click();
    assert.equal(await page.locator('.skill-source pre').textContent(), skill.source);
    await page.locator('.skill-source').evaluate((node) => node.scrollIntoView());
    await shoot(page, '15-skill-text');
    await onlyOriginalChinese(page, originals);
    report.push(`Skill：${commands.length} 個指令與 SKILL.md 全文正確，指令可以複製`);

    // 還原後回到初始狀態，可以再做一次。
    await page.getByRole('button', { name: 'Reset demo' }).click();
    await atStart();
    await fullHistory(page);
    await shoot(page, '16-after-reset');
    for (const { run, events } of chosen) {
      await openRun(page, run.id);
      assert.deepEqual(await progress(page).then(({ button, clock: time, speed, shorten, answers }) => [button, time, speed, shorten, answers]), ['Replay', `Recorded time ${lengthOf(events)}`, '1', false, 1], '還原後的問答不是初始狀態');
    }
    await go(page, 'Sources');
    await amount(page, library.length);
    await press(page, 'Replay');
    await finishUpload(page);
    await compareUploads(page);
    // 播放完以後可以再從頭重播一次。
    // 測試用的上傳只有幾毫秒，所以在同一個動作中開始並暫停，才看得到回到開頭的清單。
    await bar(page).locator('.play').evaluate((toggle) => { toggle.click(); toggle.click(); });
    await amount(page, library.length);
    await finishUpload(page);
    await compareUploads(page);
    await amount(page, bundle.sources.length);
    await page.reload({ waitUntil: 'commit' });
    await atStart();
    await fullHistory(page);
    report.push('Reset demo 後回到初始狀態，History 仍有全部的問答，可以再做一次；播放完也能再從頭重播；重新整理也回到初始狀態');
    await close();
  }

  /** 開啟一個後來改變過的搜尋結果：面板也要顯示當時的內容與標示。 */
  async function openOlder(page, { run }) {
    if (!isOlder(run.id)) return;
    const changed = (await page.locator('.steps .evidence[data-unit]').evaluateAll((nodes) => nodes.map((n) => n.dataset.unit))).find((id) => before.get(id).text !== current.get(id)?.text);
    if (!changed) return;
    await page.locator(`.steps .evidence[data-unit="${changed}"]`).first().evaluate((node) => { const more = node.closest('details'); if (more) more.open = true; node.click(); });
    const panel = page.locator('.panel.on');
    const selected = panel.locator('.units-list > li.sel');
    await selected.getByText(changed, { exact: true }).waitFor();
    await panel.getByText(EARLIER).waitFor();
    const text = words(await selected.evaluate((node) => node.textContent));
    assert.ok(text.includes(words(before.get(changed).text).slice(0, 200)), `${changed} 的面板不是當時的內容`);
    await shoot(page, `19-earlier-import-${run.id}`);
    // link 由目前的內容建立，所以這裡不顯示，並說明原因。
    await panel.getByRole('button', { name: /^Links/ }).click();
    await panel.getByText('Links are not shown here').waitFor();
    assert.equal(await panel.locator('.link-list, .star').count(), 0);
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
  }

  /** 每一個問答都不必先上傳就能從 History 開啟與重播，引用都能開啟；也可以由 Ask 開始。 */
  async function questions(part) {
    const { page, close } = await open();
    let opened = 0;
    let notes = 0;
    for (const recording of part) {
      const { run } = recording;
      await openRun(page, run.id);
      await compareRun(page, recording);
      await playThenPause(page);
      await comparePartial(page, recording);
      await skipToEnd(page, page.locator('.answer'));
      notes += (await compareRun(page, recording)).thoughts;
      for (const [n, id] of run.citations.entries()) await openCitation(page, run.id, n, id);
      opened += run.citations.length;
      if (run.status === 'insufficient') {
        await page.locator('.answer').evaluate((node) => node.scrollIntoView());
        await shoot(page, '18-not-enough-evidence');
      }
      await openOlder(page, recording);
      await onlyOriginalChinese(page, originals);
    }
    await close();
    return { opened, notes };
  }

  /** Ask：清單的內容正確，選擇後從頭播放那個問題。 */
  async function asking() {
    const { page, close } = await open();
    await go(page, 'Ask');
    await onlyLinks(page);
    const question = page.getByLabel('Question', { exact: true });
    assert.equal(await question.inputValue(), first.run.question);
    assert.equal(await question.evaluate((node) => node.readOnly), true, '不能輸入其他問題');
    if (bundle.runs.length > 1) {
      for (const { run, events } of bundle.runs) {
        const text = flat(await page.locator('.question-option').filter({ has: page.locator(`[value="${run.id}"]`) }).innerText());
        // 清單的總時間要和重播的時鐘與結果相同，所以同樣由事件計算。
        assert.ok(text.includes(` ${lengthOf(events)} `) || text.endsWith(` ${lengthOf(events)}`), `清單的總時間不是 ${lengthOf(events)}：${text}`);
        const check = bundle.checks?.[run.id];
        if (check) assert.ok(text.includes(`${check.correct} of ${count(check.total, 'run')} correct`) && text.includes(check.this_run ? 'This recording is correct' : 'This recording is wrong'), text);
        else assert.doesNotMatch(text, /correct/);
        assert.equal(text.includes('The files do not contain the answer'), run.status === 'insufficient', text);
      }
    }
    await shoot(page, '17-ask');
    const last = bundle.runs.at(-1);
    if (bundle.runs.length > 1) await page.locator(`.question-option [value="${last.run.id}"]`).check();
    assert.equal(await question.inputValue(), last.run.question);
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await page.locator('.run .question').getByText(last.run.question, { exact: true }).waitFor();
    await skipToEnd(page, page.locator('.answer'));
    await compareRun(page, last);
    await pace(page, 'Finished');
    await close();
  }

  /** 離開正在播放的頁面會暫停；上傳與問答、不同的問答之間互不影響。 */
  async function isolation() {
    const { page, close } = await open();
    const [a, b] = [first.run.id, bundle.runs.at(-1).run.id];
    /** 在同一個動作中開始播放並離開，所以離開時一定還在播放。 */
    const leave = (name, hash) => bar(page).evaluate((node, [label, to]) => {
      const toggle = node.querySelector('.play');
      if (toggle.textContent !== label) throw new Error(`按鈕是 ${toggle.textContent}，不是 ${label}`);
      toggle.click();
      if (toggle.textContent !== 'Pause') throw new Error('沒有開始播放');
      location.hash = to;
    }, [name, hash]);
    const unchanged = async (name) => {
      await pace(page, 'Paused');
      const before = await progress(page);
      assert.equal(before.button, 'Resume', name);
      await page.waitForTimeout(700);
      assert.deepEqual(await progress(page), before, `${name} 應該維持暫停`);
      return before;
    };
    await go(page, 'Sources');
    await leave('Replay', `#/runs/${a}`);
    await page.locator('.answer').waitFor();
    await bar(page).getByRole('button', { name: 'Replay', exact: true }).focus();
    await leave('Replay', '#/sources');
    const upload = await unchanged('上傳');
    assert.equal(await tagOf(page, a).textContent(), 'Paused');
    await page.evaluate((to) => { location.hash = to; }, `#/runs/${a}`);
    await page.locator('.waiting:visible').waitFor();
    const run = await unchanged('問答');
    if (a !== b) {
      await leave('Resume', `#/runs/${b}`);
      await page.locator('.answer').waitFor();
      assert.equal((await progress(page)).button, 'Replay', '另一個問答不受影響');
      await skipAll(b);
      await openRun(page, a);
      const later = await unchanged('再次離開的問答');
      assert.ok(later.steps >= run.steps && !later.answers);
    }
    await go(page, 'Sources');
    await page.getByLabel('Upload replay controls').waitFor(); // 換頁以前，控制列還是問答的，同樣是暫停
    assert.deepEqual(await unchanged('其他重播之後的上傳'), upload);
    // 按鈕在重新顯示內容後保留 focus，可以只用鍵盤操作。
    await openRun(page, a);
    await bar(page).getByRole('button', { name: 'Skip to end' }).click();
    await page.locator('.answer').waitFor();
    const focused = () => page.evaluate(() => document.activeElement.textContent);
    assert.equal(await focused(), 'Replay');
    await page.keyboard.press('Enter');
    await page.locator('.waiting:visible').waitFor();
    assert.equal(await focused(), 'Pause');
    await page.keyboard.press('Enter');
    await unchanged('鍵盤操作');
    await close();
    report.push('離開正在播放的頁面會暫停，回來後由使用者繼續；上傳與問答、不同的問答之間互不影響；可以只用鍵盤操作');

    async function skipAll(id) {
      await press(page, 'Replay');
      await skipToEnd(page, page.locator('.answer'));
      await compareRun(page, bundle.runs.find((r) => r.run.id === id));
    }
  }

  const importAll = async (page) => {
    await go(page, 'Sources');
    await finishUpload(page); // 還沒開始時也能直接跳到完成
    await amount(page, bundle.sources.length);
  };

  /** 冷啟動到可以操作的時間，以及全部檔案匯入後搜尋與排序的反應時間。量測時沒有其他頁面在執行。 */
  async function measure() {
    const { page, close } = await open();
    const ready = Number(await page.evaluate(() => document.documentElement.dataset.ready));
    assert.ok(ready < OPEN_LIMIT, `開啟後 ${ready} ms 才能操作`);
    await importAll(page);
    const times = await page.evaluate(async () => {
      const search = document.querySelector('.files-bar .search');
      const type = (text) => { search.value = text; search.dispatchEvent(new Event('input', { bubbles: true })); };
      const actions = [...[...document.querySelectorAll('.sort')].map((b) => [`sort ${b.dataset.sort}`, () => b.click()]), ['search a', () => type('a')], ['clear', () => type('')]];
      const found = [];
      for (const [name, run] of actions) {
        const start = performance.now();
        run();
        await new Promise((done) => { requestAnimationFrame(() => setTimeout(done)); });
        found.push([name, Math.round(performance.now() - start)]);
      }
      return found;
    });
    await close();
    assert.deepEqual(times.filter(([, ms]) => ms > REACT_LIMIT), [], '搜尋或排序太慢');
    report.push(`${(statSync(path).size / 1e6).toFixed(2)} MB，開啟後 ${ready} ms 可以操作；搜尋與排序最慢 ${Math.max(...times.map(([, ms]) => ms))} ms`);
  }

  /** 每個檔案都能開啟：單元數、畫面，以及只有預覽時的說明。 */
  async function openEveryFile() {
    const { page, close } = await open();
    await importAll(page);
    let slowest = 0;
    for (const source of bundle.sources) {
      const started = Date.now();
      await page.evaluate((id) => { location.hash = `#/sources/${encodeURIComponent(id)}`; }, source.id);
      await page.waitForFunction((name) => document.querySelector('.panel.on h2')?.textContent === name && document.querySelector('.panel.on .view-bar'), fileName(source.path));
      slowest = Math.max(slowest, Date.now() - started);
      const panel = page.locator('.panel.on');
      assert.equal(await panel.locator('.view-bar h3').innerText(), count(source.units, 'evidence unit'), source.path);
      assert.equal(await panel.getByText('Preview only in this demo').count(), source.preview ? 1 : 0, `${source.path} 的預覽標示`);
      assert.equal(await panel.getByText(EARLIER).count(), 0, `${source.path} 在 Sources 是目前的內容`);
      if (!source.preview) assert.equal(await panel.getByText(/not included in the demo/).count(), 0, `${source.path} 應該完整收錄`);
      await page.waitForFunction(() => [...document.images].every((img) => !img.checkVisibility() || img.complete));
      assert.equal(await page.evaluate(() => [...document.images].filter((img) => img.checkVisibility() && !img.naturalWidth).length), 0, `${source.path} 有壞掉的圖片`);
    }
    await close();
    report.push(`${bundle.sources.length} 個檔案都能開啟，單元數正確，只有預覽的檔案有標示，沒有壞掉的圖片；開啟最慢 ${slowest} ms`);
  }

  /** 每個 link 兩端的依據都能開啟；上傳以前沒有它的 link；從問答切到 Links 分頁也可以使用。 */
  async function linkViews() {
    if (!bundle.links.length) return;
    const { page, close } = await open();
    const tab = page.locator('.panel.on').getByRole('button', { name: /^Links/ });
    await openRun(page, first.run.id);
    // 選擇有 link 的引用；都沒有時，第一個引用的分頁會說明。
    const hasLinks = (id) => bundle.links.some(({ ends }) => ends.some((end) => end.source_id === sourceIdOf(id)));
    await page.locator('.citation').nth(Math.max(0, first.run.citations.findIndex(hasLinks))).click();
    await tab.click();
    await page.locator('.panel.on .links-pane > *').first().waitFor();
    await shoot(page, '20-answer-links');
    await page.keyboard.press('Escape');
    const related = page.locator('.related').first();
    if (await related.count()) {
      await related.locator('summary').click();
      await shoot(page, '21-related-files-listed');
      const item = related.locator('.related-file').first();
      const unit = await item.getAttribute('data-unit');
      await item.click();
      await page.locator(`.panel.on .units-list > .sel[data-unit="${unit}"]`).waitFor();
      await page.keyboard.press('Escape');
    }
    await go(page, 'Sources');
    await page.getByRole('group', { name: 'View of all files' }).getByRole('button', { name: 'Links' }).click();
    await page.locator('.library-links .graph-file').first().waitFor();
    const shown = async () => {
      await page.getByRole('group', { name: 'Show links as' }).getByRole('button', { name: 'List' }).click();
      return page.locator('.link-list.library > li').count();
    };
    const between = (sources) => { const ids = new Set(sources.map((s) => s.id)); return bundle.links.filter(({ type, ends }) => type !== 'same_day' && ends.every((end) => ids.has(end.source_id))).length; };
    const graph = () => page.getByRole('group', { name: 'Show links as' }).getByRole('button', { name: 'Graph' }).click();
    const wanted = [between(library), between(bundle.sources)];
    assert.equal(await shown(), wanted[0], '上傳以前的 link');
    await graph();
    await finishUpload(page);
    await page.waitForFunction((n) => Number(document.querySelector('.library-links .links-note').textContent.match(/^\d+/)[0]) === n, wanted[1]);
    await page.locator('.library-links').evaluate((node) => node.scrollIntoView());
    await shoot(page, '22-library-links');
    await page.locator('.library-links .graph-file').first().click();
    await page.locator('.panel.on .star').waitFor();
    await shoot(page, '23-file-links');
    assert.equal(await shown(), wanted[1]);
    await close();
    const result = await checkLinks(async () => {
      const opened = await open({ viewport: { width: 1440, height: 900 } });
      await importAll(opened.page);
      return opened;
    }, bundle.links, bundle.sources);
    report.push(`${result.links} 個 link、${result.files} 個檔案：清單的類型、理由與依據和 API 相同，開啟兩端的依據 ${result.ends} 次都正確；上傳以前只有 ${wanted[0]} 個（不含 same_day），匯入後 ${wanted[1]} 個`);
  }

  async function layout(width) {
    const { page, close } = await open({ viewport: { width, height: width === 1920 ? 1080 : 844 }, reducedMotion: 'reduce' });
    const visit = async (hash, ready, name) => {
      await page.evaluate((to) => { location.hash = `#/${to}`; }, hash);
      await page.locator(ready).first().waitFor();
      await shoot(page, `width-${width}-${name}`);
    };
    await visit('overview', '.about', 'overview');
    assert.deepEqual(await diagramProblems(page), [], `${width} px 的流程圖`);
    await page.locator('.how-section').evaluate((node) => node.scrollIntoView());
    await shoot(page, `width-${width}-how-it-works`);
    // 直向排列時比畫面高，所以另外截取完整的流程圖。
    await page.setViewportSize({ width, height: 2200 });
    await page.locator('.how-section').screenshot({ path: join(folder, `width-${width}-how-it-works-whole.png`) });
    await page.setViewportSize({ width, height: width === 1920 ? 1080 : 844 });
    await visit('methods', '.methods-table', 'methods');
    await visit('ask', '.dock .composer', 'ask');
    await visit(`runs/${first.run.id}`, '.answer', 'history');
    await playThenPause(page);
    await shoot(page, `width-${width}-paused`);
    await bar(page).getByLabel('Replay speed').selectOption('4');
    await press(page, 'Resume');
    await skipToEnd(page, page.locator('.answer'));
    await page.locator('.citation').first().click();
    await page.locator('.panel.on .units-list > li.sel').waitFor();
    await shoot(page, `width-${width}-answer-panel`);
    // 面板開啟時仍然可以用滑鼠控制重播。
    await press(page, 'Replay');
    await page.locator('.answer').waitFor({ state: 'detached' });
    await skipToEnd(page, page.locator('.answer'));
    await visit('sources', '.replay-intro', 'sources-before');
    await finishUpload(page);
    await visit('sources', '.uploads .stages', 'sources');
    await visit(`sources/${encodeURIComponent((uploaded[0] ?? bundle.sources[0]).id)}`, '.panel.on .units-list', 'panel');
    const linked = bundle.links.find(({ type }) => type !== 'same_day');
    if (linked) {
      await visit(`sources/${encodeURIComponent(linked.ends[0].source_id)}?tab=links`, '.panel.on .star', 'file-links');
      await visit('sources?view=links', '.library-links .graph-file, .library-links .link-list', 'library-links');
      await page.locator('.library-links').evaluate((node) => node.scrollIntoView());
      await shoot(page, `width-${width}-library-links`);
    }
    await visit('skill', '.command', 'skill');
    if (width >= 1200) await keepsNarrow(page, width);
    await close();
  }

  /** 面板預設是寬的；按 Narrow 後重新開啟 Demo，仍然是窄的。 */
  async function keepsNarrow(page, width) {
    const openFile = async () => {
      await page.evaluate((to) => { location.hash = to; }, `#/sources/${encodeURIComponent(library[0].id)}`);
      await page.locator('.panel.on .split').waitFor(); // 可能停在先前開啟的 Links，所以不等 Evidence 的清單
    };
    await openFile();
    await page.getByRole('button', { name: 'Narrow panel' }).click();
    await page.reload();
    await openFile();
    await page.getByRole('button', { name: 'Widen panel to compare side by side' }).waitFor();
    report.push(`${width} px：面板預設是寬的，按 Narrow 後重新載入仍是窄的`);
  }

  assert.deepEqual(chineseInDemo(html), [], '紀錄以外的原始碼或說明有中文');
  await measure();
  const half = Math.ceil(bundle.runs.length / 2);
  const [parts] = await Promise.all([
    Promise.all([bundle.runs.slice(0, half), bundle.runs.slice(half)].map(questions)),
    walk(), asking(), isolation(), openEveryFile(), ...[1920, 1440, 1024, 390].map(layout),
  ]);
  await linkViews();
  if (relatedRows) report.push(`read 步驟列出的相關檔案和紀錄相同，比對了 ${relatedRows} 個；之後才開啟的檔案標示「Listed as related」`);
  const total = (key) => parts.reduce((n, part) => n + part[key], 0);
  report.push(`History 一開始就有 ${bundle.runs.length} 個問答，不必上傳或按 Ask；${bundle.runs.length} 個問題都能重播，步驟、答案與引用和紀錄相同，點開 ${total('opened')} 個引用都正確`);
  report.push(meta.thinking ? `${total('notes')} 段思考文字的順序與內容和紀錄相同，都標示為未驗證，截斷的有標示` : '沒有收錄思考文字，畫面上也沒有思考的區塊');
  if (bundle.older) {
    assert.ok(olderRows > 0, '沒有比對到重新匯入以前的內容');
    report.push(`${bundle.older.runs.length} 個較早的問答顯示當時的證據並標示；比對了 ${olderRows} 次和目前檔案庫不同的搜尋結果`);
  }
  const refusals = bundle.runs.filter(({ run }) => run.status === 'insufficient').length;
  if (refusals) report.push(`${refusals} 題證據不足：清單與答案說明檔案中沒有答案，評分正確時標示為正確的結果`);
  report.push('1920、1440、1024、390 px 的每一頁沒有溢出、裁切或重疊；面板開啟時 Demo 列的控制沒有被蓋住，也不蓋住內容');
  assert.deepEqual(problems, { errors: [], external: [] }, '有 console 錯誤或外部請求');
  report.push('沒有中文介面：頁面上的中文只來自檔案原文、檔名、問題與答案');
  report.push('從 file:// 離線開啟：外部請求 0、console 錯誤 0');
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const browser = await launch();
  try {
    for (const line of await checkDemo(browser, ...process.argv.slice(2, 4))) console.log(`ok   ${line}`);
  } catch (error) {
    console.error(`FAIL ${error.message}`);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
