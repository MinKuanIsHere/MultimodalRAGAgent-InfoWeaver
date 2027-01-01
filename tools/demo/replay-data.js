// Demo 的資料來源：和即時 API 相同的介面，內容是紀錄。
// 每個問答與上傳各有自己的重播：進度、速度與時鐘都分開，同時只有目前頁面的那一個在播放。
import { DataError, createEmbeddedData } from '../../infoweaver/web/js/data.js';
import { millis, time } from '../../infoweaver/web/js/format.js';
import { createReplay } from './replay.js';

/** 圖片與原始檔各自放在一個 script 標籤，用到時才讀取。 */
const read = (kind, id) => document.getElementById(`${kind}-${id}`)?.textContent ?? null;
const STEP = 250; // 縮短等待時，問答的每個步驟至少顯示多久
/** 上傳重播的名稱；問答的重播以 run id 命名。 */
export const UPLOAD = 'upload';
/** 檔案後來重新匯入過，而這裡顯示的是問答當時的內容。 */
export const EARLIER = 'Earlier import of this file';

/**
 * bundle.uploads：[{ name, size, ms, job, source }]，依上傳順序；它們在重播以前不會出現在檔案清單。
 * onChange() 在畫面需要更新時呼叫。
 */
export function createReplayData(bundle, { onChange }) {
  const base = createEmbeddedData(bundle, { read });
  // 有些問答在檔案重新匯入以前執行，它們的搜尋結果與引用要顯示當時的內容。
  const older = bundle.older && { ...bundle.older, ids: new Set(bundle.older.sources.map((s) => s.id)) };
  const earlier = older && createEmbeddedData({
    ...bundle,
    sources: bundle.sources.map((s) => older.sources.find((o) => o.id === s.id) ?? s),
    units: [...bundle.units.filter((u) => !older.ids.has(u.source_id)), ...older.units],
  }, { read });
  const inEarlier = () => Boolean(older?.runs.includes(current));
  /** 目前頁面使用的檔案內容。 */
  const library = () => (inEarlier() ? earlier : base);
  const uploads = bundle.uploads;
  const jobs = new Map(bundle.jobs.map((j) => [j.job.id, j]));
  const runs = new Map(bundle.runs.map((r) => [r.run.id, r]));
  const events = new Map([...bundle.jobs.map((j) => [`job:${j.job.id}`, j.events]), ...bundle.runs.map((r) => [`run:${r.run.id}`, r.events])]);
  const uploadOf = new Map(uploads.map((upload) => [upload.source, upload]));
  const delivered = new Map(); // stream → 已經重播的事件數；沒有列出的 stream 是完整的
  const received = new Set(); // 上傳完成的檔名
  const waiting = new Map(); // 檔名 → 等待上傳完成的 resolve
  const listeners = new Map(); // stream → 訂閱者
  let current = null; // 目前頁面的重播

  const changed = () => onChange?.();
  const soFar = (stream) => events.get(stream).slice(0, delivered.get(stream));
  const complete = (stream) => (delivered.get(stream) ?? Infinity) >= events.get(stream).length;

  function deliver(stream) {
    const position = delivered.get(stream);
    const event = events.get(stream)[position];
    delivered.set(stream, position + 1);
    for (const { onEvent, onStatus } of [...listeners.get(stream) ?? []]) {
      onEvent(event);
      if (complete(stream)) onStatus?.('closed');
    }
    if (/^(job|source)\.|^run\.finished/.test(event.type)) changed();
  }
  const timeline = (stream) => events.get(stream).map((event) => ({ ts: millis(event.ts), run: () => deliver(stream) }));

  /** 上傳與匯入一起重播，因為服務一邊接收檔案，一邊處理先收到的檔案。 */
  const uploadItems = () => uploads.flatMap(({ name, ms, job }) => {
    const at = millis(jobs.get(job).job.created_at);
    return [
      { ts: at - ms, run: () => {} },
      { ts: at, run: () => {
        received.add(name);
        delivered.set(`job:${job}`, 0);
        waiting.get(name)?.();
        waiting.delete(name);
        changed();
      } },
      ...timeline(`job:${job}`),
    ];
  });

  /** 一個重播：idle 是還沒開始，之後是 playing、paused 或 ended。 */
  function createSession(key, { floor, items, prepare }) {
    const settings = { speed: 1, shorten: false }; // 預設以真實速度播放，加速由使用者選擇
    const times = items().map((item) => item.ts);
    const total = Math.max(...times) - Math.min(...times);
    let replay = null;
    return {
      key,
      settings,
      total,
      get state() { return !replay ? 'idle' : replay.ended ? 'ended' : replay.playing ? 'playing' : 'paused'; },
      /** 已經播放到紀錄的第幾毫秒。 */
      get passed() { return replay ? replay.now() - replay.from : 0; },
      now: () => replay?.now() ?? null,
      /** 從頭開始。play 是 false 時停在開始的位置。 */
      start({ play = true } = {}) {
        replay?.stop();
        prepare();
        replay = createReplay(items().sort((a, b) => a.ts - b.ts), { settings, floor, onEnd: changed });
        replay.watch(changed);
        if (play) replay.play();
        changed();
      },
      pause() { if (replay?.playing) replay.pause(); },
      resume() { replay?.play(); },
      finish() { replay?.finish(); },
      set(values) {
        if (replay) replay.set(values);
        else Object.assign(settings, values);
      },
      clear() {
        replay?.stop();
        replay = null;
        Object.assign(settings, { speed: 1, shorten: false });
      },
    };
  }

  /** 上傳以前的狀態：沒有上傳的檔案與它們的匯入。 */
  function beforeUpload() {
    received.clear();
    waiting.clear();
    for (const { job } of uploads) {
      delivered.set(`job:${job}`, 0);
      listeners.delete(`job:${job}`);
    }
  }
  const sessions = new Map([
    [UPLOAD, createSession(UPLOAD, { floor: 0, items: uploadItems, prepare: beforeUpload })],
    ...bundle.runs.map(({ run }) => [run.id, createSession(run.id, {
      floor: STEP,
      items: () => timeline(`run:${run.id}`),
      prepare: () => { delivered.set(`run:${run.id}`, 0); listeners.delete(`run:${run.id}`); },
    })]),
  ]);

  beforeUpload();
  const before = Math.max(0, ...bundle.jobs.filter(({ job }) => !uploads.some((u) => u.job === job.id)).map((j) => millis(j.events.at(-1)?.ts) ?? 0));
  time.now = () => sessions.get(current)?.now() ?? before;

  const imported = (source) => !uploadOf.has(source.id) || received.has(uploadOf.get(source.id).name);
  /** 匯入中的檔案還沒有單元與結果。 */
  function sourceNow(source) {
    const upload = uploadOf.get(source.id);
    if (!upload || complete(`job:${upload.job}`)) return source;
    const last = soFar(`job:${upload.job}`).at(-1);
    if (last?.type === 'source.finished') return source;
    return { ...source, status: last ? 'parsing' : 'queued', error: null, units: 0, import: null };
  }
  /** 問答是在匯入之後錄製的，所以由問答開啟的檔案一律完整；Sources 則依上傳重播的進度。 */
  function opened(id) {
    const source = bundle.sources.find((s) => s.id === id);
    if (!source) throw new DataError('This item is not included in the demo.');
    if (current !== UPLOAD) return library().getSource(id);
    if (!imported(source)) throw new DataError('This file is not in the library yet. Replay the upload first.');
    return sourceNow(source);
  }
  /** 可以顯示的 link：兩個檔案都已經匯入，而且問答當時的內容和現在相同，因為 link 由目前的內容建立。 */
  function shownLinks() {
    const ready = new Set(bundle.sources.filter((s) => (current !== UPLOAD || imported(s) && !['queued', 'parsing'].includes(sourceNow(s).status)) && !(inEarlier() && older.ids.has(s.id))).map((s) => s.id));
    return (bundle.links ?? []).filter(({ ends }) => ends.every((end) => ready.has(end.source_id)));
  }
  function jobNow({ job }) {
    if (complete(`job:${job.id}`)) return job;
    return { ...job, status: soFar(`job:${job.id}`).length ? 'running' : 'queued', done: 0, failed: 0 };
  }
  const recorded = (id) => {
    if (!runs.has(id)) throw new DataError('This item is not included in the demo.');
    return runs.get(id).run;
  };

  return {
    ...base,
    interactive: true,
    questions: bundle.runs.map(({ run }) => run),
    /** key 是 UPLOAD 或 run id；沒有這個重播時是 null。 */
    session: (key) => sessions.get(key) ?? null,
    /** 目前的頁面換成另一個重播，或沒有重播（null）。離開的那一個暫停，進度保留。 */
    show(key) {
      if (key !== current) sessions.get(current)?.pause();
      current = sessions.has(key) ? key : null;
    },
    listSources: async () => bundle.sources.filter(imported).map(sourceNow),
    getSource: async (id) => opened(id),
    listUnits: async (id) => {
      const from = library(); // 等待期間可能換頁
      return (await opened(id)).units ? from.listUnits(id) : [];
    },
    getUnit: (id) => library().getUnit(id),
    hasUnit: (id) => library().hasUnit(id),
    getMarkdown: (id) => library().getMarkdown(id),
    previewNote: (id) => [inEarlier() && older.ids.has(id) && EARLIER, base.previewNote(id)].filter(Boolean).join(' · ') || null,
    listLinks: async () => shownLinks(),
    listSourceLinks: async (id) => shownLinks().filter(({ ends }) => ends.some((end) => end.source_id === id)),
    /** 不能顯示這個檔案的 link 的原因。 */
    linksNote: (id) => (inEarlier() && older.ids.has(id) ? 'This question was asked before the file was imported again. The links were made from the current import. Open the file from Sources to see them.' : null),
    getFeatures: async () => ({ offline: true, online: true, models: true, upload: null, links: true }),
    listJobs: async () => bundle.jobs.filter(({ job }) => !uploads.some((u) => u.job === job.id && !received.has(u.name))).map(jobNow)
      .sort((a, b) => b.created_at.localeCompare(a.created_at)),
    /** History 一開始就有全部的問答。replay 是還沒播放完的重播狀態，用來標示在清單上。 */
    listRuns: async () => bundle.runs.map(({ run }) => {
      const { state } = sessions.get(run.id);
      return ['playing', 'paused'].includes(state) ? { ...run, replay: state } : run;
    }),
    getRun: async (id) => {
      const run = recorded(id);
      return complete(`run:${id}`) ? run : { ...run, status: 'running', answer: null, citations: [], finished_at: null, usage: null };
    },
    upload: ({ name }) => new Promise((resolve) => {
      const { job } = uploads.find((u) => u.name === name);
      const done = () => resolve({ id: job });
      if (received.has(name)) done();
      else waiting.set(name, done);
    }),
    subscribe(stream, listener) {
      listener.onStatus?.('open');
      for (const event of soFar(stream)) listener.onEvent(event);
      if (complete(stream)) {
        listener.onStatus?.('closed');
        return () => {};
      }
      if (!listeners.has(stream)) listeners.set(stream, new Set());
      listeners.get(stream).add(listener);
      return () => listeners.get(stream)?.delete(listener);
    },
    reset() {
      for (const session of sessions.values()) session.clear();
      for (const id of runs.keys()) delivered.delete(`run:${id}`);
      listeners.clear();
      beforeUpload();
    },
  };
}
