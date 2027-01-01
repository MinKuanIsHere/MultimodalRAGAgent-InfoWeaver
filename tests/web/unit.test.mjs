// 純函式與資料模組，不需要瀏覽器。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createEmbeddedData, createLiveData } from '../../infoweaver/web/js/data.js';
import { clock, count, duration, elapsed, family, locatorLabel, millis, plainText, printable, sourceIdOf } from '../../infoweaver/web/js/format.js';
import { parseInline, parseMarkdown } from '../../infoweaver/web/js/markdown.js';
import { jobModel, replayDelay, replayStops, runModel } from '../../infoweaver/web/js/timeline.js';
import { createUpdates, isActive, isOverdue } from '../../infoweaver/web/js/updates.js';
import { chineseText } from './chinese-text.mjs';
import { refusal } from '../../infoweaver/web/js/uploads.js';
import { answeredScript, failedScript, jobScript } from './fixtures/content.mjs';

const WEB = new URL('../../infoweaver/web/', import.meta.url).pathname;
const withSeq = (script) => script.map((e, i) => ({ ...e, seq: i + 1, ts: new Date(1e12 + i * 1000).toISOString() }));
const RUN = { id: 'r1', question: 'q', agent: 'codex' };

test('locator 轉成可讀的位置', () => {
  assert.equal(locatorLabel({ page: 3, region: [1, 2, 3, 4] }), 'Page 3 · Marked region');
  assert.equal(locatorLabel({ t_start: 0, t_end: 6 }), '00:00–00:06');
  assert.equal(locatorLabel({ heading: '早班' }), '“早班”');
  assert.equal(locatorLabel(undefined), 'Whole file');
  assert.equal(clock(3725), '1:02:05');
});

test('時間接受 ISO、epoch 秒與毫秒', () => {
  const expected = Date.parse('2026-01-02T03:04:05Z');
  for (const value of ['2026-01-02T03:04:05Z', expected, expected / 1000]) assert.equal(millis(value), expected);
  assert.equal(millis(null), null);
  assert.equal(millis('not a date'), null);
});

test('檔案類型、摘要與來源 id', () => {
  assert.deepEqual(['application/pdf', 'image/png', 'video/mp4', 'text/csv', 'application/json', 'application/zip', null].map((t) => family(t).id),
    ['pdf', 'image', 'video', 'text', 'text', 'other', 'other']);
  assert.equal(plainText('| a | b |\n|---|---|\n| 1 | **2** |'), 'a b 1 2');
  assert.equal(plainText('a\u0081b\u0000 c'), 'ab c');
  assert.equal(printable('一\u0081\t二\n\u007fé'), '一\t二\né');
  assert.equal(sourceIdOf('abc123-42'), 'abc123');
});

test('Markdown 只解析安全子集，HTML 保留為文字', () => {
  const [paragraph] = parseMarkdown('<script>alert(1)</script>');
  assert.deepEqual(paragraph, { type: 'paragraph', lines: ['<script>alert(1)</script>'] });
  assert.deepEqual(parseInline('<b>x</b>'), [{ type: 'text', text: '<b>x</b>' }]);
  assert.deepEqual(parseInline('[a](javascript:alert)')[0], { type: 'link', text: 'a', url: 'javascript:alert' });
  assert.deepEqual(parseMarkdown('# T\n\n- a\n- b\n\n3. c\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n```\n<i>\n```').map((b) => b.type),
    ['heading', 'list', 'list', 'table', 'code']);
});

test('不完整的 Markdown 也會結束解析', () => {
  for (const text of ['```\n沒有結尾', '|', '| a |', '**', '>', '1.', '#', '- ', '| a |\n| b |', null, undefined]) assert.ok(Array.isArray(parseMarkdown(text)));
});

test('run 事件逐步累積成步驟，完成前沒有答案', () => {
  const events = withSeq(answeredScript(RUN));
  const partial = runModel(events.slice(0, 6), RUN);
  assert.equal(partial.finished, false);
  assert.equal(partial.run.answer, null);
  const full = runModel(events, RUN);
  assert.equal(full.toolCalls, 8);
  assert.equal(full.run.citations.length, 3);
  assert.deepEqual(full.tokens, { input: 6300, output: 420 });
});

