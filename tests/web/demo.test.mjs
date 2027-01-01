// Demo 網站：用虛構資料錄製、產生、和 API 比對，再從 file:// 離線操作。不使用模型。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { after, before, describe, mock as timers, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildDemo } from '../../tools/demo/build.mjs';
import { createShrinker, imageInfo, pool } from '../../tools/demo/images.mjs';
import { bundleModules, findLeaks, mediaOf, mediaTag, pickJobs, readEmbedded, usedAssets, withoutThinking } from '../../tools/demo/lib.mjs';
import { record } from '../../tools/demo/record.mjs';
import { createReplay } from '../../tools/demo/replay.js';
import { buildSkill } from '../../tools/demo/skill.mjs';
import { statusText } from '../../tools/demo/step-title.js';
import { privateTraces, verifyDemo } from '../../tools/demo/verify.mjs';
import { launch } from './browser.mjs';
import { checkDemo } from './demo-check.mjs';
import { buildFixture } from './fixtures/build.mjs';
import { post, startMock } from './mock-server.mjs';

const SITE = new URL('../../tools/demo/site.js', import.meta.url).pathname;
const PICTURE = join(buildFixture(), 'assets', 'src2panelimg.png');
const QUESTIONS = ['早上巡檢時，溫室溫度有沒有超過手冊上限？', '通風窗什麼時候打開？'];
const PRIVATE = '評分理由不能公開';
const failed = (checks) => checks.filter((c) => !c.ok).map((c) => c.label);
const CHANGED = { source: 'src1guide', unit: 'src1guide-4', again: 'Read again. ' };
const REFUSED = 'runhermes1'; // 證據不足的問答

/**
 * 檔案重新匯入以後的服務：問答 gone 已經不在，一個單元的內容和 service 不同；另外有 past 的證據不足的問答。
 * 沒有指定 gone 時內容都相同。
 */
async function laterService(service, past, gone) {
  const units = await (await fetch(`${service.url}/api/sources/${CHANGED.source}/units`)).json();
  const [start] = units.find((u) => u.id === CHANGED.unit).text.split('\n');
  const server = createServer(async (req, res) => {
    if (gone && req.url === `/api/runs/${gone}/export`) return res.writeHead(404).end('{}');
    const stop = new AbortController();
    res.on('close', () => stop.abort());
    const response = await fetch(`${req.url.includes(REFUSED) ? past.url : service.url}${req.url}`, { signal: stop.signal });
    res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') });
    if (gone && [`/api/sources/${CHANGED.source}/units`, `/api/sources/${CHANGED.source}/markdown`].includes(req.url)) return res.end((await response.text()).replaceAll(start, CHANGED.again + start));
    // 事件的連線不會自己結束，所以邊收邊送。
    return pipeline(Readable.fromWeb(response.body), res).catch(() => {});
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => { server.close(done); server.closeAllConnections(); }) };
}

let folder;
let mock;
let paths;
let first;
const services = [];
before(async () => {
  folder = mkdtempSync(join(tmpdir(), 'iw-demo-'));
  mock = await startMock({ speed: 20, history: false });
  const get = async (path) => (await fetch(`${mock.url}/api/${path}`)).json();
  const ended = async (path) => { while (['queued', 'running'].includes((await get(path)).status)) await sleep(20); };
  await ended(`jobs/${(await post(mock, 'ingest', {})).id}`);
  paths = { story: join(folder, 'story.json'), recording: join(folder, 'recording.json') };
  const story = { label: 'Private demo, not for redistribution', question: QUESTIONS[0], credits: ['Made-up files.'], limits: ['Two questions only.'] };
  writeFileSync(join(folder, 'single.json'), JSON.stringify(story));
  mkdirSync(join(folder, 'upload'));
  writeFileSync(join(folder, 'upload', 'shift-note.md'), '晚班檢查了灌溉管線，沒有發現漏水。');
  copyFileSync(PICTURE, join(folder, 'upload', 'valve.png'));
  mock.control.speed = 1; // 錄製的時間和真實情況相近，1× 重播時才有時間操作
  mock.control.uploads.push({}, { silent: true });
  first = { baseUrl: mock.url, out: paths.recording, folder: join(folder, 'upload'), files: ['x/shift-note.md', 'x/valve.png'], question: QUESTIONS[0], maxCalls: 100, log: () => {}, interval: 20 };
  const { run } = await record(first);
  const { id } = await post(mock, 'runs', { question: QUESTIONS[1] });
  await ended(`runs/${id}`);
  writeFileSync(paths.story, JSON.stringify({ ...story, runs: [run, id] }));
  const scored = (item, ...runs) => ({ item, runs: runs.map(([runId, correct]) => ({ run_id: runId, correct, judge_pred: PRIVATE })) });
  // 評分輸出可以分成多個檔案。
  paths.results = [
    [scored('1', [run, true], ['other1', true])],
    [scored('2', [id, false], ['other2', true], ['other3', false]), { ...scored('3', [REFUSED, true]), reviewed: true }],
  ].map((items, i) => {
    const path = join(folder, `results-${i}.json`);
    writeFileSync(path, JSON.stringify({ items }));
    return path;
  });
  const past = await startMock({ speed: 20 });
  services.push(past, await laterService(mock, past, run), await laterService(mock, past));
});
after(async () => {
  for (const service of [...services, mock]) await service?.close();
  if (folder) rmSync(folder, { recursive: true });
});

