// 把產生的 HTML 和 API 的紀錄逐項比對，並確認沒有收錄清單以外的內容。只使用 GET。
// 用法：環境變數和 build.mjs 相同，公開版可以再用 PRIVATE 指定私人版的 HTML：node verify.mjs <Demo 的 HTML>
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createEmbeddedData } from '../../infoweaver/web/js/data.js';
import { collect, fromEnvironment, pictureList, wholeFiles } from './build.mjs';
import { createShrinker, pool } from './images.mjs';
import { NEVER, createApi, embeddedJson, findLeaks, keepsThinking, limitsOf, mediaOf, mentionsAny, neverNames, readEmbedded, readResults, textOf, usedAssets, withoutThinking } from './lib.mjs';
import { buildSkill } from './skill.mjs';

const STORIES = fileURLToPath(new URL('stories/', import.meta.url));

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** 字串在內嵌 JSON 中的樣子。 */
const escaped = (text) => embeddedJson(text).slice(1, -1);

/** 一段文字的抽查片段：每 200 個字取 size 個，太短的不算。 */
const probesOf = (text, size = 40) => Array.from({ length: Math.ceil(text.length / 200) }, (_, i) => text.slice(i * 200, i * 200 + size)).filter((part) => part.trim().length >= 30);
/** 不同的檔案也會有相同的常用詞（例如 mp3）與圖片描述的開頭，所以太短的搜尋文字不比對，證據使用較長的片段。 */
const SHORT = 6;
const EVIDENCE_PROBE = 80;

/**
 * 公開版不能出現的內容。不開啟私人版也知道的：私人故事設定的問題與 run id，以及設定檔列出的名稱。
 * 有私人版的 HTML 時，再加上它的檔名、各種 id、問題、答案、搜尋文字、證據與圖片。回傳 [{ label, count, found }]。
 */
export function privateTraces(html, { stories, never, privateHtml }) {
  const text = textOf(html);
  const lower = text.toLowerCase();
  const list = (label, values, seen = (value) => text.includes(escaped(value))) => {
    const unique = [...new Set(values.filter(Boolean))];
    return { label, count: unique.length, found: unique.filter(seen) };
  };
  const result = [
    list('不能出現的名稱', never, (value) => lower.includes(value.toLowerCase())),
    list('私人故事設定的問題與 run id', stories.flatMap((s) => [s.question, ...s.runs ?? []])),
  ];
  if (!privateHtml) return result;
  const bundle = readEmbedded(privateHtml, 'iw-export');
  const sources = [...bundle.sources, ...bundle.older?.sources ?? []];
  const calls = bundle.runs.flatMap(({ events }) => events.filter((e) => e.type === 'tool.called').map((e) => e.payload.args));
  const mine = new Set(mediaOf(html).map((m) => hash(m.data)));
  return [...result,
    list('檔名與路徑', sources.flatMap((s) => [s.path, s.path.split('/').at(-1)])),
    list('檔案、畫面、匯入與問答的 id', [...sources.map((s) => s.id), ...bundle.assets.map((a) => a.id), ...bundle.jobs.map((j) => j.job.id), ...bundle.runs.map((r) => r.run.id)]),
    list('問題與搜尋文字', [...bundle.runs.map((r) => r.run.question), ...calls.map((args) => args.query).filter((query) => query?.length >= SHORT)]),
    list('答案的片段', bundle.runs.flatMap((r) => probesOf(r.run.answer ?? ''))),
    list('證據的片段', [...bundle.units, ...bundle.older?.units ?? []].flatMap((u) => probesOf(u.text, EVIDENCE_PROBE))),
    list('思考文字的片段', bundle.runs.flatMap((r) => r.events.flatMap((e) => probesOf(e.payload.thinking ?? '')))),
    list('圖片與原始檔', mediaOf(privateHtml).map((m) => hash(m.data)), (value) => mine.has(value)),
  ];
}

/**
 * 回傳 [{ ok, label }]。thinking 是 false 時，檔案不能包含任何思考文字。
 * privatePath 是私人版的 HTML；公開版有指定時，逐項確認沒有它的內容。
 */