test('被退回的提交沒有 error，仍會標示，並列出還沒看過的引用', () => {
  const steps = runModel(withSeq(answeredScript(RUN)), RUN).steps.filter((s) => s.tool === 'submit');
  assert.deepEqual(steps.map((s) => s.rejected), [['src3round-3'], undefined]);
  assert.equal(steps[0].result.error, null);
  const event = (type, payload, i) => ({ seq: i + 1, type, payload: { call_id: 'c1', tool: 'submit', ...payload } });
  const called = event('tool.called', { args: { answer: '只寫在答案裡 [abc-1]', citations: 'abc' } }, 0);
  // 英文是目前的格式，中文是舊紀錄。
  for (const summary of ['Rejected 1 citation', 'Rejected 12 citations', '退回 1 個引用']) {
    assert.deepEqual(runModel([called, event('tool.returned', { summary, error: null }, 1)]).steps[0].rejected, ['abc-1'], summary);
  }
  for (const summary of ['Accepted 3 citations', '接受 3 個引用', 'Failed', 'The agent was Rejected 1 citation']) {
    assert.equal(runModel([called, event('tool.returned', { summary, error: null }, 1)]).steps[0].rejected, undefined, summary);
  }
  assert.equal(runModel([called, { seq: 2, type: 'run.finished', payload: { status: 'failed' } }]).steps[0].abandoned, true);
});

test('失敗的 run 帶有原因', () => {
  assert.match(runModel(withSeq(failedScript(RUN)), RUN).error, /ReadTimeout/);
  assert.match(runModel([{ seq: 1, type: 'run.finished', payload: { status: 'failed' } }]).error, /no reason was recorded/);
});

test('失敗原因放在 answer 時，顯示成錯誤而不是答案', () => {
  const { error } = runModel([{ seq: 1, type: 'run.finished', payload: { status: 'failed', answer: 'TimeoutError: 模型沒有回應' } }]);
  assert.equal(error, 'TimeoutError: 模型沒有回應');
});

test('單元註解顯示成說明文字', () => {
  assert.deepEqual(parseMarkdown('<!-- s1-1 {"page":1} -->\n內容'), [
    { type: 'note', text: 's1-1 {"page":1}' }, { type: 'paragraph', lines: ['內容'] },
  ]);
});

test('job 事件整理成各檔案的階段，done 與 failed 分開計算', () => {
  const script = withSeq(jobScript({ id: 'j1', total: 6 }));
  const running = jobModel(script.slice(0, -1));
  assert.deepEqual([running.job.done, running.job.failed, running.finished], [5, 1, false]);
  const model = jobModel(script);
  assert.equal(model.finished, true);
  assert.deepEqual([model.job.done, model.job.failed], [5, 1]);
  assert.deepEqual(model.files.map((f) => f.status), ['indexed', 'indexed', 'indexed', 'indexed', 'partial', 'failed']);
  assert.deepEqual(Object.keys(model.files.at(-1).stages), ['parse']);
});

/** 服務重新啟動時中斷，之後又重新執行並成功的匯入。 */
function rerunScript() {
  const error = 'Interrupted by a service restart.';
  const job = { id: 'j1', total: 2 };
  const finish = (id, status, reason = null) => ({ type: 'source.finished', payload: { source_id: id, status, units: reason ? 0 : 3, assets: 0, error: reason } });
  const stage = (id, name) => ({ type: 'source.stage', payload: { source_id: id, stage: name, ms: 5 } });
  return withSeq([
    { type: 'job.started', payload: { ...job, status: 'running', done: 0, failed: 0 } },
    { type: 'source.started', payload: { source_id: 'a', path: 'a.md' } }, stage('a', 'parse'), stage('a', 'describe'),
    finish('a', 'failed', error), finish('b', 'failed', error),
    { type: 'job.finished', payload: { ...job, status: 'failed', done: 0, failed: 2 } },
    { type: 'job.started', payload: { ...job, status: 'running', done: 0, failed: 2 } },
    { type: 'source.started', payload: { source_id: 'a', path: 'a.md' } }, stage('a', 'parse'), finish('a', 'indexed'),
    { type: 'source.started', payload: { source_id: 'b', path: 'b.md' } }, stage('b', 'parse'), finish('b', 'indexed'),
    { type: 'job.finished', payload: { ...job, status: 'finished', done: 2, failed: 0 } },
  ]);
}