const build = (name, options) => buildDemo({ baseUrl: mock.url, ...paths, out: join(folder, `${name}.html`), cache: join(folder, 'previews'), ...options });
const verify = (path, options) => verifyDemo({ baseUrl: mock.url, path, ...paths, ...options });

// 每次檢查會同時開很多頁面並完整操作，主機忙碌時需要更多時間，所以時間上限比其他測試長。
const SLOW = { timeout: 240_000 };

describe('Demo 網站', { concurrency: 1, timeout: 4 * SLOW.timeout }, () => {
  let browser;
  before(async () => { browser = await launch(); });
  after(() => browser?.close());

  test('完整的操作流程和紀錄相同，兩個問題都能重播，還原後可以再做一次；重新匯入以前的問答顯示當時的證據', SLOW, async () => {
    const reimported = { baseUrl: services[1].url, earlierUrl: mock.url };
    await assert.rejects(build('x', { baseUrl: services[1].url }), /404/, '沒有較早的服務時不會產生');
    const { path, bundle } = await build('fictional', reimported);
    const textIn = ({ units }) => units.find((u) => u.id === CHANGED.unit).text;
    assert.deepEqual([bundle.older.runs, bundle.older.sources.map((s) => s.id)], [[bundle.runs[0].run.id], [CHANGED.source]]);
    assert.equal(textIn(bundle), CHANGED.again + textIn(bundle.older));
    assert.deepEqual([bundle.runs.length, bundle.uploads.length, bundle.jobs.length], [2, 2, 3]);
    assert.ok(bundle.sources.some((s) => s.preview) && bundle.sources.some((s) => !s.preview));
    const [checks, report] = await Promise.all([verify(path, reimported), checkDemo(browser, path)]);
    assert.deepEqual(failed(checks), []);
    assert.match(report.join('\n'), /1 個較早的問答顯示當時的證據並標示；比對了 [1-9]/);
    assert.equal(bundle.links.length, 4);
    assert.match(report.join('\n'), /4 個 link、5 個檔案.*開啟兩端的依據 8 次/);
    assert.match(report.join('\n'), /read 步驟列出的相關檔案和紀錄相同，比對了 [1-9]/);
    assert.equal(bundle.jobs.some(({ events }) => events.some((e) => e.type === 'links.finished')), false, 'link 可能在很久以後才建立，不是匯入的一部分');
    // 把當時的內容換成目前的內容時，比對會發現。
    const swapped = join(folder, 'swapped.html');
    writeFileSync(swapped, readFileSync(path, 'utf8').replace(JSON.stringify(bundle.older), () => JSON.stringify({ ...bundle.older, units: bundle.units.filter((u) => u.source_id === CHANGED.source) })));
    assert.match(failed(await verify(swapped, reimported)).join('\n'), /較早的問答/);
    assert.match(report.join('\n'), /History 一開始就有 2 個問答.*2 個問題都能重播[\s\S]*[1-9]\d* 段思考文字/);
    assert.deepEqual(Object.values(bundle.checks), [{ correct: 2, total: 2, this_run: true }, { correct: 1, total: 3, this_run: false }]);
    assert.equal(readFileSync(path, 'utf8').includes(PRIVATE), false);
  });

  test('關閉思考文字時完全不內嵌；只有一個問題、沒有驗收結果', SLOW, async () => {
    const single = { story: join(folder, 'single.json'), results: undefined };
    const { path, bundle } = await build('no-thinking', { ...single, thinking: false });
    assert.equal(bundle.runs.length, 1);
    assert.equal(bundle.runs[0].events.some((e) => 'thinking' in e.payload || 'thinking_truncated' in e.payload), false);
    const report = await checkDemo(browser, path);
    assert.match(report.join('\n'), /沒有收錄思考文字/);
    assert.deepEqual(failed(await verify(path, { ...single, thinking: false })), []);
    // 預設的版本有思考文字；用關閉的標準檢查時必須被發現，反過來也一樣。
    const kept = await build('one-thinking', single);
    assert.ok(kept.bundle.runs[0].events.some((e) => e.payload.thinking_truncated), '測試資料要有截斷的思考文字');
    assert.match(failed(await verify(kept.path, { ...single, thinking: false })).join('\n'), /沒有原始思考文字.*但出現/);
    assert.match(failed(await verify(path, single)).join('\n'), /思考文字的順序與內容/);
  });

  test('公開版：完整收錄、沒有思考文字、證據不足標示為正確的結果，而且能發現私人版的內容', SLOW, async () => {
    const baseUrl = services[2].url;
    const write = (name, value) => { writeFileSync(join(folder, name), JSON.stringify(value)); return join(folder, name); };
    const { runs: [run, other] } = JSON.parse(readFileSync(paths.story, 'utf8'));
    const shared = { public: true, label: 'Fictional sample data', description: 'Made-up files & "two" questions.', repo: 'https://example.com/repo', credits: ['Made-up files.'] };
    const story = write('public.json', { ...shared, runs: [run, other, REFUSED], unchecked: [other] });
    await assert.rejects(build('x', { baseUrl, story, thinking: true }), /公開版不能收錄思考文字/);
    await assert.rejects(build('x', { baseUrl, story: write('no-label.json', { ...shared, label: undefined, runs: [run] }) }), /label/);
    const { path, bundle } = await build('public', { baseUrl, story });
    assert.equal(bundle.sources.some((s) => s.preview), false);
    assert.deepEqual(bundle.checks, { [run]: { correct: 2, total: 2, this_run: true }, [REFUSED]: { correct: 1, total: 1, this_run: true, reviewed: true } }, '還沒有評分的問答不標示；專案審查的另外標示');
    assert.equal(bundle.runs.some(({ events }) => events.some((e) => 'thinking' in e.payload)), false);
    assert.match(readFileSync(path, 'utf8'), /<meta name="description" content="Made-up files &amp; &quot;two&quot; questions\.">/);
    const [checks, report] = await Promise.all([verify(path, { baseUrl, story }), checkDemo(browser, path)]);
    assert.deepEqual(failed(checks), []);
    assert.match(report.join('\n'), /沒有收錄思考文字[\s\S]*1 題證據不足/);

    // 兩個版本的資料相同時，每一種私人內容都必須被發現；只有資料不同時才沒有。
    const secret = await build('private', { baseUrl, story: write('private.json', { ...shared, public: undefined, runs: [run] }) });
    const html = readFileSync(path, 'utf8');
    const found = privateTraces(html, { stories: [{ question: QUESTIONS[0], runs: [run] }], never: ['GREENHOUSE-guide'], privateHtml: readFileSync(secret.path, 'utf8') });
    assert.deepEqual(found.filter((f) => !f.found.length).map((f) => f.label), ['思考文字的片段'], '公開版沒有思考文字，其他都相同');
    assert.match(failed(await verify(path, { baseUrl, story, privatePath: secret.path })).join('\n'), /沒有私人版的內容，檔名與路徑.*但出現/);
    assert.deepEqual(privateTraces(html, { stories: [{ question: 'Another question?', runs: ['otherrun'] }], never: ['somebody'] }).flatMap((f) => f.found), []);
  });

  test('比對會發現改過的時間、多出來的檔案與單元、換掉的圖片和內部網址', async () => {
    const { path, bundle } = await build('tampered');
    const html = readFileSync(path, 'utf8');
    const labelsOf = async (text) => {
      writeFileSync(path, text);
      return failed(await verify(path)).join('\n');
    };
    const event = bundle.runs[0].events.at(-1);
    assert.match(await labelsOf(html.replaceAll(event.ts, '2020-01-01T00:00:00.000Z')), /個事件（/);
    assert.match(await labelsOf(html.replace('"sources":[', '"sources":[{"id":"extra","path":"private.pdf"},')), /檔案的資訊與匯入數字/);
    assert.match(await labelsOf(html.replace('"units":[', '"units":[{"id":"extra-1","source_id":"extra","text":"x"},')), /證據單元和 API 相同/);
    assert.match(await labelsOf(html.replace('"links":[{', '"links":[{"extra":1,')), /個 link 的類型、理由/);
    const extra = mediaTag('asset', 'extra', { type: 'image/png', bytes: Buffer.from('x') });
    assert.match(await labelsOf(html.replace('</body>', () => `${extra}</body>`)), /圖片 .*和清單完全相同/);
    assert.match(await labelsOf(html.replace('</body>', '<p>http://127.0.0.1:1/</p></body>')), /內部網址.*但出現/);
  });

  test('錄製沒有完成，或故事和錄製不符時不會產生', async () => {
    const write = (name, value) => {
      const path = join(folder, name);
      writeFileSync(path, JSON.stringify(value));
      return path;
    };
    const recording = JSON.parse(readFileSync(paths.recording, 'utf8'));
    await assert.rejects(build('x', { recording: write('unfinished.json', { ...recording, run: null }) }), /錄製沒有完成/);
    await assert.rejects(build('x', { recording: write('unknown.json', { ...recording, uploads: [{ name: 'a.pdf', size: 1, ms: 1, job: 'nojob' }] }) }), /找不到上傳的檔案/);
    await assert.rejects(build('x', { story: write('question.json', { label: 'x', question: '另一個問題' }) }), /問題不同/);
    await assert.rejects(build('x', { story: write('leak.json', { label: 'x', limits: [`看 ${mock.url}`] }) }), /不能公開的文字/);
    await assert.rejects(build('x', { results: write('missing.json', { items: [] }) }), /評分結果沒有這次問答/);
    assert.equal(existsSync(join(folder, 'x.html')), false);
  });

  test('只能錄製一次；已經有上傳或問答時停止', async () => {
    await assert.rejects(record(first), /已經有錄製的結果/);
    await assert.rejects(record({ ...first, out: join(folder, 'second.json') }), /已經有上傳的檔案或問答/);
    assert.equal(existsSync(join(folder, 'second.json')), false);
  });
});

