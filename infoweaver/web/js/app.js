// 外框與 hash router：側欄、內容、固定在底部的區域和右側面板。
import { NAME } from './config.js';
import { h, replace } from './dom.js';
import { AGENTS, count, elapsed, lookup, secondsSince } from './format.js';
import { createLinks, sourceHash } from './links.js';
import { askPage, createComposer } from './pages/ask.js';
import { methodsPage } from './pages/methods.js';
import { overviewPage } from './pages/overview.js';
import { sourcesPage } from './pages/sources.js';
import { createPanel } from './panel.js';
import { createSidebar } from './sidebar.js';
import { notice } from './ui.js';
import { createUpdates } from './updates.js';
import { createUploads } from './uploads.js';

const PAGES = {
  overview: { title: 'Overview', render: overviewPage },
  methods: { title: 'Methods', render: methodsPage },
  sources: { title: 'Sources', render: sourcesPage },
  ask: { title: 'Questions', render: askPage },
};
// 舊版的 Runs 已經併入問答，網址仍可使用。
const ALIASES = { runs: 'ask' };

function parseHash(pages = PAGES) {
  const [path, search] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, id] = path.split('/');
  const wanted = ALIASES[name] ?? name;
  let decoded = null;
  try { decoded = id ? decodeURIComponent(id) : null; } catch { /* 網址格式錯誤時顯示頁面本身 */ }
  return { name: Object.hasOwn(pages, wanted) ? wanted : 'overview', id: decoded, query: new URLSearchParams(search) };
}

/** 從別處開始的問答與匯入各朗讀一次。第一次載入的項目、正在看的問答和自己上傳的檔案不朗讀。 */
function createAnnouncer(node, uploads) {
  let known = null;
  return ({ runs, jobs }) => {
    const items = [
      ...runs.map((run) => [run.id, `New question from ${lookup(AGENTS, run.agent).label}: ${run.question}`]),
      ...jobs.map((job) => [job.id, `New import, ${count(job.total ?? 0, 'file')}`]),
    ];
    const watching = parseHash().id;
    const fresh = known ? items.filter(([id]) => !known.has(id) && id !== watching && !uploads.owns(id)) : [];
    if (fresh.length) node.textContent = fresh.map(([, text]) => text).join('. ');
    known = new Set(items.map(([id]) => id));
  };
}

/**
 * options 讓離線的 Demo 沿用這個外框，平台本身不使用：
 * pages 加入頁面；sidebar 是側欄的選項；banner 固定在內容與面板上方；composer(data, { navigate }) 換掉輸入框；
 * tick 是經過時間的更新間隔；parts 是各頁可以換掉的部分，內容由頁面說明；onRoute({ name, id }) 在顯示頁面以前呼叫。
 */
export function startApp(root, data, { pages: extraPages = {}, sidebar: sidebarOptions, banner, composer: makeComposer = createComposer, tick = 1000, parts = {}, onRoute } = {}) {
  const pages = { ...PAGES, ...extraPages };
  const navigate = (hash) => { location.hash = hash; };
  const updates = createUpdates(data);
  const uploads = createUploads(data, { onImported: updates.poll });
  const composer = data.interactive ? makeComposer(data, { navigate }) : null;
  const sidebar = createSidebar(data, sidebarOptions);
  const main = h('main', { class: 'main', id: 'main', tabindex: -1 });
  const dock = h('div', { class: 'dock' });
  const connection = h('div', { class: 'connection', role: 'status' });
  const content = h('div', { class: 'content' }, connection, main, dock);
  // 面板蓋住內容時，固定列仍然看得到，也可以操作。
  if (banner) new ResizeObserver(() => root.style.setProperty('--banner', `${banner.offsetHeight}px`)).observe(banner);
  const links = createLinks(data, updates);
  const panel = createPanel(data, links, {
    background: () => [sidebar.node, content],
    // 檔案的網址代表面板是開啟的，關閉後要回到清單或關聯圖的網址。
    onClose: () => { if (parseHash().name === 'sources' && parseHash().id) navigate(sourceHash(null, { view: parseHash().query.get('view') })); },
    onMove: ({ sourceId, unitId, tab }) => {
      if (parseHash().name === 'sources') navigate(sourceHash(sourceId, { unit: unitId, tab, view: parseHash().query.get('view') }));
    },
  });
  const news = h('p', { class: 'sr-only news', 'aria-live': 'polite' });

  replace(root,
    h('a', { class: 'skip-link', href: '#main', onclick: (event) => { event.preventDefault(); main.focus(); } }, 'Skip to content'),
    h('div', { class: 'app' }, sidebar.node, h('div', { class: 'frame' }, banner, content), panel.node), sidebar.tip, news);

  const announce = createAnnouncer(news, uploads);
  updates.watch({
    onChange: (state) => { sidebar.update(state); announce(state); uploads.sync(state.jobs); },
    onStatus: (online) => replace(connection, !online && notice('orange', 'Connection lost. Trying again; what you see may be out of date.')),
  });
  if (data.interactive) {
    setInterval(() => {
      for (const node of root.querySelectorAll('[data-since]')) node.textContent = elapsed(secondsSince(node.dataset.since));
    }, tick);
  }

  let cleanups = [];
  let shown = null; // { name, select }
  let first = true;

  /** Sources 的檔案顯示在面板內，不需要重建清單。 */
  function showSource(id, query) {
    if (id) panel.open(id, query.get('unit') ?? undefined, { tab: query.get('tab') === 'links' ? 'links' : undefined });
    else panel.close();
    shown.select(id, query.get('view'));
  }

  /** keepFocus：內容重新顯示，但使用者仍在操作內容以外的按鈕。 */
  function route({ keepFocus = false } = {}) {
    const { name, id, query } = parseHash(pages);
    onRoute?.({ name, id });
    sidebar.select(name, name === 'ask' ? id : null);
    if (name === 'sources' && shown?.name === 'sources') {
      showSource(id, query);
      return;
    }
    panel.close();
    cleanups.forEach((stop) => stop());
    const mine = [];
    cleanups = mine;
    document.title = `${pages[name].title} · ${NAME.join(' ')}`;
    if (first) updates.load().catch(() => {}); // 主畫面會顯示錯誤與重試
    else updates.poll();
    // 每次換頁都使用新的容器，較慢的舊請求就不會覆蓋新畫面。
    const view = h('div', { class: 'view' });
    replace(main, view);
    replace(dock);
    main.scrollTop = 0;
    const select = pages[name].render({
      main: view, scroller: main, dock, composer, data, updates, uploads, links, panel, id, query, navigate, parts,
      track: (stop) => { if (cleanups === mine) mine.push(stop); else stop(); },
    });
    shown = { name, select };
    if (name === 'sources') showSource(id, query);
    else if (!first && !keepFocus && !dock.contains(document.activeElement)) (view.querySelector('h1') ?? main).focus({ preventScroll: true });
    if (name === 'sources' && !id && !first) view.querySelector('h1').focus({ preventScroll: true });
    first = false;
  }

  window.addEventListener('hashchange', () => route());
  route();
  return {
    updates,
    uploads,
    navigate,
    /** 重新顯示目前的頁面，focus 不變。 */
    redraw: () => route({ keepFocus: true }),
    /** 內容被換掉以後，從頭顯示 Overview。 */
    async restart() {
      panel.close();
      uploads.reset();
      await updates.refresh();
      shown = null;
      if (location.hash === '#/overview') route();
      else navigate('#/overview');
    },
  };
}
