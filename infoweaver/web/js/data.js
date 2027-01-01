// 資料存取的唯一模組。畫面只使用這裡回傳的物件，不直接呼叫 fetch 或 EventSource。
// createLiveData()：即時 API。createEmbeddedData(bundle)：內嵌在 HTML 的 export JSON。
import { sourceIdOf } from './format.js';
import { jobActive, jobResult, replayDelay } from './timeline.js';

const EVENT_TYPES = [
  'job.started', 'job.finished', 'source.started', 'source.stage', 'source.finished',
  'run.started', 'run.finished', 'tool.called', 'tool.returned', 'model.called', 'links.finished',
];
const SETTLE = 300; // job.finished 之後多久沒有新事件，才確認匯入是否真的結束
const CHECKS = 5;

export class DataError extends Error {}

const OFFLINE = 'Cannot reach the service. Check that it is running.';
const REASONS = {
  404: 'This item was not found.',
  413: 'The file is larger than the service accepts.',
  415: 'The service does not support this file type.',
  501: 'The service does not offer this function yet. Existing data can still be viewed.',
};

/** 服務拒絕時的原因；優先使用服務提供的說明。 */
function refused(status, body) {
  let detail = '';
  try { ({ detail } = JSON.parse(body)); } catch { /* 不是 JSON */ }
  const stated = typeof detail === 'string' && status !== 404 && status !== 501 ? detail : '';
  return new DataError(stated || REASONS[status] || `The service reported an error (${status}).`);
}

/** 列表可能直接是陣列，或包在同名欄位內。 */
const listOf = (body, key) => (Array.isArray(body) ? body : body?.[key] ?? body?.items ?? []);

/** 以 unit id 找到單元；同一個檔案的單元只讀取一次。 */
function unitCache(load) {
  const cache = new Map();
  const listUnits = (sourceId) => {
    if (!cache.has(sourceId)) {
      const pending = load(sourceId);
      cache.set(sourceId, pending);
      pending.catch(() => cache.delete(sourceId));
    }
    return cache.get(sourceId);
  };
  return {
    listUnits,
    getUnit: async (id) => (await listUnits(sourceIdOf(id))).find((unit) => unit.id === id) ?? null,
    forget: (sourceId) => cache.delete(sourceId),
  };
}

