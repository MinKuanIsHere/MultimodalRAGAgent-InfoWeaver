// 檔案：上傳、匯入進度與清單。檔案內容在右側面板開啟，由 app.js 依網址控制。
import { h, patch, replace } from '../dom.js';
import { createFilesTable } from '../files-table.js';
import { count, duration, fileName, number, when } from '../format.js';
import { createLibraryLinks, linkStatus } from '../library-links.js';
import { sourceHash } from '../links.js';
import { importMetrics, metric, stageList } from '../metrics.js';
import { jobActive, jobModel, jobResult } from '../timeline.js';
import { button, chip, liveSection, notice, pageHead, sourceChip } from '../ui.js';
import { uploadArea } from '../uploads.js';

/** 每個檔案的處理階段、耗時與結果。 */
export const jobFiles = (files) => h('ul', { class: 'job-files', tabindex: 0, 'aria-label': 'Stages of each file' },
  files.map((file) => h('li', { dataset: { key: file.source_id } },
    h('div', { class: 'job-name' }, h('b', {}, fileName(file.path)), file.status === 'parsing' ? null : sourceChip(file.status)),
    stageList(file),
    file.error
      ? h('p', { class: 'reason' }, file.error)
      : file.units !== undefined && h('p', { class: 'muted' }, `${count(file.units, 'evidence unit')}, ${count(file.assets ?? 0, 'picture')}`),
    file.elapsed !== null && h('p', { class: 'file-total' }, metric(duration(file.elapsed), 'total')))));

/** watched：使用者看著它進行，所以結束後仍展開結果；較早的匯入只顯示一行。 */
function jobPanel(model, { connection, watched }) {
  const { job, files, finished, startedAt } = model;
  const total = Math.max(job.total ?? 0, files.length, 1);
  const done = (job.done ?? 0) + (job.failed ?? 0);
  const waiting = !finished && files.length === 0;
  let state = waiting ? chip('Waiting', 'gray') : chip('Live', 'blue');
  if (finished) state = job.status === 'failed' ? chip('Stopped', 'red') : chip('Finished', job.failed ? 'orange' : 'green');
  const amount = `${number(done)} of ${count(total, 'file')}${job.failed ? `, ${number(job.failed)} failed` : ''}`;
  const usage = files.length > 0 && h('div', { class: 'job-usage' }, importMetrics(model, { startedAt }),
    total > 1 && h('p', { class: 'muted' }, 'Model calls and tokens here are totals for the whole import.'));
  const content = [usage, jobFiles([...files].reverse())];
  if (finished && !watched) {
    return h('details', { class: 'card job past' }, h('summary', {}, h('b', {}, 'Last import'),
      h('span', { class: 'muted' }, `${when(job.created_at)} · ${amount}`), state), content);
  }
  return h('section', { class: 'card job', 'aria-label': 'Import progress' },
    h('header', {}, h('div', {},
      h('h2', { class: 'sec' }, finished ? 'Last import' : waiting ? 'Waiting to import' : 'Importing'), h('p', { class: 'muted' }, amount)), state),
    h('progress', { max: total, value: done, 'aria-label': 'Import progress' }),
    connection === 'reconnecting' && !finished && notice('orange', 'Connection lost. Reconnecting; the import continues in the background.'),
    content);
}

/** 正在執行的匯入；沒有時是最早排入的匯入。jobs 最新的在前。 */
const activeJob = (jobs) => jobs.find((j) => j.status === 'running') ?? jobs.findLast((j) => j.status === 'queued');

/** 服務端資料目錄的匯入。大多數人使用上傳，所以預設收起。 */
function pathImport(data, { onStarted }) {
  const message = h('div', { role: 'status' });
  const input = h('input', { id: 'ingest-path', type: 'text', autocomplete: 'off', placeholder: 'Leave empty to import everything' });
  const submit = button('Start import', null, { type: 'submit' });
  const node = h('details', { class: 'card path-import' }, h('summary', {}, 'Import from the data folder on the server'),
    h('form', {
      onsubmit: async (event) => {
        event.preventDefault();
        submit.disabled = true;
        replace(message);
        try {
          onStarted(await data.ingest(input.value.trim()));
        } catch (error) {
          replace(message, notice('red', `The import could not start. ${error.message}`));
        } finally {
          submit.disabled = 'unavailable' in submit.dataset;
        }
      },
    }, h('div', { class: 'field' }, h('label', { for: 'ingest-path' }, 'Path inside the data folder'), input), submit), message);
  data.getFeatures().then(({ offline }) => {
    if (offline !== false) return;
    submit.disabled = true;
    submit.dataset.unavailable = 'true';
    replace(message, notice('orange', 'This service cannot import files yet.'));
  }).catch(() => {}); // 檔案清單會顯示連線錯誤
  return node;
}

