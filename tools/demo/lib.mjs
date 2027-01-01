// 產生 Demo 的共用函式：讀取 API、挑選內容、合併程式碼、掃描輸出。只用 Node 標準函式庫。
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

/** 單一 HTML 的上限，以及預覽開始縮小的目標。公開版會 commit，也要能在一般網路下載入。 */
export const limitsOf = (story) => (story.public ? { limit: 15, target: 15 } : { limit: 80, target: 60 });

/** 選用的名單 { everywhere, public }：說明與任何 Demo 都不能出現的名稱，以及只有公開版不能出現的名稱。沒有檔案時不檢查。 */
export const NEVER = 'never-public.json';
export function neverNames() {
  const path = new URL(`stories/${NEVER}`, import.meta.url);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { everywhere: [], public: [] };
}
/** 文字中是否有名單上的名稱，不分大小寫。 */
export const mentionsAny = (text, names) => names.some((name) => text.toLowerCase().includes(name.toLowerCase()));

/** 是否收錄模型的思考文字。沒有指定時，只有公開版不收錄；公開版不能打開。 */
export function keepsThinking(story, thinking) {
  if (story.public && thinking) throw new Error('公開版不能收錄思考文字');
  return thinking ?? !story.public;
}

/** 合併一個或多個評分輸出；沒有指定時是 null。 */
export const readResults = (paths) => {
  const list = [paths ?? []].flat();
  return list.length ? { items: list.flatMap((path) => JSON.parse(readFileSync(path, 'utf8')).items) } : null;
};

/** 唯讀的 API。只使用 GET。 */
export function createApi(base) {
  const fetched = async (path) => {
    const send = () => fetch(`${base}/api/${path}`, { signal: AbortSignal.timeout(60_000) });
    const response = await send().catch(send); // 重用的連線可能已經中斷；只有讀取，所以可以再試一次
    if (!response.ok) throw Object.assign(new Error(`GET /api/${path} 回傳 ${response.status}`), { status: response.status });
    return response;
  };
  const get = async (path) => (await fetched(path)).json();
  const text = async (path) => (await fetched(path)).text();
  /** 圖片或原始檔：{ type, bytes }。 */
  const file = async (path) => {
    const response = await fetched(path);
    return { type: (response.headers.get('content-type') ?? 'application/octet-stream').split(';')[0], bytes: Buffer.from(await response.arrayBuffer()) };
  };

  /**
   * 一次匯入的所有事件。伺服器送完舊事件後不會關閉連線；
   * 匯入也可能中斷後接續，所以要等到最後一個事件是 job.finished，而且沒有新的事件。
   * 不包含 links.finished：link 可能在很久以後才（重新）建立，不是匯入過程的一部分。
   */
  async function jobEvents(id, { idle = 500, timeout = 20_000 } = {}) {
    const stop = new AbortController();
    const response = await fetch(`${base}/api/events?stream=job:${id}`, { signal: stop.signal });
    if (!response.ok) throw new Error(`讀取匯入 ${id} 的事件失敗：${response.status}`);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const events = [];
    const deadline = Date.now() + timeout;
    let buffer = '';
    let pending = reader.read();
    try {
      for (;;) {
        const complete = events.at(-1)?.type === 'job.finished';
        const wait = complete ? idle : deadline - Date.now();
        let timer;
        const chunk = await Promise.race([pending, new Promise((done) => { timer = setTimeout(done, Math.max(0, wait), null); })]);
        clearTimeout(timer);
        if (!chunk || chunk.done) {
          if (complete) return events;
          throw new Error(`匯入 ${id} 的事件不完整：沒有收到 job.finished`);
        }
        buffer += chunk.value;
        const messages = buffer.split('\n\n');
        buffer = messages.pop();
        for (const message of messages) {
          const data = message.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5)).join('\n');
          const event = data && JSON.parse(data);
          if (event && event.type !== 'links.finished') events.push(event);
        }
        pending = reader.read();
      }
    } finally {
      pending.catch(() => {});
      stop.abort();
    }
  }
  return { get, text, file, jobEvents };
}

/** 不收錄模型的思考文字時，整個欄位都移除。 */
export const withoutThinking = (events) => events.map((event) => {
  if (event.type !== 'model.called') return event;
  const { thinking, thinking_truncated: cut, ...payload } = event.payload;
  return { ...event, payload };
});

/** 要重播的匯入：上傳的檔案，以及在它們之前完成的匯入。之後的匯入和錄製無關。 */
export function pickJobs(jobs, uploads) {
  const mine = new Set(uploads.map((u) => u.job));
  const first = jobs.filter((j) => mine.has(j.id)).map((j) => j.created_at).sort()[0];
  return jobs.filter((j) => mine.has(j.id) || j.status === 'finished' && (!first || j.created_at < first));
}

/**
 * 由評分輸出的 results.json 取得指定問答的驗收結果：{ run id: { correct, total, this_run } }。
 * 只取出這三個數值，不包含標準答案、評分理由或其他問答。
 * 題目的 reviewed 是 true 時，代表由專案審查直接對照標準答案，不是由評分模型判定；頁面會說明。
 */