test('重播的時間是紀錄的時間；速度、縮短等待、暫停與跳到完成都不改變紀錄', () => {
  timers.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  const now = timers.method(performance, 'now', () => clock);
  const pass = (ms) => { for (let i = 0; i < ms; i += 10) { clock += 10; timers.timers.tick(10); } };
  try {
    const done = [];
    const settings = { speed: 1, shorten: true };
    const replay = createReplay([0, 100, 60_100, 60_200].map((ts) => ({ ts, run: () => done.push(ts) })), { settings });
    replay.play();
    pass(120);
    assert.deepEqual(done, [0, 100]);
    pass(800); // 60 秒的等待縮短成 1.6 秒，所以大約過了一半
    assert.ok(replay.now() > 25_000 && replay.now() < 35_000, `${replay.now()}`);
    replay.pause();
    const paused = replay.now();
    pass(5000);
    assert.deepEqual([replay.now(), done.length], [paused, 2]);
    replay.play();
    replay.set({ speed: 4, shorten: false }); // 剩下大約 30 秒，4 倍速約 7.5 秒
    assert.ok(Math.abs(replay.now() - paused) < 50);
    pass(5000);
    assert.equal(done.length, 2);
    pass(4000);
    assert.deepEqual([done, replay.ended, replay.now()], [[0, 100, 60_100, 60_200], true, 60_200]);

    // 每次更新畫面都花 60 毫秒，播放時間仍然和紀錄相同。
    let last = null;
    const begun = clock;
    const slow = createReplay(Array.from({ length: 50 }, (_, i) => ({ ts: i * 100, run: () => { clock += 60; last = clock; } })), { settings: { speed: 1, shorten: false } });
    slow.play();
    pass(8000);
    assert.ok(Math.abs(last - begun - 4900) < 150, `${last - begun}`);

    const skipped = [];
    let ends = 0;
    const other = createReplay([0, 9000, 9000].map((ts, i) => ({ ts, run: () => skipped.push(i) })), { settings, onEnd: () => { ends += 1; } });
    other.play();
    other.finish();
    other.finish();
    pass(20_000);
    assert.deepEqual([skipped, ends, other.now()], [[0, 1, 2], 1, 9000]);
  } finally {
    now.mock.restore();
    timers.timers.reset();
  }
});