test('匯入重新執行時，不保留上次的失敗原因、階段與數量', () => {
  const script = rerunScript();
  const stopped = jobModel(script.slice(0, 7));
  assert.deepEqual([stopped.finished, stopped.job.status, stopped.job.failed], [true, 'failed', 2]);
  const restarted = jobModel(script.slice(0, 8));
  assert.deepEqual([restarted.finished, restarted.job.status, restarted.job.done, restarted.job.failed, restarted.job.total, restarted.files], [false, 'running', 0, 0, 2, []]);
  const halfway = jobModel(script.slice(0, 11));
  assert.deepEqual([halfway.job.done, halfway.job.failed, halfway.files.map((f) => f.error)], [1, 0, [null]]);
  assert.deepEqual(Object.keys(halfway.files[0].stages), ['parse']);
  const done = jobModel(script);
  assert.deepEqual([done.finished, done.job.status, done.job.done, done.job.failed], [true, 'finished', 2, 0]);
  assert.deepEqual(done.files.map((f) => [f.path, f.status, f.error]), [['a.md', 'indexed', null], ['b.md', 'indexed', null]]);
});

/** 假的資料來源與頁面，記錄每次讀取。 */
function pollingFixture(mode = 'live') {
  const calls = [];
  const lists = { listRuns: [], listJobs: [], listSources: [] };
  const data = { mode };
  for (const name of Object.keys(lists)) {
    data[name] = async () => {
      calls.push(name);
      if (lists.error) throw new Error('連線中斷');
      return lists[name];
    };
  }
  const page = Object.assign(new EventTarget(), { hidden: false });
  const setHidden = (hidden) => { page.hidden = hidden; page.dispatchEvent(new Event('visibilitychange')); };
  return { calls, lists, setHidden, updates: createUpdates(data, { interval: 10, page }) };
}
const until = async (check) => {
  const limit = Date.now() + 2000;
  while (!check()) {
    assert.ok(Date.now() < limit, '等待逾時');
    await sleep(5);
  }
};

test('輪詢只在內容改變時通知，匯入改變時才重新讀取檔案', async () => {
  const { calls, lists, setHidden, updates } = pollingFixture();
  const seen = [];
  updates.watch({ onChange: (state) => seen.push(state.runs.length) });
  await updates.load();
  await until(() => calls.filter((name) => name === 'listRuns').length >= 4);
  assert.deepEqual([seen, calls.filter((name) => name === 'listSources').length], [[0], 1]);
  lists.listRuns = [{ id: 'r1', status: 'running', started_at: new Date().toISOString() }];
  await until(() => seen.length === 2);
  assert.equal(calls.filter((name) => name === 'listSources').length, 1);
  lists.listJobs = [{ id: 'j1' }];
  await until(() => seen.length === 3);
  assert.equal(calls.filter((name) => name === 'listSources').length, 2);
  setHidden(true);
});

test('頁面在背景時停止輪詢，回到前景立即更新', async () => {
  const { calls, setHidden, updates } = pollingFixture();
  await updates.load();
  setHidden(true);
  await sleep(30); // 讓已經送出的讀取結束
  const before = calls.length;
  await sleep(60);
  assert.equal(calls.length, before);
  setHidden(false);
  await until(() => calls.length > before);
  setHidden(true);
});

test('內嵌資料不輪詢；讀取失敗會通知並自動恢復', async () => {
  const embedded = pollingFixture('embedded');
  await embedded.updates.load();
  await sleep(60);
  assert.equal(embedded.calls.length, 3);

  const { lists, setHidden, updates } = pollingFixture();
  const status = [];
  updates.watch({ onStatus: (online) => status.push(online) });
  await updates.load();
  lists.error = true;
  await until(() => status.length === 1);
  await sleep(40);
  delete lists.error;
  await until(() => status.length === 2);
  assert.deepEqual(status, [false, true]);
  setHidden(true);
});

test('太久沒有結束的問答不再當成執行中', () => {
  const run = (minutes, status = 'running') => ({ status, started_at: new Date(Date.now() - minutes * 60000).toISOString() });
  assert.deepEqual([run(1), run(31), run(31, 'failed')].map((r) => [isActive(r), isOverdue(r)]), [[true, false], [false, true], [false, false]]);
  assert.deepEqual([5, 125, 3780].map(elapsed), ['5 s', '2 min 5 s', '1 h 3 min']);
  assert.equal(duration(119_700), '2 min 0 s');
  assert.deepEqual([count(1, 'file'), count(1298, 'unit')], ['1 file', '1,298 units']);
});

