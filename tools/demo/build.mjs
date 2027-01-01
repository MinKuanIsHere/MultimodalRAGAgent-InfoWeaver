// 從執行中的服務讀取紀錄，產生可以離線開啟的單一 HTML。只使用 GET。
// 用法：BASE_URL=... STORY=... RECORDING=... [EARLIER_URL=...] [RESULTS="..."] [THINKING=0] [OUT=...] node build.mjs
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { NAME } from '../../infoweaver/web/js/config.js';
import { family } from '../../infoweaver/web/js/format.js';
import { createShrinker, pool } from './images.mjs';
import { acceptance, bundleModules, createApi, embeddedJson, findLeaks, keepsThinking, limitsOf, mediaTag, pickJobs, readEmbedded, readResults, usedAssets, withoutThinking } from './lib.mjs';
import { buildSkill } from './skill.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const WEB = join(here, '../../infoweaver/web');
const CACHE = join(here, '../../workspace/demo/previews');
const sha256 = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
const MB = 1e6;
const READERS = 4;
const SHRINKERS = 3; // 同一台機器上的服務可能正在使用，所以不全速處理

/** 這個大小以下、瀏覽器可以直接顯示的原始檔，完整收錄。 */
const SMALL_FILE = 200_000;
const VIEWABLE = new Set(['image', 'audio', 'text']);
/** 完整收錄的檔案保留原本的解析度；引用或看過的畫面要看得清楚；其他預覽在放不下時依序降低。 */
const FULL = { side: 100_000, crf: 18 };
const SHARP = { side: 1600, crf: 28 };
const PREVIEWS = [{ side: 720, crf: 45 }, { side: 640, crf: 45 }, { side: 640, crf: 50 }, { side: 560, crf: 50 }, { side: 480, crf: 52 }, { side: 400, crf: 55 }];
const SAMPLE = 60; // 用多少張圖片估計要從哪一級開始