test('步驟的狀態只由工具事件與單元的位置決定', () => {
  const step = (tool, args = {}) => ({ tool, args });
  const unit = (kind, locator) => ({ kind, locator });
  assert.equal(statusText(step('search', { query: 'x' })), 'Searching the library');
  assert.equal(statusText(step('read'), unit('text', { page: 7 })), 'Reading page 7');
  assert.equal(statusText(step('view'), unit('frame', { t_start: 9.2 })), 'Looking at the frame at 0:09');
  assert.equal(statusText(step('view', { region: [0, 0, 1, 1] }), unit('image', {})), 'Zooming in on the picture');
  assert.equal(statusText(step('read'), unit('transcript', { t_start: 0 })), 'Reading the transcript at 0:00');
  assert.equal(statusText(step('view')), 'Looking at an evidence unit');
  assert.equal(statusText(step('submit', { citations: ['a'] })), 'Submitting the answer with 1 citation');
  assert.equal(statusText(step('submit', { status: 'insufficient', citations: [] })), 'Reporting that the evidence is not enough');
  assert.equal(statusText(step('other')), 'other');
});

test('Skill 頁的內容由 README 與 SKILL.md 產生；文件改變而說明沒有更新時會失敗', () => {
  const root = new URL('../../', import.meta.url).pathname;
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const source = readFileSync(join(root, 'skills/infoweaver/SKILL.md'), 'utf8');
  const skill = buildSkill();
  assert.equal(skill.source, source);
  assert.deepEqual(skill.agents.map((a) => a.name), ['Codex CLI', 'Claude Code', 'Hermes CLI']);
  for (const { commands } of skill.agents) for (const { command } of commands) for (const line of command.split('\n')) assert.ok(readme.includes(line), line);
  assert.throws(() => buildSkill({ readme: readme.replaceAll('| Tested |', '| Not tested |') }), /./);
  assert.throws(() => buildSkill({ skill: source.replaceAll('`submit`', '`hand_in`') }), /hand_in/);
});

