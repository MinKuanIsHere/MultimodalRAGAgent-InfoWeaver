// 原始檔案檢視器：依證據的 locator 跳到頁碼、時間點、區域或段落。
import { h, icon, replace } from './dom.js';
import { clock, family, fileName, locatorLabel, number } from './format.js';
import { button, failure, loading, notice } from './ui.js';

const TEXT_LIMIT = 200_000;
const missing = (text) => h('div', { class: 'picture missing' }, text);

/** 圖片加上區域框。region 是原圖像素，圖片載入後換算成百分比；圖片縮小過時，size 是原圖的寬高。 */
export function picture(url, { region, alt = '', size } = {}) {
  if (!url) return missing('This picture is not included in the demo');
  const box = h('div', { class: 'region', hidden: true });
  const frame = h('div', { class: 'picture' });
  const img = h('img', {
    alt,
    onload: () => {
      if (!Array.isArray(region) || region.length !== 4) return;
      const [w, ht] = size ?? [img.naturalWidth, img.naturalHeight];
      const [x, y, rw, rh] = region.map(Number);
      const percent = (value, total) => `${Math.min(100, Math.max(0, (value / total) * 100))}%`;
      Object.assign(box.style, {
        left: percent(x, w), top: percent(y, ht),
        width: percent(Math.min(rw, w - x), w), height: percent(Math.min(rh, ht - y), ht),
      });
      box.hidden = false;
      frame.dispatchEvent(new CustomEvent('region', { detail: box }));
    },
    onerror: () => replace(frame, missing('The picture could not be loaded')),
  });
  img.src = url;
  frame.append(img, box);
  return frame;
}

/** 證據的畫面。 */
export const assetPicture = (data, id, options) => picture(data.assetUrl(id), { size: data.assetSize?.(id), ...options });

/** 只捲動檢視器本身，不移動整個頁面。 */
function reveal(container, target) {
  const offset = target.getBoundingClientRect().top - container.getBoundingClientRect().top;
  container.scrollTop += offset - Math.max(24, (container.clientHeight - target.offsetHeight) / 2);
}

function pdfView(data, source, units, { stage, tools, setPage, select }) {
  const pages = new Map();
  // image 單元的畫面可能只是頁面中的一張圖，所以不拿來代表整頁。
  for (const unit of [...units].sort((a, b) => (b.kind === 'page') - (a.kind === 'page'))) {
    const { page } = unit.locator ?? {};
    if (page && unit.asset_id && unit.kind !== 'image' && !pages.has(page)) pages.set(page, unit.asset_id);
  }
  const last = units.reduce((max, u) => Math.max(max, u.locator?.page ?? 1), 1);
  let current = 1;
  const label = h('span', { class: 'page-label', 'aria-live': 'polite' });
  /** 換頁時，旁邊的內容也移到這一頁的第一個單元。沒有單元的頁面只換畫面。 */
  const turn = (page) => {
    const unit = units.find((u) => u.locator?.page === page);
    if (unit) select(unit);
    else show({ locator: { page } });
  };
  const previous = button('', () => turn(current - 1), { iconName: 'left', 'aria-label': 'Previous page' });
  const next = button('', () => turn(current + 1), { iconName: 'right', 'aria-label': 'Next page' });
  tools.append(previous, label, next);

  function show(unit) {
    const { page = 1, region } = unit?.locator ?? {};
    current = Math.min(last, Math.max(1, page));
    label.textContent = `Page ${current} / ${last}`;
    previous.disabled = current <= 1;
    next.disabled = current >= last;
    setPage(current);
    const asset = unit?.asset_id ?? pages.get(current);
    const url = data.rawUrl(source.id);
    const name = `${fileName(source.path)}, page ${current}`;
    if (asset) {
      const view = assetPicture(data, asset, { region, alt: name });
      view.addEventListener('region', (event) => reveal(stage, event.detail));
      stage.scrollTop = 0;
      replace(stage, view);
    } else if (source.status === 'failed') {
      replace(stage, missing('The import failed, so there is no page to show.'));
    } else if (url && data.mode === 'live') {
      replace(stage, h('iframe', { class: 'pdf', title: name, src: `${url}#page=${current}` }));
    } else {
      replace(stage, missing(data.mode === 'embedded' ? `Page ${current} is not included in the demo` : `Page ${current} has no picture`));
    }
  }
  return show;
}

function imageView(data, source, units, { stage }) {
  const asset = units.find((u) => u.asset_id)?.asset_id;
  return (unit) => {
    const id = unit?.asset_id ?? asset;
    const options = { region: unit?.locator?.region, alt: fileName(source.path) };
    const view = id ? assetPicture(data, id, options) : picture(data.rawUrl(source.id), options);
    view.addEventListener('region', (event) => reveal(stage, event.detail));
    replace(stage, view);
  };
}

