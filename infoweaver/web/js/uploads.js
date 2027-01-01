// 上傳佇列：一次傳一個檔案，傳完後顯示匯入階段。離開 Sources 頁面時仍會繼續。
import { h, patch, replace } from './dom.js';
import { bytes, count, fileName } from './format.js';
import { importMetrics, stageList } from './metrics.js';
import { jobModel, jobResult } from './timeline.js';
import { button, chip, notice } from './ui.js';

const suffixOf = (name) => /\.[^./\\]+$/.exec(name)?.[0].toLowerCase() ?? '';

/** 檔案不符合限制的原因；可以上傳時是 null。 */
export function refusal({ name, size }, { max_bytes: limit, suffixes }) {
  const suffix = suffixOf(name);
  if (!suffixes.includes(suffix)) return `Files of type ${suffix || '(no extension)'} are not supported.`;
  if (size > limit) return `The file is larger than the ${bytes(limit)} limit.`;
  if (size === 0) return 'The file is empty.';
  return null;
}

/**
 * 每個項目的狀態：waiting → uploading → importing → done；任何一步都可能是 failed，上傳前或上傳中可以 cancelled。
 * onChange 在任何項目改變時呼叫；onImported 在匯入開始或結束時呼叫。
 */
export function createUploads(data, { onImported } = {}) {
  const items = [];
  const watchers = new Set();
  let limits = null;
  let sending = false;
  let importing = false;
  let counter = 0;
  const changed = () => { for (const watcher of [...watchers]) watcher(items); };
  const set = (item, values) => { Object.assign(item, values); changed(); };

  async function send() {
    const item = items.find((i) => i.state === 'waiting');
    if (sending || !item) return;
    sending = true;
    const abort = new AbortController();
    set(item, { state: 'uploading', sent: 0, abort });
    try {
      const job = await data.upload(item.file, { signal: abort.signal, onProgress: (sent) => set(item, { sent }) });
      set(item, { state: 'importing', job: job.id, model: null });
      onImported?.();
      follow();
    } catch (error) {
      set(item, abort.signal.aborted ? { state: 'cancelled' } : { state: 'failed', error: error.message });
    }
    sending = false;
    send();
  }

  /** 服務一次只處理一個匯入，所以只追蹤最早的一個，不會用完瀏覽器的連線數。 */
  function follow() {
    const item = items.find((i) => i.state === 'importing');
    if (importing || !item) return;
    importing = true;
    const events = [];
    data.subscribe(`job:${item.job}`, {
      onEvent: (event) => {
        events.push(event);
        const progress = jobModel(events);
        set(item, { progress, model: progress.files.at(-1) ?? null });
      },
      onStatus: (status) => {
        if (status !== 'closed') return;
        const { job, files } = jobModel(events);
        const file = files.at(-1);
        const failed = !file || file.status === 'failed' || job.status === 'failed';
        set(item, { result: jobResult(job), state: failed ? 'failed' : 'done', error: file?.error ?? (failed ? 'The import stopped before this file was finished.' : null) });
        importing = false;
        onImported?.();
        follow();
      },
    });
  }

  /** 匯入結束後又由服務重新執行時，再顯示一次進度與結果。 */
  function sync(jobs) {
    for (const item of items) {
      const job = ['done', 'failed'].includes(item.state) && item.job && jobs.find(({ id }) => id === item.job);
      if (job && jobResult(job) !== item.result) set(item, { state: 'importing', model: null, error: null });
    }
    follow();
  }

  addEventListener('beforeunload', (event) => {
    if (data.mode === 'live' && items.some((i) => ['waiting', 'uploading'].includes(i.state))) event.preventDefault();
  });

  return {
    items,
    /** 上傳的檔案各自有一個 job；Sources 頁面不必再顯示一次。 */
    owns: (jobId) => items.some((item) => item.job === jobId),
    sync,
    setLimits(value) { limits = value; },
    /** problem：已經知道不能上傳的原因，例如選到資料夾。 */
    add(files) {
      for (const { file, problem } of files) {
        const error = problem ?? refusal(file, limits);
        items.push({ id: `upload${++counter}`, file, name: file.name, size: file.size, state: error ? 'failed' : 'waiting', sent: 0, error, model: null });
      }
      changed();
      send();
    },
    cancel(item) {
      if (item.state === 'waiting') set(item, { state: 'cancelled' });
      else item.abort?.abort();
    },
    /** 重新檢查一次限制，不能上傳的檔案會維持原因。 */
    retry(item) {
      const error = refusal(item.file, limits);
      set(item, error ? { state: 'failed', error } : { state: 'waiting', sent: 0, error: null, model: null, job: null });
      send();
    },
    clear() {
      for (let i = items.length - 1; i >= 0; i -= 1) if (['done', 'failed', 'cancelled'].includes(items[i].state)) items.splice(i, 1);
      changed();
    },
    /** 全部移除並重新開始。資料來源要先停止還沒完成的上傳。 */
    reset() {
      items.length = 0;
      [sending, importing] = [false, false];
      changed();
    },
    watch(watcher) {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
  };
}

const STATES = {
  waiting: ['Waiting', 'gray'], uploading: ['Uploading', 'blue'], importing: ['Importing', 'blue'],
  done: ['Ready', 'green'], failed: ['Failed', 'red'], cancelled: ['Cancelled', 'gray'],
};

/** 拖放的項目可能是資料夾，瀏覽器不能把它當成檔案讀取。 */
function dropped({ items: entries, files }) {
  const list = [...files].map((file) => ({ file }));
  [...entries ?? []].filter((entry) => entry.kind === 'file').forEach((entry, i) => {
    if (list[i] && entry.webkitGetAsEntry?.()?.isDirectory) list[i].problem = 'Folders cannot be uploaded. Choose the files inside it.';
  });
  return list;
}

/**
 * 每個檔案的進度與結果。每個項目保留自己的節點，按鈕的 focus 不會因為進度更新而消失。
 * controls 是 false 時沒有取消與重試的按鈕；refocus() 在原本的按鈕消失時決定 focus 的位置。
 */
export function createUploadList(uploads, { controls = true, refocus } = {}) {
  const list = h('ul', { class: 'uploads', 'aria-label': 'Uploads' });
  const rows = new Map();
  function row(item) {
    if (!rows.has(item.id)) {
      const content = h('div', { class: 'upload-main' });
      const actions = h('div', { class: 'upload-actions' });
      rows.set(item.id, { content, actions, node: h('li', { class: 'enter' }, content, actions), state: null });
    }
    const { content, actions, node: li } = rows.get(item.id);
    const [label, tone] = STATES[item.state];
    patch(content, h('div', { class: 'job-name' }, h('b', {}, item.name), h('span', { class: 'muted' }, bytes(item.size)),
      chip(item.state === 'done' && item.model?.status === 'partial' ? 'Partial' : label, item.state === 'done' && item.model?.status === 'partial' ? 'orange' : tone)),
    item.state === 'uploading' && h('div', { class: 'progress-row' }, h('progress', { max: item.size, value: item.sent, 'aria-label': `Uploading ${item.name}` }),
      h('span', { class: 'counter' }, `${Math.floor((item.sent / item.size) * 100)}%`)),
    item.state === 'importing' && !item.model && h('p', { class: 'muted' }, 'Uploaded. Waiting for its turn to be imported.'),
    // 同名但內容不同的檔案會由服務改名，所以以服務回報的路徑為準。
    item.model && fileName(item.model.path) !== item.name && h('p', { class: 'muted' }, 'Saved as ', h('b', {}, fileName(item.model.path))),
    // 每次上傳是一個只有一個檔案的匯入，所以整個匯入的用量就是這個檔案的用量。
    item.model && item.state !== 'waiting' && h('div', { class: 'upload-metrics' }, stageList(item.model),
      importMetrics(item.progress, { elapsed: item.model.elapsed, startedAt: item.model.startedAt })),
    item.error && h('p', { class: 'reason' }, item.error));
    if (controls && rows.get(item.id).state !== item.state) {
      const focused = actions.contains(document.activeElement);
      rows.get(item.id).state = item.state;
      replace(actions,
        ['waiting', 'uploading'].includes(item.state) && button('Cancel', () => uploads.cancel(item), { 'aria-label': `Cancel ${item.name}` }),
        ['failed', 'cancelled'].includes(item.state) && button('Try again', () => uploads.retry(item), { 'aria-label': `Try ${item.name} again` }));
      if (focused) (actions.querySelector('button') ?? refocus?.())?.focus();
    }
    return li;
  }
  return {
    node: list,
    paint(items) {
      const nodes = items.map(row);
      if (nodes.length !== list.children.length || nodes.some((n, i) => list.children[i] !== n)) replace(list, nodes);
      for (const id of [...rows.keys()]) if (!items.some((item) => item.id === id)) rows.delete(id);
    },
  };
}

/** 上傳區與每個檔案的進度。 */
export function uploadArea(data, uploads, { track }) {
  const input = h('input', { type: 'file', multiple: true, id: 'upload-files', class: 'sr-only', tabindex: -1, 'aria-hidden': 'true', onchange: () => { add([...input.files].map((file) => ({ file }))); input.value = ''; } });
  const choose = button('Choose files', () => input.click(), { iconName: 'upload', class: 'btn primary', disabled: true });
  const rules = h('p', { class: 'muted' }, 'Checking what can be uploaded…');
  const zone = h('div', { class: 'dropzone' }, h('b', {}, 'Drop files here'), choose, input, rules,
    h('p', { class: 'muted' }, 'File content is sent to the configured model service to describe and index it.'));
  const list = createUploadList(uploads, { refocus: () => choose });
  const clear = button('Clear finished', () => { uploads.clear(); choose.focus(); }, { class: 'link' });
  const status = h('p', { class: 'sr-only', 'aria-live': 'polite' });
  const node = h('section', { class: 'card upload', 'aria-label': 'Upload files' }, zone, list.node, clear, status);
  let enabled = false;

  const add = (files) => { if (enabled && files.length) uploads.add(files); };
  let depth = 0; // 經過子元素時也會觸發 dragenter 與 dragleave
  const drag = (change) => (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    depth = change === 0 ? 0 : depth + change;
    zone.classList.toggle('over', enabled && depth > 0);
  };
  zone.addEventListener('dragenter', drag(1));
  zone.addEventListener('dragleave', drag(-1));
  zone.addEventListener('dragover', (event) => event.preventDefault());
  zone.addEventListener('drop', (event) => { drag(0)(event); add(dropped(event.dataTransfer)); });
  // 放在上傳區以外時，瀏覽器會離開頁面並開啟檔案。
  const guard = (event) => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); };
  for (const type of ['dragover', 'drop']) {
    window.addEventListener(type, guard);
    track(() => window.removeEventListener(type, guard));
  }

  data.getFeatures().then(({ upload, offline, models }) => {
    if (upload) replace(rules, `Up to ${bytes(upload.max_bytes)} per file. Supported: ${upload.suffixes.join(' ')}`);
    if (upload && models !== false) {
      enabled = true;
      choose.disabled = false;
      uploads.setLimits(upload);
      input.accept = upload.suffixes.join(',');
      return;
    }
    zone.classList.add('off');
    let reason = 'Uploading is off because no model service is set, so an uploaded file could not be processed.';
    if (!upload) {
      replace(rules);
      reason = offline === false ? 'Uploading is off because this service cannot import files.' : 'Uploading is off because this service does not accept uploads.';
    }
    zone.append(notice('orange', reason));
  }).catch(() => replace(rules, 'Uploading is off because the service cannot be reached.'));

  function paint(items) {
    zone.classList.toggle('slim', items.length > 0); // 有檔案時，讓進度不必捲動就看得到
    list.paint(items);
    const ended = items.filter((item) => ['done', 'failed', 'cancelled'].includes(item.state));
    clear.hidden = ended.length === 0;
    const failed = items.filter((item) => item.state === 'failed').length;
    const message = items.length ? `${ended.length} of ${count(items.length, 'upload')} finished${failed ? `, ${failed} failed` : ''}` : '';
    if (status.textContent !== message) status.textContent = message;
  }
  track(uploads.watch(paint));
  paint(uploads.items);
  return node;
}