/**
 * 回傳 select(id, view)：標示目前在面板開啟的檔案；view 是 links 時顯示關聯圖，否則顯示檔案清單。
 * parts.importArea({ track }) 換掉上傳與匯入的區域。
 */
export function sourcesPage({ main, data, updates, uploads, links, navigate, track, parts }) {
  const panel = h('div', { class: 'job-slot' });
  const linkState = h('div', { class: 'link-slot', role: 'status' });
  const library = createLibraryLinks(links);
  const views = [['files', 'Files'], ['links', 'Links']].map(([id, label]) => h('button', {
    type: 'button', dataset: { show: id }, onclick: () => navigate(sourceHash(selected, { view: id === 'links' ? 'links' : undefined, tab: id === 'links' && selected ? 'links' : undefined })),
  }, label));
  const table = h('div');
  const files = createFilesTable(data);
  let selected = null;
  let followed = null; // { id, files, finished, watched, result }：畫面上的匯入與它目前的進度
  let stop = null;
  let left = false;
  track(() => { left = true; stop?.(); });

  /** 清單每幾秒才更新一次，所以進行中的檔案以匯入的事件為準。 */
  function showFiles({ sources }) {
    library.update(sources);
    const live = new Map((followed?.files ?? []).map((file) => [file.source_id, file]));
    files.update(sources.map((s) => (live.has(s.id) ? { ...s, status: live.get(s.id).status, error: live.get(s.id).error } : s)));
  }
  const paintTable = async () => {
    const state = await updates.load().catch(() => null); // 檔案清單會顯示連線錯誤
    if (state && !left) showFiles(state);
  };

  /** 顯示正在執行的匯入；沒有時顯示最近一次。上傳的檔案已經在上傳區顯示。 */
  function choose({ jobs }) {
    const others = jobs.filter((job) => !uploads.owns(job.id));
    const job = activeJob(others) ?? others[0];
    if (!job) return;
    if (job.id !== followed?.id) {
      if (!followed || followed.finished) follow(job);
    } else if (followed.finished ? jobResult(job) !== followed.result : jobActive(job) && !followed.watched) {
      follow(job); // 結束後又重新執行
    }
  }

  function follow(job) {
    stop?.();
    if (left) return;
    const watched = jobActive(job) || followed?.id === job.id && followed.watched;
    const mine = { id: job.id, files: [], finished: false, watched, result: null };
    followed = mine;
    const events = [];
    let connection = 'connecting';
    const paint = () => {
      // 已結束的匯入會一次收到全部事件，只需要整理與畫出最後的結果。
      if (!watched && connection !== 'closed') return null;
      const model = jobModel(events, job);
      patch(panel, jobPanel(model, { connection, watched }));
      return model;
    };
    stop = data.subscribe(`job:${job.id}`, {
      onEvent: (event) => {
        events.push(event);
        const model = paint();
        if (!watched) return;
        mine.files = model.files;
        if (event.type.startsWith('source.') && event.type !== 'source.stage') paintTable();
      },
      onStatus: (status) => {
        connection = status;
        const model = paint();
        if (status !== 'closed') return;
        mine.result = jobResult(model.job);
        // 先取得結果再改用清單的狀態，表格才不會短暫顯示舊的內容。
        updates.refresh().then((state) => {
          Object.assign(mine, { files: [], finished: true });
          paintTable();
          if (followed === mine) choose(state);
        }).catch(() => { mine.finished = true; }); // 恢復連線後由 onChange 接手
      },
    });
  }

  replace(main, h('div', { class: 'page wide' },
    pageHead('Sources', 'Every file is parsed, described and indexed into evidence units that can be cited.'),
    parts.importArea?.({ uploads, track }),
    data.mode === 'live' && [
      uploadArea(data, uploads, { track }),
      pathImport(data, { onStarted: (job) => { follow({ status: 'queued', ...job }); updates.poll(); } }),
    ],
    linkState, panel,
    h('div', { class: 'sources-head' }, h('h2', { class: 'sec' }, 'All files'), h('div', { class: 'segmented', role: 'group', 'aria-label': 'View of all files' }, views)),
    table, library.node));
  const showLinkState = (state) => { linkState.replaceChildren(...[linkStatus(state)].filter(Boolean)); };
  track(links.watch(showLinkState));
  track(library.stop);
  track(links.follow());
  showLinkState(links.state);
  liveSection(table, { updates, track }, (state) => { showFiles(state); return files.node; }, { update: showFiles });
  track(updates.watch({ onChange: choose }));
  updates.load().then(choose).catch(() => {}); // 檔案清單會顯示連線錯誤

  return (id, view) => {
    const asLinks = view === 'links';
    table.hidden = asLinks;
    library.node.hidden = !asLinks;
    for (const control of views) control.setAttribute('aria-pressed', String((control.dataset.show === 'links') === asLinks));
    library.select(id);
    if (id === selected) return;
    selected = id;
    files.select(id);
  };
}