function mediaView(data, source, units, { stage, select }) {
  const url = data.rawUrl(source.id);
  const isVideo = family(source.media_type).id === 'video';
  const problem = h('div');
  const player = url && h(isVideo ? 'video' : 'audio', {
    controls: true, preload: 'metadata', 'aria-label': fileName(source.path),
    onerror: () => replace(problem, notice('orange', `The browser cannot play this file.${units.some((u) => u.asset_id) ? ' The key frames are still shown.' : ''}`)),
  });
  const timed = units.filter((u) => u.locator?.t_start !== undefined);
  const track = h('div', { class: 'track', role: 'group', 'aria-label': 'Evidence by time' }, timed.map((u) => h('button', {
    type: 'button', class: 'mark', dataset: { unit: u.id }, onclick: () => select(u),
  }, clock(u.locator.t_start))));
  const still = h('div');
  const absent = !player && !timed.some((u) => u.asset_id) && missing('The recording is not included in the demo.');
  replace(stage, player, absent, problem, timed.length > 0 && track, still);
  if (player) player.src = url;

  return (unit) => {
    const { t_start: start, region } = unit?.locator ?? {};
    for (const mark of track.children) {
      const active = mark.dataset.unit === unit?.id;
      mark.toggleAttribute('aria-current', active);
      if (active) track.scrollLeft = mark.offsetLeft - track.offsetLeft - track.clientWidth / 2;
    }
    if (player && start !== undefined) {
      const seek = () => { player.pause(); player.currentTime = start; };
      if (player.readyState >= 1) seek();
      else player.addEventListener('loadedmetadata', seek, { once: true });
    }
    const asset = unit?.asset_id ?? (player ? null : timed.find((u) => u.asset_id)?.asset_id);
    replace(still, asset && h('figure', {},
      h('figcaption', {}, `Key frame · ${locatorLabel(unit?.locator)}`),
      assetPicture(data, asset, { region, alt: `${fileName(source.path)}, ${locatorLabel(unit?.locator)}` })));
  };
}

function textView(data, source, units, { stage }) {
  let content = null;
  let wanted = null;
  const paint = () => {
    if (content === null) return;
    const { text = '', locator } = wanted ?? {};
    let start = text ? content.indexOf(text) : -1;
    let length = text.length;
    if (start < 0 && locator?.heading) {
      start = content.indexOf(locator.heading);
      length = locator.heading.length;
    }
    const mark = start >= 0 && h('mark', {}, content.slice(start, start + length));
    replace(stage, h('pre', { class: 'raw-text' }, mark ? [content.slice(0, start), mark, content.slice(start + length)] : content));
    if (mark) reveal(stage, mark);
  };
  const load = async () => {
    replace(stage, loading());
    try {
      const raw = await data.getRawText(source.id);
      content = raw.length > TEXT_LIMIT ? `${raw.slice(0, TEXT_LIMIT)}\n\n(Long file: only the first ${number(TEXT_LIMIT)} characters are shown.)` : raw;
      paint();
    } catch (error) {
      replace(stage, failure(error, load));
    }
  };
  load();
  return (unit) => { wanted = unit; paint(); };
}

/** 瀏覽器不能顯示的格式，例如 Word。內容在旁邊的 Evidence 與 Markdown；檔案內的圖片仍可顯示。 */
function otherView(data, source, units, { stage }) {
  return (unit) => {
    if (unit?.asset_id) replace(stage, assetPicture(data, unit.asset_id, { region: unit.locator?.region, alt: locatorLabel(unit.locator) }));
    else {
      replace(stage, missing(!data.rawUrl(source.id) ? 'The original file is not included in the demo.'
        : `The browser cannot show this format. Read the converted content in Evidence or Markdown${data.mode === 'live' ? ', or download the original' : ''}.`));
    }
  };
}

const VIEWS = { pdf: pdfView, image: imageView, video: mediaView, audio: mediaView, text: textView, other: otherView };
// 其他格式（例如 HTML、SVG）可能包含程式碼，只提供下載，不在瀏覽器開啟。
const OPENABLE = /^(application\/pdf|image\/(png|jpeg|gif|webp|bmp)|video\/|audio\/)/;

/** 回傳 { node, show(unit) }；show 不帶參數時顯示檔案開頭。 */
export function createViewer(data, source, units, { onSelect } = {}) {
  const stage = h('div', { class: 'stage', tabindex: 0, role: 'group', 'aria-label': 'Original file' });
  const tools = h('div', { class: 'tools' });
  const rawUrl = data.rawUrl(source.id);
  const link = rawUrl && data.mode === 'live' && (OPENABLE.test(source.media_type ?? '')
    ? h('a', { class: 'btn', href: rawUrl, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), 'Open original')
    : h('a', { class: 'btn', href: rawUrl, download: fileName(source.path) }, icon('external'), 'Download original'));
  const setPage = (page) => { if (link) link.href = `${rawUrl}#page=${page}`; };
  const note = data.previewNote?.(source.id);
  const kind = family(source.media_type).id;
  // 沒有畫面可以顯示時，把空間留給轉換後的內容。
  const brief = kind === 'audio' || kind === 'other' && !units.some((u) => u.asset_id);
  const show = VIEWS[kind](data, source, units, {
    stage, tools, setPage, select: (unit) => (onSelect ? onSelect(unit) : show(unit)),
  });
  return {
    node: h('div', { class: `viewer${brief ? ' brief' : ''}` }, h('div', { class: 'viewer-bar' }, tools, note && h('span', { class: 'tag preview-note' }, note), link), stage),
    show,
  };
}