test('思考文字整個移除，其他事件不變', () => {
  const events = [
    { type: 'model.called', payload: { model: 'm', thinking: '想法', thinking_truncated: true } },
    { type: 'tool.called', payload: { tool: 'search', args: { thinking: '查詢' } } },
  ];
  assert.deepEqual(withoutThinking(events), [{ type: 'model.called', payload: { model: 'm' } }, events[1]]);
  assert.equal(events[0].payload.thinking, '想法');
});

test('只收錄上傳的匯入與在它們之前完成的匯入；引用與看過的畫面要清晰', () => {
  const job = (id, day, status = 'finished') => ({ id, status, created_at: `2026-01-0${day}` });
  const jobs = [job('later', 4), job('mine', 3), job('library', 1), job('broken', 2, 'failed')];
  assert.deepEqual(pickJobs(jobs, [{ job: 'mine' }]).map((j) => j.id), ['mine', 'library']);
  const units = [{ id: 'a-1', asset_id: 'page' }, { id: 'b-1', asset_id: 'frame' }, { id: 'c-1', asset_id: 'other' }];
  const returned = (tool, ids) => ({ type: 'tool.returned', payload: { tool, asset_ids: ids } });
  assert.deepEqual([...usedAssets([{ run: { citations: ['a-1'] }, events: [returned('view', ['frame']), returned('search', ['other'])] }], units)], ['page', 'frame']);
});