/** 每張圖片使用的大小與品質，以及代表原圖內容的 key：重新匯入後，同一個 id 的內容可能不同。 */
export function pictureList({ sources, units, exports }, whole, preview) {
  const imported = new Map(sources.map((s) => [s.id, s.import?.finished_at ?? '']));
  const sharp = usedAssets(exports, units);
  return [...new Map(units.filter((u) => u.asset_id).map((u) => [u.asset_id, u.source_id]))].map(([id, source]) => ({
    id, source, key: `${id} ${source} ${imported.get(source)}`, level: whole.has(source) ? FULL : sharp.has(id) ? SHARP : preview,
  }));
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * 較早的問答當時使用的檔案，只有和目前的檔案庫不同的部分：{ runs, sources, units }；全部相同時是 null。
 * 檔案重新匯入後，同一個單元 id 的內容可能不同，所以這些問答要顯示當時交付的證據。
 * 原始檔與畫面必須相同，因為它們只收錄一份；不同時停止。
 */
async function olderVersions(api, earlier, runs, { sources, units }) {
  const now = new Map(sources.map((s) => [s.id, s]));
  const unitsNow = Map.groupBy(units, (u) => u.source_id);
  const before = await earlier.get('sources');
  const changed = (await pool(before, READERS, async (source) => {
    const old = await earlier.get(`sources/${source.id}/units`);
    if (isDeepStrictEqual([source, old], [now.get(source.id), unitsNow.get(source.id) ?? []])) return null;
    if (now.get(source.id)?.sha256 !== source.sha256) throw new Error(`${source.path} 在兩個服務的內容不同，不能放在同一個 Demo`);
    return { source, units: old };
  })).filter(Boolean);
  const pictures = new Set(units.map((u) => u.asset_id));
  await pool([...new Set(changed.flatMap((c) => c.units.map((u) => u.asset_id)).filter(Boolean))], READERS, async (id) => {
    const [mine, theirs] = pictures.has(id) ? await Promise.all([api, earlier].map(async (from) => digest((await from.file(`assets/${encodeURIComponent(id)}`)).bytes))) : [];
    if (!mine || mine !== theirs) throw new Error(`畫面 ${id} 在兩個服務的內容不同，不能放在同一個 Demo`);
  });
  return changed.length ? { runs, sources: changed.map((c) => c.source), units: changed.flatMap((c) => c.units) } : null;
}

/**
 * 讀取並檢查要收錄的紀錄。故事設定的 runs 是要收錄的問答，第一個是預先選取的；沒有指定時使用錄製的那一次。
 * results 是評分輸出的內容，可以省略；故事設定的 unchecked 是還沒有評分的問答，不顯示驗收結果。earlier 是較早的服務，用來讀取 api 沒有的問答。
 */
export async function collect(api, { recording, results, story, earlier }) {
  const [sources, jobList, links] = await Promise.all([api.get('sources'), api.get('jobs'), api.get('links')]);
  const runIds = story.runs ?? [recording.run];
  const checks = results ? acceptance(results, runIds.filter((id) => !story.unchecked?.includes(id))) : null;
  const old = []; // 由較早的服務讀取的問答
  const exported = async (id) => {
    const path = `runs/${encodeURIComponent(id)}/export`;
    const { run, events } = await api.get(path).catch((error) => {
      if (!earlier || error.status !== 404) throw error;
      old.push(id);
      return earlier.get(path);
    });
    return { run, events };
  };
  const [exports, jobs, lists] = await Promise.all([
    Promise.all(runIds.map(exported)),
    pool(pickJobs(jobList, recording.uploads), READERS, async (job) => ({ job, events: await api.jobEvents(job.id) })),
    pool(sources, READERS, (s) => api.get(`sources/${s.id}/units`)),
  ]);
  const units = lists.flat();
  const ids = new Set(units.map((u) => u.id));
  const lost = links.filter((link) => link.ends.some((end) => !ids.has(end.unit_id)));
  if (lost.length) throw new Error(`${lost.length} 個 link 的依據不在檔案庫內：${lost[0].id}`);
  const older = old.length ? await olderVersions(api, earlier, runIds.filter((id) => old.includes(id)), { sources, units }) : null;
  const unfinished = exports.find(({ run }) => run.status === 'running');
  if (unfinished) throw new Error(`${unfinished.run.id} 還沒有結束`);
  const uploads = recording.uploads.map((upload) => {
    const recorded = jobs.find(({ job }) => job.id === upload.job);
    const source = recorded?.events.find((e) => e.type === 'source.finished')?.payload.source_id;
    if (!sources.some((s) => s.id === source)) throw new Error(`找不到上傳的檔案：${upload.name}`);
    return { ...upload, source };
  });
  return { sources, units, links, exports, jobs, uploads, checks, older };
}

/** 哪些檔案完整收錄：上傳的檔案，以及可以直接顯示的小檔案。公開版是全部。 */
export function wholeFiles(sources, uploads, story) {
  const uploaded = new Set(uploads.map((u) => u.source));
  return new Set(sources.filter((s) => story.public || uploaded.has(s.id) ||s.size <= SMALL_FILE && VIEWABLE.has(family(s.media_type).id)).map((s) => s.id));
}

const attribute = (text) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#6D3BD2"/><path d="M8 11h16M8 21h16M11 8v16M21 8v16" stroke="#fff" stroke-width="3" stroke-linecap="round"/></svg>';

/** 說明與分享用的文字。只有公開版可以被搜尋引擎收錄。 */
function metaTags(story) {
  const title = NAME.join(' ');
  const named = (attributeName, items) => items.map(([name, content]) => `<meta ${attributeName}="${name}" content="${attribute(content)}">`);
  return [
    ...story.public ? [] : ['<meta name="robots" content="noindex">'],
    ...story.description ? [
      ...named('name', [['description', story.description], ['twitter:card', 'summary'], ['twitter:title', title], ['twitter:description', story.description]]),
      ...named('property', [['og:type', 'website'], ['og:title', title], ['og:description', story.description]]),
    ] : [],
  ].join('\n');
}

/** 回傳 [圖片以前的內容, ...圖片與原始檔, 最後的程式]。 */
function assemble(bundle, extra, media) {
  const script = bundleModules(join(here, 'site.js'));
  const style = [join(WEB, 'styles.css'), join(here, 'site.css')].map((path) => readFileSync(path, 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\/\s*/g, '');
  if (/<\/style/i.test(style)) throw new Error('樣式不能包含 style 標籤');
  const csp = `default-src 'none'; script-src ${sha256(script)}; style-src ${sha256(style)}; img-src data:; media-src data:; base-uri 'none'; form-action 'none'`;
  return [`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${NAME.join(' ')}</title>
${metaTags(extra.story)}
<link rel="icon" href="data:image/svg+xml;base64,${Buffer.from(ICON).toString('base64')}">
<style>${style}</style>
</head>
<body>
<div id="app"><p class="boot">Loading…</p></div>
<noscript><p class="boot">This page needs JavaScript.</p></noscript>
<script type="application/json" id="iw-export">${embeddedJson(bundle)}</script>
<script type="application/json" id="iw-story">${embeddedJson(extra)}</script>
`, ...media, `<script>${script}</script>
</body>
</html>
`];
}

/**
 * thinking 是 false 時，不收錄模型的思考文字。results 可以是多個檔案。
 * earlierUrl 是較早的服務，用來讀取 baseUrl 沒有的問答。
 */
export async function buildDemo({ baseUrl, earlierUrl, story: storyPath, recording: recordingPath, results, thinking: wanted, out, cache = CACHE, log = () => {} }) {
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const story = read(storyPath);
  const thinking = keepsThinking(story, wanted);
  if (!story.label) throw new Error('故事設定沒有 label：上方的標示要說明資料是否可以散布');
  const { limit, target } = limitsOf(story);
  const recording = read(recordingPath);
  if (!recording.run) throw new Error('錄製沒有完成：沒有問答的紀錄');
  const base = baseUrl.replace(/\/+$/, '');
  const api = createApi(base);
  const skill = buildSkill();
  const found = await collect(api, { recording, results: readResults(results), story, earlier: earlierUrl && createApi(earlierUrl.replace(/\/+$/, '')) });
  const { sources, units, links, exports, jobs, uploads, checks, older } = found;
  if (story.question && story.question !== exports[0].run.question) throw new Error(`故事設定的問題和錄製的問題不同：${exports[0].run.question}`);
  const runs = thinking ? exports : exports.map(({ run, events }) => ({ run, events: withoutThinking(events) }));
  log(`讀取 ${sources.length} 個檔案、${units.length} 個單元、${links.length} 個 link、${runs.length} 個問答`);
  if (older) log(`${older.runs.length} 個問答在重新匯入以前執行：另外收錄當時的 ${older.sources.length} 個檔案、${older.units.length} 個單元`);

  const whole = wholeFiles(sources, uploads, story);
  const marked = (list) => list.map((s) => (whole.has(s.id) ? s : { ...s, preview: true }));
  const shrink = createShrinker(cache);
  const originals = new Map(); // 抽樣的原圖會用很多次，只讀取一次
  const load = (id) => originals.get(id) ?? api.file(`assets/${encodeURIComponent(id)}`).then(({ bytes: original }) => original);
  /** 這些圖片的內嵌內容：[{ id, source, width, height, tag }]。 */
  const embed = (pictures) => pool(pictures, SHRINKERS, async ({ id, source, key, level }) => {
    const picture = await shrink(key, () => load(id), level);
    return { id, source, width: picture.width, height: picture.height, tag: mediaTag('asset', id, picture) };
  });
  const weigh = (parts) => parts.reduce((sum, part) => sum + Buffer.byteLength(part), 0);

  const base64 = await pool([...whole], READERS, async (id) => mediaTag('raw', id, await api.file(`sources/${id}/raw`)));
  const at = (level) => pictureList(found, whole, PREVIEWS[level]);
  const isPreview = (picture) => PREVIEWS.includes(picture.level);
  const fixed = await embed(at(0).filter((p) => !isPreview(p))); // 不隨預覽縮小的圖片
  const documentAt = (level, pictures) => assemble({
    sources: marked(sources), units, links, runs, jobs, uploads, checks, older: older && { ...older, sources: marked(older.sources) },
    assets: pictures.map(({ id, source, width, height }) => ({ id, source_id: source, width, height })),
  }, { story, meta: { built_at: new Date().toISOString(), thinking, preview: PREVIEWS[level] }, skill }, [...base64, ...pictures.map((p) => p.tag)]);

  // 全部的原圖約 1 GB，所以先以抽樣估計從哪一級開始，再處理全部。
  const previews = at(0).filter(isPreview);
  const step = Math.max(1, Math.floor(previews.length / SAMPLE));
  const chosen = new Set(previews.filter((_, i) => i % step === 0).map((p) => p.id));
  const rest = weigh(documentAt(0, fixed));
  let level = 0;
  for (; level < PREVIEWS.length - 1 && previews.length > SAMPLE; level += 1) {
    const sample = at(level).filter((p) => chosen.has(p.id));
    await pool(sample.filter((p) => !originals.has(p.id)), READERS, async ({ id }) => originals.set(id, await load(id)));
    const estimate = rest + weigh((await embed(sample)).map((p) => p.tag)) / sample.length * previews.length;
    log(`預覽最長邊 ${PREVIEWS[level].side} px、crf ${PREVIEWS[level].crf}：估計 ${(estimate / MB).toFixed(1)} MB`);
    if (estimate < target * MB) break;
  }
  let html;
  let bytes;
  for (; ; level += 1) {
    html = documentAt(level, [...fixed, ...await embed(at(level).filter(isPreview))]);
    bytes = weigh(html);
    if (previews.length) log(`預覽最長邊 ${PREVIEWS[level].side} px、crf ${PREVIEWS[level].crf}：${(bytes / MB).toFixed(1)} MB`);
    if (bytes < target * MB || !previews.length || level === PREVIEWS.length - 1) break;
  }
  if (bytes >= limit * MB) throw new Error(`檔案 ${(bytes / MB).toFixed(1)} MB，降低預覽的解析度後仍超過 ${limit} MB`);
  const leaks = findLeaks(html[0] + html.at(-1), [['服務網址', new URL(base).host]], [embeddedJson(skill)]);
  if (leaks.length) throw new Error(`輸出包含不能公開的文字，沒有寫入檔案：\n${leaks.join('\n')}`);

  const path = resolve(out ?? join(here, '../../workspace/demo/infoweaver-demo.html'));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, html.join(''));
  return { path, bytes, bundle: readEmbedded(html[0], 'iw-export'), sharp: usedAssets(exports, units).size, whole: whole.size };
}

/** 產生與比對使用相同的環境變數。RESULTS 可以是用空白分開的多個檔案。 */
export const fromEnvironment = ({ BASE_URL, EARLIER_URL, RECORDING, RESULTS, THINKING } = process.env) => ({
  baseUrl: BASE_URL, earlierUrl: EARLIER_URL || undefined, recording: RECORDING,
  results: RESULTS?.trim() ? RESULTS.trim().split(/\s+/) : undefined, thinking: THINKING ? THINKING !== '0' : undefined,
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { STORY = join(here, 'stories/public.json'), OUT } = process.env;
  try {
    const settings = fromEnvironment();
    if (!settings.baseUrl || !settings.recording) throw new Error('請用 BASE_URL 指定執行中的服務，用 RECORDING 指定錄製的結果');
    const { path, bytes, bundle, sharp, whole } = await buildDemo({ ...settings, story: STORY, out: OUT || undefined, log: console.log });
    console.log(`${path}\n${(bytes / MB).toFixed(2)} MB：${bundle.runs.length} 個問答、${bundle.sources.length} 個檔案（${whole} 個完整）、${bundle.units.length} 個單元、${bundle.links.length} 個 link、${bundle.assets.length} 個畫面（${sharp} 個被引用或看過）`);
  } catch (error) {
    console.error(`無法產生 Demo：${error.message}`);
    process.exitCode = 1;
  }
}