export function createLiveData({ base = '/api', fetch = globalThis.fetch.bind(globalThis), EventSource = globalThis.EventSource, settle = SETTLE } = {}) {
  const path = (...parts) => [base, ...parts.map(encodeURIComponent)].join('/');

  async function request(url, options) {
    let response;
    try {
      response = await fetch(url, options);
    } catch {
      throw new DataError(OFFLINE);
    }
    if (!response.ok) throw refused(response.status, await response.text().catch(() => ''));
    return response;
  }

  /** 上傳一個檔案，回傳匯入的 job。只有 XMLHttpRequest 能回報上傳進度。 */
  function upload(file, { onProgress, signal } = {}) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', path('uploads', file.name));
      xhr.upload.onprogress = (event) => onProgress?.(event.loaded, event.total);
      // 服務可能在檔案傳完前就拒絕並關閉連線，這時瀏覽器讀不到原因。
      xhr.onerror = () => reject(new DataError('The connection closed before the upload finished. The service may have refused the file because of its size or type, or it may have stopped.'));
      xhr.onabort = () => reject(new DataError('The upload was cancelled.'));
      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status > 299) return reject(refused(xhr.status, xhr.responseText));
        try { return resolve(JSON.parse(xhr.responseText)); } catch { return reject(new DataError('The service sent a reply that could not be read.')); }
      };
      signal?.addEventListener('abort', () => xhr.abort(), { once: true });
      xhr.send(file);
    });
  }
  const get = async (...parts) => (await request(path(...parts))).json();
  const post = async (name, body) => (await request(path(name), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json();

  const { listUnits, getUnit, forget } = unitCache(async (id) => listOf(await get('sources', id, 'units'), 'units'));

  /**
   * onStatus 收到 'closed' 才代表真的結束。run.finished 是最後一個事件；匯入可能中斷後又重新執行，
   * 同一個 stream 會有多個 job.finished，所以要和匯入目前的狀態比對。
   * keep：匯入結束後仍然接收，因為 link 在匯入之後才建立。由呼叫的人停止。
   */
  function subscribe(stream, { onEvent, onStatus, keep = false }) {
    let connection;
    let retry;
    let settling;
    let finished = null; // 最近一次 job.finished 的內容；重新執行時清除
    let closed = false;
    let lastSeq = 0;
    let attempt = 0;

    const close = () => {
      closed = true;
      clearTimeout(retry);
      clearTimeout(settling);
      connection?.close();
    };
    const end = () => {
      close();
      onStatus?.('closed');
    };
    /** 狀態不同，代表還有事件沒送達。查不到或一直不同時，次數用完就結束，不會一直連線。 */
    const confirm = (result, left = CHECKS, wait = settle) => {
      settling = setTimeout(async () => {
        const seq = lastSeq;
        const job = await get('jobs', stream.slice('job:'.length)).catch(() => null);
        if (closed || seq !== lastSeq) return; // 已收到新的事件，由新的 job.finished 重新確認
        if (job && jobActive(job)) confirm(result, CHECKS, settle * 10);
        else if (left <= 1 || job && jobResult(job) === jobResult(result)) end();
        else confirm(result, left - 1, settle * 10);
      }, wait);
    };
    const receive = (message) => {
      let event;
      try { event = JSON.parse(message.data); } catch { return; }
      if (!event?.type) event = { type: message.type, payload: event };
      event.seq ??= Number(message.lastEventId) || lastSeq + 1;
      if (closed || event.seq <= lastSeq) return; // 重連後，伺服器可能從頭傳送
      lastSeq = event.seq;
      if (event.type === 'source.finished') forget(event.payload.source_id);
      clearTimeout(settling);
      onEvent(event);
      if (event.type === 'job.finished') finished = event.payload;
      else if (event.type === 'job.started') finished = null;
      if (event.type === 'run.finished') end();
      else if (finished && !keep) confirm(finished); // 之後的事件（例如 links.finished）取消了上一次確認，要重新開始
    };
    const open = () => {
      connection = new EventSource(`${base}/events?stream=${encodeURIComponent(stream)}`);
      connection.onopen = () => { attempt = 0; onStatus?.('open'); };
      connection.onmessage = receive;
      for (const type of EVENT_TYPES) connection.addEventListener(type, receive);
      connection.onerror = () => {
        if (closed) return;
        onStatus?.('reconnecting');
        // 瀏覽器在網路中斷時會自動重連；收到非 200 時會放棄，由這裡接手。
        if (connection.readyState === EventSource.CLOSED) {
          retry = setTimeout(open, Math.min(8000, 500 * 2 ** attempt));
          attempt += 1;
        }
      };
    };
    onStatus?.('connecting');
    open();
    return close;
  }

  const runExport = async (id) => {
    const body = await get('runs', id, 'export');
    return { run: body.run ?? body, events: body.events ?? [] };
  };

  return {
    mode: 'live',
    /** 可以提問，而且執行中的內容會隨時間增加。 */
    interactive: true,
    /** 是否可以開啟這個證據單元；內嵌資料可能只收錄一部分。 */
    hasUnit: () => true,
    /** 後端可用的功能：offline（匯入）、online（問答）、models（已設定模型服務的網址）、upload（上傳的限制，不能上傳時是 null）、links（檔案之間的 link）。 */
    getFeatures: () => get('health'),
    /** 整個檔案庫的 link，以及一個檔案的 link。最強的在前。 */
    listLinks: async () => listOf(await get('links'), 'links'),
    listSourceLinks: async (id) => listOf(await get('sources', id, 'links'), 'links'),
    listSources: async () => listOf(await get('sources'), 'sources'),
    getSource: async (id) => { const body = await get('sources', id); return body.source ?? body; },
    listUnits,
    getUnit,
    getMarkdown: async (id) => {
      const text = await (await request(path('sources', id, 'markdown'))).text();
      try {
        const body = JSON.parse(text);
        return typeof body === 'string' ? body : body.markdown ?? text;
      } catch { return text; }
    },
    getRawText: async (id) => (await request(path('sources', id, 'raw'))).text(),
    rawUrl: (id) => path('sources', id, 'raw'),
    assetUrl: (id) => path('assets', id),
    ingest: async (target) => {
      const body = await post('ingest', { path: target });
      const job = { ...body, ...body.job };
      job.id ??= body.job_id;
      return job;
    },
    upload,
    /** 所有匯入，最新的在前。 */
    listJobs: async () => listOf(await get('jobs'), 'jobs'),
    ask: async (question) => {
      const body = await post('runs', { question });
      const run = { ...body, ...body.run };
      run.id ??= body.run_id;
      return run;
    },
    listRuns: async () => listOf(await get('runs'), 'runs'),
    getRun: async (id) => { const body = await get('runs', id); return body.run ?? body; },
    getRecording: runExport,
    subscribe,
  };
}

const MEDIA_DATA = /^data:(image|video|audio|text|message|application)\/[\w.+-]+;base64,/;
const safeData = (url) => (typeof url === 'string' && MEDIA_DATA.test(url) ? url : null);

/**
 * bundle：{ sources, units, assets, links, runs: [{ run, events }], jobs: [{ job, events }] }，也接受單一 run 的 export（{ run, events, ... }）。
 * assets 可加 data_url，sources 可加 raw_url，都必須是 base64 data URL。
 * read(kind, id)：由別處取得 data URL，kind 是 'asset' 或 'raw'；內容很多時不必全部放在 bundle。
 */
export function createEmbeddedData(bundle, { read } = {}) {
  const recordings = bundle.runs ?? (bundle.run ? [{ run: bundle.run, events: bundle.events ?? [] }] : []);
  const sources = new Map((bundle.sources ?? []).map((s) => [s.id, s]));
  const assets = new Map((bundle.assets ?? []).map((a) => [a.id, a]));
  const units = bundle.units ?? [];
  const find = (table, id) => {
    if (!table.has(id)) throw new DataError('This item is not included in the demo.');
    return table.get(id);
  };
  const runs = new Map(recordings.map((r) => [r.run.id, r]));
  const jobs = bundle.jobs ?? [];
  const streams = new Map([...recordings.map((r) => [`run:${r.run.id}`, r.events]), ...jobs.map((j) => [`job:${j.job.id}`, j.events])]);
  const included = new Set(units.map((u) => u.id));
  const { listUnits, getUnit } = unitCache(async (id) => units.filter((u) => u.source_id === id));
  const rawUrl = (id) => safeData(read ? read('raw', id) : sources.get(id)?.raw_url);
  const assetUrl = (id) => safeData(read ? read('asset', id) : assets.get(id)?.data_url);
  const readOnly = async () => { throw new DataError('The offline demo can only replay recorded runs.'); };

  return {
    mode: 'embedded',
    interactive: false,
    hasUnit: (id) => included.has(id),
    getFeatures: async () => ({ links: Array.isArray(bundle.links) }),
    listLinks: async () => bundle.links ?? [],
    listSourceLinks: async (id) => (bundle.links ?? []).filter(({ ends }) => ends.some((end) => end.source_id === id)),
    listSources: async () => [...sources.values()],
    getSource: async (id) => find(sources, id),
    listUnits,
    getUnit,
    /** 和 GET /api/sources/{id}/markdown 相同的格式，只有收錄的單元。 */
    getMarkdown: async (id) => (await listUnits(id)).map((u) => {
      const locator = JSON.stringify(Object.fromEntries(Object.entries(u.locator ?? {}).filter(([, value]) => value !== null)))
        .replace(/("t_(?:start|end)":\d+)(?=[,}])/g, '$1.0').replaceAll('--', '- -'); // 服務的秒數一定有小數
      return `<!-- ${u.id} ${locator} -->\n${u.asset_id ? `![${u.kind}](/api/assets/${u.asset_id})\n\n` : ''}${u.text}\n`;
    }).join('\n'),
    getRawText: async (id) => {
      const url = rawUrl(id);
      if (!url) throw new DataError('The original file is not included in the demo.');
      return new TextDecoder().decode(Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0)));
    },
    rawUrl,
    assetUrl,
    /** 原圖的寬高。收錄的是縮小的圖片時，用來換算區域框的位置。 */
    assetSize: (id) => { const { width, height } = assets.get(id) ?? {}; return width && height ? [width, height] : null; },
    /** 只收錄預覽時的說明；收錄完整原始檔時是 null。 */
    previewNote: (id) => (sources.get(id)?.preview ? 'Preview only in this demo' : null),
    ingest: readOnly,
    listJobs: async () => jobs.map((j) => j.job),
    ask: readOnly,
    listRuns: async () => recordings.map((r) => r.run),
    getRun: async (id) => find(runs, id).run,
    getRecording: async (id) => find(runs, id),
    subscribe(stream, { onEvent, onStatus }) {
      const events = streams.get(stream) ?? [];
      let timer;
      const step = (i) => {
        if (i >= events.length) return onStatus?.('closed');
        onEvent(events[i]);
        timer = setTimeout(step, replayDelay(events[i], events[i + 1]), i + 1);
        return undefined;
      };
      onStatus?.('open');
      step(0);
      return () => clearTimeout(timer);
    },
  };
}