test('上傳前檢查格式與大小', () => {
  const limits = { max_bytes: 2048, suffixes: ['.md', '.png'] };
  const check = (name, size) => refusal({ name, size }, limits);
  assert.equal(check('A.MD', 2048), null);
  assert.match(check('a.exe', 1), /Files of type \.exe are not supported/);
  assert.match(check('README', 1), /no extension/);
  assert.match(check('a.md', 2049), /larger than the 2 KB limit/);
  assert.match(check('a.md', 0), /empty/);
});

test('重播間隔有上下限', () => {
  const at = (s) => ({ ts: new Date(1e12 + s * 1000).toISOString() });
  assert.equal(replayDelay(at(0), at(60)), 1600);
  assert.equal(replayDelay(at(0), at(0), 2), 125);
});

test('上一步與下一步停在有結果的事件', () => {
  const events = ['run.started', 'tool.called', 'model.called', 'tool.returned', 'tool.called', 'tool.returned', 'run.finished'].map((type) => ({ type, payload: {} }));
  assert.deepEqual(replayStops(events), [4, 7]);
  assert.deepEqual(replayStops([{ type: 'model.called', payload: { error: 'x' } }, { type: 'run.finished', payload: {} }]), [2]);
});

class FakeEventSource {
  static CLOSED = 2;
  static all = [];
  readyState = 1;
  listeners = {};
  constructor(url) { this.url = url; FakeEventSource.all.push(this); }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  close() { this.readyState = 2; }
}

test('SSE：略過重複事件、支援具名事件、結束後關閉', () => {
  const seen = [];
  createLiveData({ fetch: () => {}, EventSource: FakeEventSource }).subscribe('run:r1', { onEvent: (e) => seen.push([e.seq, e.type]) });
  const source = FakeEventSource.all.at(-1);
  assert.equal(source.url, '/api/events?stream=run%3Ar1');
  const send = (event) => source.onmessage({ type: 'message', data: JSON.stringify(event) });
  send({ seq: 5, type: 'run.started', payload: {} });
  send({ seq: 5, type: 'run.started', payload: {} });
  source.listeners['tool.called']({ type: 'tool.called', lastEventId: '6', data: '{"call_id":"c1"}' });
  source.onmessage({ type: 'message', data: '不是 JSON' });
  send({ seq: 7, type: 'run.finished', payload: {} });
  assert.deepEqual(seen, [[5, 'run.started'], [6, 'tool.called'], [7, 'run.finished']]);
  assert.equal(source.readyState, 2);
});

/** 訂閱一個匯入。record 是 GET /api/jobs/{id} 的內容，null 表示服務無法連線。 */
function jobStream(record) {
  const state = { record, checks: 0, seen: [], statuses: [] };
  const fetch = async () => {
    state.checks += 1;
    if (!state.record) throw new TypeError('x');
    return new Response(JSON.stringify(state.record));
  };
  const stop = createLiveData({ fetch, EventSource: FakeEventSource, settle: 10 })
    .subscribe('job:j1', { onEvent: (e) => state.seen.push(e.seq), onStatus: (status) => state.statuses.push(status) });
  const source = FakeEventSource.all.at(-1);
  return { state, stop, source, send: (events) => events.forEach((e) => source.onmessage({ type: 'message', data: JSON.stringify(e) })), closed: () => source.readyState === 2 };
}

test('SSE：匯入中斷後又重新執行，會讀到最後的結果才關閉', async () => {
  const script = rerunScript();
  const { state, send, closed } = jobStream(script.at(-1).payload);
  send(script);
  assert.equal(state.seen.length, script.length, '第一個 job.finished 之後的事件也要收到');
  assert.equal(closed(), false);
  await sleep(40);
  assert.equal(closed(), true);
  assert.deepEqual([state.checks, state.statuses.at(-1)], [1, 'closed']);
});

test('SSE：匯入結束後才建立的 link 事件，不論早晚都不會讓連線停在進行中', async () => {
  const script = rerunScript();
  const last = script.at(-1);
  const linked = { seq: last.seq + 1, type: 'links.finished', payload: { files: 2, links: 1, ms: 5, error: null } };
  const { state, send, closed } = jobStream(last.payload);
  send([...script, linked]);
  assert.equal(state.seen.length, script.length + 1);
  await sleep(40);
  assert.equal(closed(), true);
  assert.deepEqual([state.checks, state.statuses.at(-1)], [1, 'closed']);
});