export async function verifyDemo({ baseUrl, earlierUrl, path, story: storyPath, recording: recordingPath, results: resultPaths, thinking: wantedThinking, privatePath }) {
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
  const base = baseUrl.replace(/\/+$/, '');
  const api = createApi(base);
  const html = readFileSync(path, 'utf8');
  const bundle = readEmbedded(html, 'iw-export');
  const extra = readEmbedded(html, 'iw-story');
  const media = mediaOf(html);
  const results = [];
  const check = (ok, label) => results.push({ ok: Boolean(ok), label });

  const recording = read(recordingPath);
  const story = read(storyPath);
  const thinking = keepsThinking(story, wantedThinking);
  const wanted = await collect(api, { recording, results: readResults(resultPaths), story, earlier: earlierUrl && createApi(earlierUrl.replace(/\/+$/, '')) });
  const { checks, older } = wanted;

  // 檔案、單元與 Markdown。
  const unmarked = (list) => list.map(({ preview, ...source }) => source);
  const plain = unmarked(bundle.sources);
  check(isDeepStrictEqual(bundle.older && { ...bundle.older, sources: unmarked(bundle.older.sources) }, older), older
    ? `${older.runs.length} 個較早的問答：當時的 ${older.sources.length} 個檔案與 ${older.units.length} 個單元和較早的服務相同，原始檔與畫面沒有改變` : '所有問答都使用目前的檔案庫');
  check(isDeepStrictEqual(plain, wanted.sources),`${plain.length} 個檔案的資訊與匯入數字和 API 相同，沒有清單以外的檔案`);
  check(isDeepStrictEqual(bundle.units, wanted.units), `${bundle.units.length} 個證據單元和 API 相同`);
  check(isDeepStrictEqual(bundle.links, wanted.links), `${bundle.links?.length ?? 0} 個 link 的類型、理由與兩端的依據和 API 相同`);
  const data = createEmbeddedData(bundle);
  const markdown = await pool(wanted.sources, 6, async (s) => {
    // API 可能回傳 JSON 或純文字，和網頁的讀取方式相同。
    const text = await api.text(`sources/${s.id}/markdown`);
    let expected = text;
    try { const body = JSON.parse(text); expected = typeof body === 'string' ? body : body.markdown ?? text; } catch { /* 純文字 */ }
    return await data.getMarkdown(s.id) === expected ? null : s.path;
  });
  check(!markdown.some(Boolean), `${markdown.length} 個檔案的 Markdown 和 API 逐字相同${markdown.some(Boolean) ? `，但 ${markdown.filter(Boolean).length} 個不同` : ''}`);

  // 問答與匯入的事件。
  for (const [i, { run, events }] of wanted.exports.entries()) {
    const mine = bundle.runs[i];
    const kept = thinking ? events : withoutThinking(events);
    const calls = events.filter((e) => e.type === 'tool.called').length;
    check(isDeepStrictEqual(mine?.run, run), `${run.id}：答案、${run.citations.length} 個引用、狀態、時間與用量和 API 相同`);
    check(isDeepStrictEqual(mine?.events, kept), `${run.id}：${events.length} 個事件（${calls} 次工具呼叫）的順序、時間與內容和 API 相同${thinking ? '' : '，只移除了思考文字'}`);
  }
  check(bundle.runs.length === wanted.exports.length, `只有指定的 ${wanted.exports.length} 個問答`);
  check(isDeepStrictEqual(bundle.jobs, wanted.jobs), `${bundle.jobs.length} 次匯入的 ${bundle.jobs.reduce((n, j) => n + j.events.length, 0)} 個事件和 API 相同`);
  check(isDeepStrictEqual(bundle.uploads, wanted.uploads), `${bundle.uploads.length} 個檔案的上傳時間與大小和錄製結果相同`);
  check(isDeepStrictEqual(bundle.checks, checks), checks ? `${Object.keys(checks).length} 題的驗收結果和評分輸出相同` : '沒有驗收結果');

  // 圖片與原始檔：完整收錄的原始檔逐位元組相同，其他的標示為預覽。
  const whole = wholeFiles(wanted.sources, wanted.uploads, story);
  const sharp = usedAssets(wanted.exports, wanted.units);
  check(bundle.sources.every((s) => Boolean(s.preview) !== whole.has(s.id)), `${wanted.sources.length - whole.size} 個檔案標示為預覽，${whole.size} 個完整收錄`);
  const owner = new Map(wanted.units.filter((u) => u.asset_id).map((u) => [u.asset_id, u.source_id]));
  const ids = (kind) => media.filter((m) => m.kind === kind).map((m) => m.id).sort();
  check(isDeepStrictEqual(ids('asset'), [...owner.keys()].sort()) && isDeepStrictEqual(ids('raw'), [...whole].sort()), `圖片 ${owner.size} 張、原始檔 ${whole.size} 個，和清單完全相同，沒有多也沒有少`);
  const raws = media.filter((m) => m.kind === 'raw');
  const byId = new Map(wanted.sources.map((s) => [s.id, s]));
  check(raws.every((m) => hash(Buffer.from(m.data, 'base64')) === byId.get(m.id).sha256), `${raws.length} 個完整原始檔的 sha256 和 API 相同，包含上傳的 ${wanted.uploads.length} 個`);
  const pictures = new Map(media.filter((m) => m.kind === 'asset').map((m) => [m.id, m]));
  const sizes = new Map(bundle.assets.map((a) => [a.id, a]));
  // 從 API 的原圖重新產生一次，不使用快取，結果必須逐位元組相同。預覽的原圖共約 1 GB，所以只抽查。
  const list = pictureList(wanted, whole, extra.meta.preview)
    .filter(({ id, source }) => whole.has(source) || sharp.has(id) || owner.size < 100 || parseInt(hash(id).slice(0, 4), 16) % 40 === 0);
  const fresh = mkdtempSync(join(tmpdir(), 'iw-verify-'));
  try {
    const shrink = createShrinker(fresh);
    const wrong = (await pool(list, 3, async ({ id, key, level }) => {
      const { type, bytes, width, height } = await shrink(key, async () => (await api.file(`assets/${id}`)).bytes, level);
      const [size, picture] = [sizes.get(id), pictures.get(id)];
      return size?.width === width && size.height === height && picture?.type === type && picture.data === bytes.toString('base64') ? null : id;
    })).filter(Boolean);
    check(!wrong.length, `由 API 的原圖重新產生 ${list.length} 張圖片，內容與寬高相同：完整收錄的檔案、被引用或看過的 ${sharp.size} 張，以及抽查的預覽${wrong.length ? `，但 ${wrong.slice(0, 3).join('、')} 不同` : ''}`);
  } finally {
    rmSync(fresh, { recursive: true });
  }

  // 說明文字。
  check(isDeepStrictEqual(extra.story, story),'說明文字和故事設定檔相同');
  let skill = null;
  try { skill = buildSkill(); } catch { /* 下面會標示 */ }
  check(skill && isDeepStrictEqual(extra.skill, skill), 'Skill 頁的指令、工具與狀態和 README、SKILL.md 一致');

  // 外洩。
  const text = textOf(html);
  const notesOf = (exports) => exports.flatMap(({ events }) => events.filter((e) => e.type === 'model.called' && e.payload.thinking).map((e) => e.payload.thinking));
  check(extra.meta.thinking === thinking, `頁面的說明和收錄的內容一致：${thinking ? '有' : '沒有'}思考文字`);
  const notes = notesOf(wanted.exports);
  if (thinking) {
    const cut = wanted.exports.flatMap(({ events }) => events.filter((e) => e.payload?.thinking_truncated)).length;
    check(isDeepStrictEqual(notesOf(bundle.runs), notes), `${notes.length} 段思考文字的順序與內容和 API 逐字相同，其中 ${cut} 段在錄製時已經截斷`);
  } else {
    // 思考文字可能照抄檔案或問題；API 上應該收錄的內容也有同一段文字時，不能代表外洩。
    const recorded = JSON.stringify([wanted.units, wanted.exports.map(({ run, events }) => [run, withoutThinking(events)])]);
    let probes = 0;
    const leaked = notes.flatMap((note) => probesOf(note)).filter((part) => (probes += 1) && text.includes(escaped(part)) && !recorded.includes(JSON.stringify(part).slice(1, -1)));
    check(!leaked.length && !/"thinking(?:_truncated)?":(?!false)/.test(text), `沒有原始思考文字：${notes.length} 段共比對 ${probes} 處${leaked.length ? `，但出現 ${leaked.length} 處` : ''}`);
  }
  const leaks = findLeaks(html, [['服務網址', new URL(base).host]], skill ? [embeddedJson(skill)] : []);
  check(!leaks.length, `沒有金鑰、個人路徑或內部網址（Skill 頁的連線指令除外）${leaks.length ? `，但出現 ${leaks.slice(0, 5).join('；')}` : ''}`);
  // 說明不能提到名單上的名稱。紀錄是真實的原始資料，出現時只列出位置，不改寫。
  const never = neverNames();
  const mentions = (value, place) => {
    if (typeof value === 'string') return mentionsAny(value, never.everywhere) ? [place] : [];
    return value && typeof value === 'object' ? Object.entries(value).flatMap(([key, item]) => mentions(item, `${place}.${item?.id ?? item?.run?.id ?? item?.job?.id ?? key}`)) : [];
  };
  const inRecords = mentions(bundle, 'bundle');
  const outside = mentionsAny(text.replace(/<script type="application\/json" id="iw-export">[\s\S]*?<\/script>/, ''), never.everywhere);
  if (never.everywhere.length) check(!outside, `說明與程式沒有提到名單上的名稱；紀錄的原始資料中出現 ${inRecords.length} 處${inRecords.length ? `：${inRecords.slice(0, 10).join('、')}` : ''}`);
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? '';
  check(csp.startsWith("default-src 'none'") && !/connect-src|https?:|\*|unsafe/.test(csp), `Content-Security-Policy 不允許連線：${csp.replace(/'sha256-[^']+'/g, 'sha256')}`);
  const megabytes = Buffer.byteLength(html) / 1e6;
  const { limit } = limitsOf(story);
  check(megabytes < limit, `檔案 ${megabytes.toFixed(2)} MB，小於 ${limit} MB`);

  if (story.public) {
    const head = html.slice(0, html.indexOf('</head>'));
    const missing = ['<title>', 'name="description"', 'property="og:title"', 'property="og:description"', 'rel="icon" href="data:image/'].filter((part) => !head.includes(part));
    check(!missing.length && !/(?:href|src|content)="https?:/.test(head.replace(/<meta http-equiv[^>]*>/, '')), `有標題、說明、分享文字與圖示，都不引用外部資源${missing.length ? `，但缺少 ${missing.join('、')}` : ''}`);
    const stories = readdirSync(STORIES).filter((name) => name.endsWith('.json') && name !== NEVER).map((name) => read(join(STORIES, name))).filter((s) => !s.public);
    check(!/private demo|not for redistribution/i.test(text), '沒有私人版的標示');
    for (const { label, count, found } of privateTraces(html, { stories, never: [...never.public, ...never.everywhere], privateHtml: privatePath && readFileSync(privatePath, 'utf8') })) {
      check(!found.length, `沒有私人版的內容，${label}：比對 ${count} 項${found.length ? `，但出現 ${found.length} 項：${found.slice(0, 3).join('；').slice(0, 200)}` : ''}`);
    }
  }
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { STORY, PRIVATE } = process.env;
    const settings = fromEnvironment();
    if (!settings.baseUrl || !STORY || !settings.recording || !process.argv[2]) throw new Error('用法：BASE_URL=... STORY=... RECORDING=... node verify.mjs <Demo 的 HTML>');
    const checks = await verifyDemo({ ...settings, path: process.argv[2], story: STORY, privatePath: PRIVATE || undefined });
    for (const { ok, label } of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
    if (!PRIVATE && JSON.parse(readFileSync(STORY, 'utf8')).public) console.log('略過 和私人版的 HTML 比對：沒有指定 PRIVATE');
    process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
  } catch (error) {
    console.error(`無法比對：${error.message}`);
    process.exitCode = 1;
  }
}
