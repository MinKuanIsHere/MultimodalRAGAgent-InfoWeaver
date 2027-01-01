// 依 docs/ARCHITECTURE.md 的 API 與事件格式模擬後端，只用 Node 標準函式庫。
// 啟動：node tests/web/mock-server.mjs（PORT、MOCK_SPEED 可由環境變數調整）
import { createHash } from 'node:crypto';
import { createReadStream,readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFixture } from './fixtures/build.mjs';
import * as content from './fixtures/content.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const WEB = join(here, '../../infoweaver/web');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json',
};

/** 從網頁以外的地方呼叫 API，模擬 curl 或外部 agent。service 只需要 url。 */
export const post = async (service, path, body) => (await fetch(`${service.url}/api/${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})).json();

function poison(value) {
  if (typeof value === 'string') return `${content.HOSTILE} ${value}`;
  return value;
}

/** 把所有會顯示在畫面上的自由文字換成含有 HTML 的版本。 */
function poisonFixture(sources, units) {
  for (const s of sources) Object.assign(s, { path: poison(s.path), parser: poison(s.parser), error: poison(s.error) });
  for (const u of units) {
    u.text = poison(u.text);
    if (u.locator.heading) u.locator.heading = poison(u.locator.heading);
  }
}

function poisonEvent(event) {
  const payload = structuredClone(event.payload);
  for (const key of ['question', 'answer', 'summary', 'detail', 'path', 'error', 'model', 'thinking']) {
    if (payload[key]) payload[key] = poison(payload[key]);
  }
  for (const item of payload.related ?? []) Object.assign(item, { path: poison(item.path), reason: poison(item.reason) });
  if (payload.args) for (const key of Object.keys(payload.args)) payload.args[key] = poison(payload.args[key]);
  return { ...event, payload };
}

/**
 * speed 是事件播放倍數。hostile 會在自由文字加入 HTML，empty 則沒有任何資料。
 * features 覆寫 /api/health 的功能；關閉的功能回傳 501。
 * long 增加一個有上千個單元的檔案。oldService 是還沒有 source.import 欄位、也沒有 link 的服務。features.links 是 false 時 link 關閉。history 是 false 時沒有先前的問答。回傳的 control 可模擬 API 錯誤與 SSE 中斷。
 */
export async function startMock({ port = 0, speed = 1, hostile = false, empty = false, long = false, oldService = false, history = true, features = {} } = {}) {
  const available = { models: true, offline: true, online: true, links: true, upload: { max_bytes: 1024 * 1024, suffixes: ['.pdf', '.png', '.md', '.txt'] }, ...features };
  const files = buildFixture();
  const sources = empty ? [] : structuredClone(content.sources);
  const units = empty ? [] : structuredClone(content.units);
  const assets = empty ? [] : content.assets.map((a) => a.record);
  const stored = new Map(); // source id → 只放在記憶體的檔案內容
  if (long) {
    sources.push({ ...content.longFile.source });
    units.push(...content.longFile.units);
    stored.set('src7long', Buffer.from(content.longFile.units.map((u) => u.text).join('')));
  }
  for (const s of sources) {
    const body = stored.get(s.id) ?? readFileSync(join(files, 'raw', s.id));
    Object.assign(s, { size: body.length, sha256: sha256(body) });
    s.units = units.filter((u) => u.source_id === s.id).length;
    if (!oldService) s.import = structuredClone(content.imports[s.id] ?? null);
  }
  const links = empty || !available.links ? [] : structuredClone(content.links);
  if (oldService) delete available.links;
  if (hostile) {
    poisonFixture(sources, units);
    for (const link of links) {
      link.reason = poison(link.reason);
      for (const end of link.ends) end.evidence = poison(end.evidence);
    }
  }

  const runs = new Map();
  const jobs = new Map();
  const events = [];
  const clients = new Set();
  const timers = new Set();
  const paused = new Set();
  const queue = [];
  const scripts = new Map(); // job id → 可以重新執行的事件
  let current = null;
  let importing = false;
  const control = { speed, holdLinks: false, linksError: null, failLinks: false, failSources: false, failLists: false, refuseStreams: false, holdJobs: false, pauseAfter: 0, uploads: [], dropUpload: null };
  let counter = 0;

  function record(stream, event, ts) {
    const { type, payload } = hostile ? poisonEvent(event) : event;
    const full = { seq: events.length + 1, stream, ts: new Date(ts).toISOString(), type, payload: { ...payload } };
    events.push(full);
    apply(full);
    if (stream.startsWith('job:') && !oldService) recordImport(full, event.cached ?? 0);
    for (const client of clients) if (client.stream === stream) client.send(full);
  }

  /** 每個檔案的 import。這裡一次只處理一個檔案，所以模型呼叫屬於最近開始的檔案。 */
  let importingSource = null;
  function recordImport({ stream, ts, type, payload }, cached) {
    if (type === 'source.started') {
      importingSource = sources.find((s) => s.id === payload.source_id);
      importingSource.import = {
        job_id: stream.slice('job:'.length), status: 'parsing', started_at: ts, finished_at: null, ms: null, stages: { parse: null, describe: null, index: null },
        model_calls: 0, failed_calls: 0, cached: 0, input_tokens: 0, output_tokens: 0, unreported_calls: 0,
      };
    }
    const own = importingSource?.import;
    if (type === 'source.stage') own.stages[payload.stage] = payload.ms;
    if (type === 'model.called') {
      own.model_calls += 1;
      if (payload.error) own.failed_calls += 1;
      if (payload.input_tokens === null && payload.output_tokens === null) own.unreported_calls += 1;
      own.input_tokens += payload.input_tokens ?? 0;
      own.output_tokens += payload.output_tokens ?? 0;
    }
    if (type === 'source.finished' && own?.finished_at === null) {
      Object.assign(own, { status: payload.status, finished_at: ts, ms: Date.parse(ts) - Date.parse(own.started_at), cached });
    }
  }

  function apply({ stream, ts, type, payload }) {
    const id = stream.slice(stream.indexOf(':') + 1);
    if (type.startsWith('run.')) {
      const times = type === 'run.finished' ? { started_at: runs.get(id).started_at, finished_at: ts } : { started_at: ts };
      Object.assign(payload, times);
      runs.set(id, payload);
    } else if (type.startsWith('job.')) {
      jobs.set(id, { ...jobs.get(id), ...payload });
    } else if (type.startsWith('source.')) {
      const source = sources.find((s) => s.id === payload.source_id);
      const job = jobs.get(id);
      if (type === 'source.started') Object.assign(source, { status: 'parsing', error: null });
      if (type === 'source.finished') {
        Object.assign(source, { status: payload.status, error: payload.error });
        job[payload.status === 'failed' ? 'failed' : 'done'] += 1;
      }
    }
  }

  /** 和正式服務一樣，一次只執行一個匯入。holdJobs 讓匯入停在 queued。 */
  function startNextJob() {
    if (importing || control.holdJobs || !queue.length) return;
    importing = true;
    const { id, script } = queue.shift();
    scripts.set(id, script);
    current = { id, stopped: false };
    playLive(`job:${id}`, script, () => {
      importing = false;
      if (!queue.length && available.links && !control.holdLinks) timers.add(setTimeout(() => finishLinks(id), 300 / control.speed));
      startNextJob();
    }, current);
  }

  /** 和正式服務一樣，等待的匯入全部結束後才建立 link，記錄在最後一個匯入。linksError 是失敗的原因。 */
  function finishLinks(id) {
    if (importing) return;
    const error = control.linksError;
    record(`job:${id}`, { type: 'links.finished', payload: { files: error ? 0 : sources.filter((s) => s.units).length, links: error ? 0 : links.length, ms: 120, error } }, Date.now());
  }

  /** 和正式服務重新啟動時一樣：沒有完成的檔案與匯入都記成失敗。回傳被中斷的 job id。 */
  function interruptJob() {
    const { id } = current;
    const error = 'Interrupted by a service restart.';
    current.stopped = true;
    importing = false;
    const chosen = new Set(scripts.get(id).map((e) => e.payload.source_id).filter(Boolean));
    const attempt = eventsOf(`job:${id}`).slice(eventsOf(`job:${id}`).findLastIndex((e) => e.type === 'job.started'));
    for (const e of attempt) if (e.type === 'source.finished') chosen.delete(e.payload.source_id);
    for (const sourceId of chosen) {
      record(`job:${id}`, { type: 'source.finished', payload: { source_id: sourceId, status: 'failed', units: 0, assets: 0, error } }, Date.now());
    }
    record(`job:${id}`, { type: 'job.finished', payload: { ...jobs.get(id), status: 'failed' } }, Date.now());
    if (available.links && !control.holdLinks) timers.add(setTimeout(() => finishLinks(id), 300 / control.speed)); // 重新啟動後補做
    return id;
  }

  function playLive(stream, script, onEnd, handle = {}) {
    const [first, ...rest] = script;
    record(stream, first, Date.now());
    let played = 1;
    const next = () => {
      if (handle.stopped) return;
      if (played === control.pauseAfter) {
        paused.add(next);
        return;
      }
      const event = rest.shift();
      played += 1;
      if (!event) {
        onEnd?.();
        return;
      }
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (handle.stopped) return;
        record(stream, event, Date.now());
        next();
      }, event.after / control.speed);
      timers.add(timer);
    };
    next();
  }

  function playPast(stream, script, startedAt) {
    let ts = startedAt;
    for (const event of script) record(stream, event, ts += event.after);
  }

  const newRun = (id, question, agent) => ({
    id, question, agent, status: 'running', answer: null, citations: [], started_at: null, finished_at: null, usage: null,
  });

  if (!empty && history) {
    for (const past of [...content.pastRuns].reverse()) {
      playPast(`run:${past.id}`, past.script(newRun(past.id, past.question, past.agent)), Date.now() - past.minutesAgo * 60000);
    }
  }

  const eventsOf = (stream) => events.filter((e) => e.stream === stream);

  function exportRun(id) {
    const run = runs.get(id);
    const recorded = eventsOf(`run:${id}`);
    const unitIds = new Set([...run.citations, ...recorded.flatMap((e) => e.payload.unit_ids ?? [])]);
    const used = units.filter((u) => unitIds.has(u.id));
    const sourceIds = new Set(used.map((u) => u.source_id));
    const assetIds = new Set([...used.map((u) => u.asset_id), ...recorded.flatMap((e) => e.payload.asset_ids ?? [])]);
    return {
      run, events: recorded, units: used,
      sources: sources.filter((s) => sourceIds.has(s.id)), assets: assets.filter((a) => assetIds.has(a.id)).map(withData),
    };
  }

  const dataUrl = (type, path) => `data:${type};base64,${readFileSync(path).toString('base64')}`;
  const withData = (asset) => ({ ...asset, data_url: dataUrl('image/png', join(files, 'assets', `${asset.id}.png`)) });

  /** 單檔 Demo 會內嵌的資料：export 加上畫面與原始檔。 */
  function demoBundle() {
    return {
      sources: sources.map((s) => ({ ...s, raw_url: dataUrl(s.media_type, join(files, 'raw', s.id)) })),
      units,
      assets: assets.map(withData),
      links,
      runs: [...runs.keys()].map((id) => ({ run: runs.get(id), events: eventsOf(`run:${id}`) })),
    };
  }

  function sendFile(req, res, path, type) {
    const { size } = statSync(path);
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (!range) {
      res.writeHead(200, { ...headers, 'Content-Length': size });
      return createReadStream(path).pipe(res);
    }
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end) return res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
    res.writeHead(206, { ...headers, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}` });
    return createReadStream(path, { start, end }).pipe(res);
  }

  function json(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  }
  const missing = (res) => json(res, 404, { detail: 'Not found.' });

  async function readBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString() || '{}');
  }

  /**
   * control.uploads 依序決定每次上傳的結果，沒有時正常接收：
   * { status, detail } 拒絕、'hold' 不回應、{ failure } 接收後匯入失敗、{ cached } 使用快取、{ silent } 模型沒有回報 token。control.dropUpload 是要中斷連線的檔名。
   */
  async function receiveUpload(req, res, filename) {
    if (control.dropUpload === filename) return req.socket.destroy(); // 瀏覽器會自動再試一次，所以以檔名決定
    const plan = control.uploads.shift();
    if (plan === 'hold') return undefined;
    if (plan?.status) return json(res, plan.status, { detail: plan.detail });
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const suffix = extname(filename).toLowerCase();
    if (!available.upload.suffixes.includes(suffix)) return json(res, 415, { detail: `Files of type ${suffix} are not supported.` });
    if (body.length > available.upload.max_bytes) return json(res, 413, { detail: 'The file is larger than 1 MB.' });
    let path = `uploads/${filename}`;
    let source = sources.find((s) => s.path === path);
    if (source && !stored.get(source.id).equals(body)) {
      path = `uploads/${filename.slice(0, -suffix.length)} (2)${suffix}`;
      source = null;
    }
    if (!source) {
      source = { id: `up${++counter}`, path, media_type: { '.png': 'image/png', '.pdf': 'application/pdf' }[suffix] ?? 'text/plain', size: body.length, sha256: sha256(body), parser: 'plain-text', units: 1 };
      sources.push(source);
      units.push({ id: `${source.id}-1`, source_id: source.id, seq: 1, kind: 'text', text: body.toString('utf8').slice(0, 200), locator: {}, asset_id: null, origin: 'extracted' });
    }
    Object.assign(source, { status: 'queued', error: null });
    stored.set(source.id, body);
    const job = { id: `job${++counter}`, status: 'queued', total: 1, done: 0, failed: 0, created_at: new Date().toISOString() };
    jobs.set(job.id, job);
    queue.push({ id: job.id, script: content.uploadScript(job, source, plan ?? {}) });
    startNextJob();
    return json(res, 202, job);
  }

  function openStream(req, res, stream) {
    if (control.refuseStreams) return json(res, 503, { detail: 'Not available for a moment.' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write('retry: 300\n\n');
    const client = { stream, res, send: (e) => res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`) };
    const last = Number(req.headers['last-event-id'] ?? 0);
    for (const event of eventsOf(stream)) if (event.seq > last) client.send(event);
    clients.add(client);
    req.on('close', () => clients.delete(client));
    return undefined;
  }

  /** 外部 agent 使用的五個工具，事件與錯誤和正式服務相同；搜尋只比對文字。 */
  function useTool(name, { run_id: runId, ...args }) {
    const refuse = (status, detail) => Object.assign(new Error(detail), { status });
    const emit = (stream, type, payload) => record(stream, { type, payload }, Date.now());
    if (name === 'start') {
      const run = newRun(`run${++counter}`, args.question, args.agent ?? 'other');
      for (const event of content.opening(run)) emit(`run:${run.id}`, event.type, event.payload);
      return { run_id: run.id, limits: { tool_calls: 30, submits: 5 } };
    }
    const run = runs.get(runId);
    if (!run) throw refuse(404, `There is no run ${runId}. Call start first and use the run_id it returns.`);
    const stream = `run:${runId}`;
    const callId = `call${++counter}`;
    const before = eventsOf(stream);
    emit(stream, 'tool.called', { call_id: callId, tool: name, args });
    const returned = (summary, unitIds = [], assetIds = [], error = null) =>
      emit(stream, 'tool.returned', { call_id: callId, tool: name, ms: 5, summary, unit_ids: unitIds, asset_ids: assetIds, error });
    const fail = (status, detail) => {
      returned('Failed', [], [], detail);
      return refuse(status, detail);
    };
    if (run.status !== 'running') throw fail(409, `Run ${runId} has ended (${run.status}). Call start to begin a new one.`);
    if (name === 'search') {
      const hits = units.filter((u) => u.text.includes(args.query));
      returned(`Found ${hits.length} units`, hits.map((u) => u.id));
      return { hits: hits.map(({ text, ...unit }) => ({ ...unit, summary: text.slice(0, 80) })) };
    }
    if (name === 'submit') {
      const cited = args.citations ?? [];
      const delivered = before.filter((e) => e.type === 'tool.returned' && ['read', 'view'].includes(e.payload.tool)).flatMap((e) => e.payload.unit_ids);
      const rejected = cited.filter((id) => !delivered.includes(id));
      if (rejected.length) {
        returned(`Rejected ${rejected.length} citation${rejected.length === 1 ? '' : 's'}`);
        return { accepted: false, rejected: rejected.map((id) => ({ unit_id: id, reason: 'This unit was not returned by read or view in this run.' })) };
      }
      returned(`Accepted ${cited.length} citation${cited.length === 1 ? '' : 's'}`, cited);
      emit(stream, 'run.finished', { ...run, status: args.status ?? 'answered', answer: args.answer, citations: cited, usage: { tool_calls: 5, model_calls: 0, input_tokens: 0, output_tokens: 0 } });
      return { accepted: true, rejected: [] };
    }
    const unit = units.find((u) => u.id === args.unit_id);
    if (!unit) throw fail(404, `There is no unit ${args.unit_id}. Use an id from a search hit.`);
    returned(sources.find((s) => s.id === unit.source_id).path, [unit.id], name === 'view' ? [unit.asset_id] : []);
    return name === 'read' ? { units: [unit], truncated: false } : { asset_id: unit.asset_id, unit_ids: [unit.id], media_type: 'image/png', data: '' };
  }

  async function api(req, res, url) {
    const [, , kind, id, action] = url.pathname.split('/');
    if (req.method === 'POST' && kind === 'tools') {
      const args = await readBody(req);
      try {
        return json(res, 200, useTool(id, args));
      } catch (error) {
        return json(res, error.status ?? 500, { detail: error.message });
      }
    }
    const needed = { ingest: 'offline', runs: 'online' }[kind];
    if (req.method === 'POST' && available[needed] === false) return json(res, 501, { detail: 'Not implemented yet.' });
    if (req.method === 'POST' && kind === 'ingest') {
      const { path = '' } = await readBody(req);
      const selected = sources.filter((s) => s.path.startsWith(path) && !stored.has(s.id));
      if (!selected.length) return json(res, 404, { detail: `There is no file at ${path}.` });
      const job = { id: `job${++counter}`, status: 'queued', total: selected.length, done: 0, failed: 0, created_at: new Date().toISOString() };
      for (const s of selected) Object.assign(s, { status: 'queued', error: null });
      const chosen = new Set(selected.map((s) => s.id));
      const failed = content.sources.filter((s) => chosen.has(s.id) && s.status === 'failed').length;
      const script = content.jobScript(job)
        .filter((e) => /^job\./.test(e.type) || chosen.has(e.file ?? e.payload.source_id))
        .map((e) => (e.type === 'job.finished' ? { ...e, payload: { ...e.payload, done: selected.length - failed, failed } } : e));
      jobs.set(job.id, job);
      queue.push({ id: job.id, script });
      startNextJob();
      return json(res, 202, job);
    }
    if (req.method === 'POST' && kind === 'runs') {
      const { question } = await readBody(req);
      if (!question?.trim()) return json(res, 422, { detail: 'The question is empty.' });
      const run = newRun(`run${++counter}`, question, 'builtin');
      playLive(`run:${run.id}`, content.answeredScript(run));
      return json(res, 202, runs.get(run.id));
    }
    if (req.method === 'PUT' && kind === 'uploads') return receiveUpload(req, res, decodeURIComponent(id));
    if (req.method !== 'GET') return json(res, 405, { detail: 'Method not allowed.' });

    if (kind === 'health') return json(res, 200, { status: 'ok', ...available });
    if (kind === 'events') return openStream(req, res, url.searchParams.get('stream'));
    if (control.failLists && !id && ['runs', 'jobs'].includes(kind)) return json(res, 503, { detail: 'Not available for a moment.' });
    if (kind === 'jobs' && !id) return json(res, 200, [...jobs.values()].reverse());
    if (kind === 'jobs') return jobs.has(id) ? json(res, 200, jobs.get(id)) : missing(res);
    if (kind === 'assets') {
      if (!assets.some((a) => a.id === id)) return missing(res);
      return sendFile(req, res, join(files, 'assets', `${id}.png`), 'image/png');
    }
    if (kind === 'runs') {
      if (!id) return json(res, 200, [...runs.values()].sort((a, b) => b.started_at.localeCompare(a.started_at)));
      if (!runs.has(id)) return missing(res);
      return json(res, 200, action === 'export' ? exportRun(id) : runs.get(id));
    }
    if (kind === 'links' || action === 'links') {
      if (oldService) return missing(res);
      if (control.failLinks) return json(res, 503, { detail: 'The links cannot be read.' });
      return json(res, 200, links.filter(({ ends }) => !id || ends.some((end) => end.source_id === id)));
    }
    if (kind === 'sources') {
      if (control.failSources) return json(res, 500, { detail: 'The database cannot be read.' });
      if (!id) return json(res, 200, sources);
      const source = sources.find((s) => s.id === id);
      if (!source) return missing(res);
      const own = units.filter((u) => u.source_id === id);
      if (action === 'units') return json(res, 200, own);
      if (action === 'markdown') {
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        return res.end(own.map((u) => `<!-- ${u.id} ${JSON.stringify(u.locator).replace(/("t_(?:start|end)":\d+)(?=[,}])/g, '$1.0').replaceAll('--', '- -')} -->\n${u.asset_id ? `![${u.kind}](/api/assets/${u.asset_id})\n\n` : ''}${u.text}\n`).join('\n'));
      }
      if (action === 'raw' && stored.has(id)) return res.writeHead(200, { 'Content-Type': source.media_type }).end(stored.get(id));
      if (action === 'raw') return sendFile(req, res, join(files, 'raw', id), source.media_type);
      return json(res, 200, source);
    }
    return missing(res);
  }

  function serveWeb(req, res, url) {
    if (url.pathname === '/demo') {
      const page = readFileSync(join(WEB, 'index.html'), 'utf8');
      const data = JSON.stringify(demoBundle()).replaceAll('<', '\\u003c');
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      return res.end(page.replace('</head>', () => `<script type="application/json" id="iw-export">${data}</script></head>`));
    }
    const path = normalize(join(WEB, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
    if (!path.startsWith(WEB + sep)) return missing(res);
    try {
      return sendFile(req, res, path, MIME[extname(path)] ?? 'application/octet-stream');
    } catch {
      return missing(res);
    }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://mock');
    try {
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else serveWeb(req, res, url);
    } catch (error) {
      json(res, 500, { detail: error.message });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    control,
    /** control.pauseAfter 讓問答或匯入停在第幾個事件；這裡讓它們繼續。測試中間狀態時，不受電腦速度影響。 */
    resume() {
      control.pauseAfter = 0;
      const waiting = [...paused];
      paused.clear();
      waiting.forEach((next) => next());
    },
    releaseJobs() {
      control.holdJobs = false;
      startNextJob();
    },
    interruptJob,
    /** control.holdLinks 讓 link 停在建立中；這裡讓它完成。id 是最後一個匯入。 */
    finishLinks,
    /** 重新執行同一個匯入，事件接在原本的 stream 後面。 */
    rerunJob(id) {
      queue.push({ id, script: scripts.get(id) });
      startNextJob();
    },
    job: (id) => jobs.get(id),
    lastJob: () => [...jobs.keys()].at(-1),
    /** 目前連線中的 stream。 */
    openStreams: () => [...clients].map((client) => client.stream),
    dropStreams() { for (const client of clients) client.res.destroy(); },
    close() {
      timers.forEach(clearTimeout);
      server.closeAllConnections();
      return new Promise((resolve) => { server.close(resolve); });
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log('準備 fixture（第一次需要幾秒）…');
  const mock = await startMock({ port: Number(process.env.PORT ?? 8092), speed: Number(process.env.MOCK_SPEED ?? 1) });
  console.log(`Mock server：${mock.url}（內嵌資料版：${mock.url}/demo）`);
}