test('SSE：匯入正在重新執行時保持連線，結束後關閉', async () => {
  const script = rerunScript();
  const { state, send, closed } = jobStream({ ...script[7].payload });
  send(script.slice(0, 7)); // job.started 還沒送達
  await sleep(40);
  assert.equal(closed(), false);
  send(script.slice(7));
  state.record = script.at(-1).payload;
  await sleep(60);
  assert.deepEqual([closed(), state.seen.length], [true, script.length]);
});

test('SSE：沒有重新執行的匯入會關閉；查不到狀態時也不會一直連線', async () => {
  const stopped = rerunScript().slice(0, 7);
  const plain = jobStream(stopped.at(-1).payload);
  plain.send(stopped);
  const offline = jobStream(null);
  offline.send(stopped);
  const left = jobStream(stopped.at(-1).payload);
  left.send(stopped);
  left.stop();
  await sleep(40);
  assert.deepEqual([plain.closed(), plain.state.checks], [true, 1]);
  assert.deepEqual([left.state.checks, left.state.statuses.includes('closed')], [0, false], '離開頁面後不再查詢');
  await sleep(700);
  assert.equal(offline.closed(), true);
});

test('API 錯誤顯示服務回報的原因', async () => {
  const reply = (status, body) => createLiveData({ fetch: async () => new Response(body, { status }), EventSource: FakeEventSource });
  await assert.rejects(reply(500, '{"detail":"資料庫忙碌"}').listSources(), /資料庫忙碌/);
  await assert.rejects(reply(404, 'x').getRun('a'), /was not found/);
  const offline = createLiveData({ fetch: async () => { throw new TypeError('x'); }, EventSource: FakeEventSource });
  await assert.rejects(offline.listRuns(), /Cannot reach the service/);
});

test('內嵌資料接受單一 run 的 export，並拒絕外部網址', async () => {
  const data = createEmbeddedData({ run: RUN, events: [], units: [], sources: [{ id: 's1', raw_url: 'https://example.com/a' }], assets: [{ id: 'a1', data_url: 'javascript:alert(1)' }] });
  assert.equal((await data.listRuns())[0].id, 'r1');
  assert.equal(data.rawUrl('s1'), null);
  assert.equal(data.assetUrl('a1'), null);
  await assert.rejects(data.ask('x'), /offline demo/);
});

test('正式 API 的 export 可以直接當成內嵌資料', async () => {
  const bundle = JSON.parse(readFileSync(new URL('../fixtures/seed_run_export.json', import.meta.url), 'utf8'));
  const data = createEmbeddedData(bundle);
  const { run, events } = await data.getRecording(bundle.run.id);
  const model = runModel(events, { id: run.id });
  assert.equal(model.finished, true);
  assert.equal(model.run.answer, bundle.run.answer);
  for (const id of model.run.citations) {
    const unit = await data.getUnit(id);
    assert.ok(unit.text);
    if (unit.asset_id) assert.match(data.assetUrl(unit.asset_id), /^data:image\//);
  }
});

test('原始碼沒有 HTML 注入點與外部網址，只有 data.js 存取網路', () => {
  const files = readdirSync(WEB, { recursive: true }).filter((name) => /\.(js|css|html)$/.test(name));
  assert.ok(files.length > 10);
  for (const name of files) {
    const code = readFileSync(join(WEB, name), 'utf8');
    assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/, name);
    // config.js 只有使用者點選才會開啟的 repo 連結。
    if (name !== 'js/config.js') assert.doesNotMatch(code.replace('http://www.w3.org/2000/svg', ''), /https?:\/\/|@import|url\(/, name);
    if (name.endsWith('.js') && !name.endsWith('data.js')) assert.doesNotMatch(code, /\bfetch\(|EventSource|XMLHttpRequest/, name);
  }
});

test('介面沒有中文：除了註解，只有判斷舊紀錄的格式', () => {
  assert.deepEqual(chineseText(), []);
  assert.match(readFileSync(join(WEB, 'index.html'), 'utf8'), /<html lang="en">/);
});