export function acceptance(results, runIds) {
  return Object.fromEntries(runIds.map((id) => {
    const item = results.items.find(({ runs }) => runs.some((r) => r.run_id === id));
    if (!item) throw new Error(`評分結果沒有這次問答：${id}`);
    return [id, { correct: item.runs.filter((r) => r.correct).length, total: item.runs.length, this_run: item.runs.find((r) => r.run_id === id).correct, ...(item.reviewed === true && { reviewed: true }) }];
  }));
}

/** 問答引用或看過的畫面，要保持清晰。 */
export function usedAssets(exports, units) {
  const byId = new Map(units.map((u) => [u.id, u]));
  const used = new Set();
  for (const { run, events } of exports) {
    for (const id of run.citations) if (byId.get(id)?.asset_id) used.add(byId.get(id).asset_id);
    for (const { type, payload } of events) if (type === 'tool.returned' && payload.tool === 'view') payload.asset_ids.forEach((id) => used.add(id));
  }
  return used;
}

const IMPORT = /^import\s*\{([^}]*)\}\s*from\s*'([^']+)';[ \t]*$/gm;
const EXPORT = /^export (?=(?:async function|function|const|let|class) ([\w$]+))/gm;

/** 移除註解。只處理整行、行尾與單行的寫法；行尾的註解含有引號時保留，不會誤刪字串。 */
export const withoutComments = (code) => code
  .replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*\n/gm, '').replace(/\/\*[^*\n]*\*\//g, '')
  .replace(/^[ \t]*\/\/[^\n]*\n/gm, '').replace(/[ \t]+\/\/ [^\n'"`]*$/gm, '');

/**
 * 把 ES modules 合併成一段程式，因為瀏覽器不能從 file:// 載入模組。
 * 只支援這個專案使用的寫法：具名的 import 與 export。其他寫法會直接失敗。
 */
export function bundleModules(entry) {
  const root = dirname(entry);
  const done = new Set();
  const parts = [];
  function add(path, trail) {
    if (trail.includes(path)) throw new Error(`模組循環引用：${[...trail, path].map((p) => relative(root, p)).join(' → ')}`);
    if (done.has(path)) return;
    const names = [];
    const code = withoutComments(readFileSync(path, 'utf8'))
      .replace(IMPORT, (_, list, from) => {
        const target = resolve(dirname(path), from);
        add(target, [...trail, path]);
        return `const {${list.replace(/\s+as\s+/g, ': ')}} = modules[${JSON.stringify(relative(root, target))}];`;
      })
      .replace(EXPORT, (_, name) => { names.push(name); return ''; });
    if (/^\s*(import|export)\b/m.test(code)) throw new Error(`${relative(root, path)} 使用了不支援的 import 或 export 寫法`);
    done.add(path);
    parts.push(`modules[${JSON.stringify(relative(root, path))}] = (() => {\n${code}\nreturn { ${names.join(', ')} };\n})();`);
  }
  add(resolve(entry), []);
  const bundle = `'use strict';\nconst modules = {};\n${parts.join('\n')}\n`;
  if (/<\/?script/i.test(bundle)) throw new Error('程式碼不能包含 script 標籤');
  return bundle;
}

const LEAKS = [
  ['內部網址', /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|[\w-]+\.(?:local|internal))\b/g],
  ['個人路徑', /(?:(?<![\w.])\/(?:home|Users|root)\/|[A-Z]:\\+Users\\)[^\s"']*/g],
  ['金鑰', /\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|Bearer\s+[\w.-]{16,}|eyJ[\w-]{10,}\.[\w-]{10,}\.)|-----BEGIN [A-Z ]*KEY/g],
  ['金鑰', /\b\w*(?:api_?key|secret|password|access_?token)\w*["']?\s*[:=]\s*["'][^"'\s]{8,}["']/gi],
];

const MEDIA = /<script type="text\/plain" id="(asset|raw)-([\w-]+)">data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/=]*)<\/script>\n?/g;
export const mediaTag = (kind, id, { type, bytes }) => `<script type="text/plain" id="${kind}-${id}">data:${type};base64,${bytes.toString('base64')}</script>\n`;
/** HTML 內的圖片與原始檔：[{ kind, id, type, data }]，data 是 base64。 */
export const mediaOf = (html) => [...html.matchAll(MEDIA)].map(([, kind, id, type, data]) => ({ kind, id, type, data }));
/** 圖片與原始檔以外的文字。它們是 base64，不會包含可以閱讀的字串。 */
export const textOf = (html) => html.replace(MEDIA, '');

/** 不能出現在輸出的文字；沒有問題時是空的清單。allowed 是已經確認、可以出現的完整內容。 */
export function findLeaks(html, extra = [], allowed = []) {
  const text = allowed.reduce((rest, part) => rest.replace(part, () => ''), textOf(html));
  const found = LEAKS.flatMap(([label, pattern]) => [...text.matchAll(pattern)].map((match) => `${label}：${match[0].slice(0, 80)}`));
  for (const [label, value] of extra) if (value && text.includes(value)) found.push(`${label}：${value.slice(0, 80)}`);
  return [...new Set(found)];
}

export const embeddedJson = (value) => JSON.stringify(value).replaceAll('<', '\\u003c');

/** 讀回 HTML 內嵌的 JSON。 */
export function readEmbedded(html, id) {
  const start = html.indexOf(`<script type="application/json" id="${id}">`);
  if (start < 0) throw new Error(`HTML 沒有 ${id}`);
  return JSON.parse(html.slice(html.indexOf('>', start) + 1, html.indexOf('</script>', start)));
}