test('預覽圖會縮小並保留比例，結果存在快取；依序處理時保留順序', async () => {
  const cache = mkdtempSync(join(tmpdir(), 'iw-previews-'));
  try {
    const draw = (name, pattern) => {
      const path = join(cache, name);
      assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', pattern, '-frames:v', '1', path]).status, 0);
      return readFileSync(path);
    };
    const bytes = draw('opaque.png', 'testsrc=s=640x480,format=rgb24,noise=alls=40');
    const { width, height, alpha } = imageInfo(bytes);
    assert.deepEqual([width, height, alpha], [640, 480, false]);
    const shrink = createShrinker(cache);
    const small = await shrink('a', async () => bytes, { side: 200, crf: 45 });
    assert.deepEqual([small.type, small.width, small.height], ['image/avif', width, height]);
    assert.ok(small.bytes.length < bytes.length);
    const cached = () => assert.fail('已經有快取，不應該再讀取原圖');
    assert.deepEqual(await shrink('a', cached, { side: 200, crf: 45 }), small);
    await assert.rejects(shrink('b', cached, { side: 200, crf: 45 }), /不應該再讀取/);
    // 透明的圖片縮小後仍然透明，不會出現其他底色。
    const picture = draw('clear.png', 'testsrc=s=640x480,format=rgba,colorchannelmixer=aa=0');
    const transparent = await shrink('c', async () => picture, { side: 100, crf: 45 });
    assert.equal(transparent.type, 'image/webp');
    const clear = join(cache, 'clear.webp');
    writeFileSync(clear, transparent.bytes);
    const { stdout } = spawnSync('ffmpeg', ['-v', 'error', '-i', clear, '-vf', 'alphaextract', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1']);
    assert.ok(stdout.length > 0 && stdout.every((value) => value < 8), '透明度不見了');
    assert.throws(() => imageInfo(Buffer.from('not a picture')), /寬高/);
    assert.deepEqual(await pool([30, 10, 20], 2, async (ms) => { await sleep(ms); return ms; }), [30, 10, 20]);
  } finally {
    rmSync(cache, { recursive: true });
  }
});

test('合併的程式碼沒有 import，不支援的寫法會失敗', () => {
  const code = bundleModules(SITE);
  assert.doesNotMatch(code, /^\s*(import|export)\b/m);
  assert.doesNotThrow(() => new Function(code));
  const path = join(tmpdir(), `iw-demo-${process.pid}.js`);
  try {
    writeFileSync(path, "import x from './x.js';\n");
    assert.throws(() => bundleModules(path), /不支援/);
  } finally {
    rmSync(path, { force: true });
  }
});

test('掃描金鑰、個人路徑與內部網址，不誤判一般文字與圖片', () => {
  const samples = [`sk-${'a1'.repeat(12)}`, `/${'home'}/someone/notes`, 'http://localhost:8080/api', '192.168.1.20', `API_KEY="${'x'.repeat(12)}"`, `Bearer ${'t'.repeat(20)}`];
  for (const sample of samples) assert.equal(findLeaks(`文字 ${sample} 文字`).length > 0, true, sample);
  assert.deepEqual(findLeaks('版本 10.2.1，tokens: 12，詳見 https://example.com/home/page'), []);
  // 只有完全相同的內容可以例外。
  assert.deepEqual(findLeaks('"http://localhost:8080/mcp"', [], ['"http://localhost:8080/mcp"']), []);
  assert.equal(findLeaks('"http://localhost:8080/other"', [], ['"http://localhost:8080/mcp"']).length, 1);
  const tag = mediaTag('asset', 'a1', { type: 'image/png', bytes: Buffer.from('x') });
  assert.deepEqual(mediaOf(tag).map(({ kind, id, type }) => [kind, id, type]), [['asset', 'a1', 'image/png']]);
  assert.deepEqual(readEmbedded('<script type="application/json" id="a">{"x":"\\u003c/script>"}</script>', 'a'), { x: '</script>' });
});
