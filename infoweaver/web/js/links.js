// 檔案之間的 link：類型的文字、從一個檔案看過去的方向，以及目前的建立狀態。
import { jobActive } from './timeline.js';

const QUIET = 200; // 一次收到的舊事件之間隔多久沒有新事件，才判斷目前的狀態

/** 說明只描述規則找到什麼，不代表一定有幫助。 */
export const LINK_TYPES = {
  mentions: { label: 'Mentions', text: 'The text of one file contains the name or the title of the other file.' },
  same_conversation: { label: 'Same conversation', text: 'Two emails have the same people and the same subject.' },
  same_picture: { label: 'Same picture', text: 'Two pictures or video frames show one picture, also when it was resized or cut.' },
  same_view: { label: 'Same view', text: 'Many details of two pictures lie in the same arrangement, but the rest differs.' },
  same_audio: { label: 'Same audio', text: 'The same recording is heard in both files for at least three seconds.' },
  same_passage: { label: 'Same passage', text: 'Both files contain the same eight or more words in a row.' },
  same_identifier: { label: 'Same identifier', text: 'Both files contain the same email address, phone number, street address or code.' },
  same_name: { label: 'Same name', text: 'Both files contain the same name, which few other files have.' },
  same_series: { label: 'Same series', text: 'The file names in one folder differ only in a number.' },
  same_day: { label: 'Same day', text: 'Both files carry the same complete date. This is often a coincidence.' },
  same_place: { label: 'Same place', text: 'The positions stored in two pictures are at most 200 metres apart.' },
};
/** 這個類型的關係較弱：同一天的檔案不一定有關。 */
export const WEAK = 'same_day';

export const linkType = (type) => LINK_TYPES[type] ?? { label: String(type), text: '' };

/** 從 sourceId 看一個 link：{ own, other, label }。有方向的 link，文字會說明是哪一邊指向另一邊。 */
export function seenFrom({ type, directed, ends }, sourceId) {
  const first = ends[0].source_id === sourceId;
  const [own, other] = first ? ends : [ends[1], ends[0]];
  return { own, other, label: directed && type === 'mentions' && !first ? 'Mentioned by' : linkType(type).label };
}

/** 檔案在 Sources 的網址。unit：開啟的單元；tab：links 開啟 Links 分頁；view：links 是整個檔案庫的關聯圖。 */
export function sourceHash(id, { unit, tab, view } = {}) {
  const query = new URLSearchParams(Object.entries({ view, tab, unit }).filter(([, value]) => value)).toString();
  return `#/sources${id ? `/${encodeURIComponent(id)}` : ''}${query && `?${query}`}`;
}

/** read 回傳的 related 是同一個 link，從讀取的檔案看過去。 */
export const relatedLabel = ({ type, direction }) => (type === 'mentions' && direction === 'from_related' ? 'Mentioned by' : linkType(type).label);

/** 最強的在前。API 已經排序；這裡讓順序不依賴來源。 */
export const strongestFirst = (links) => links.toSorted((a, b) => b.strength - a.strength || (a.id < b.id ? -1 : 1));

/**
 * 整個檔案庫的 link 與建立狀態，各頁共用。state：
 * - status：loading、off（服務不提供）、ready、building、failed（建立失敗，保留上一次的 link）、error（讀取失敗）
 * - links、error，以及 result：最近一次建立的 { files, links, ms }
 * 只有 Sources 需要知道建立的進度，所以由它呼叫 follow()；其他地方只讀取一個檔案的 link。
 */
export function createLinks(data, updates) {
  const watchers = new Set();
  let state = { status: 'loading', links: [], error: null, result: null };
  let asked = null; // 同時需要時只詢問一次
  let features = null;
  let request = 0;
  const set = (values) => {
    state = { ...state, ...values };
    for (const watcher of [...watchers]) watcher(state);
  };
  /** 沒有這個功能的舊服務沒有 links 欄位，和關閉時相同。 */
  const available = async () => {
    asked ??= data.getFeatures();
    features = await asked;
    return features.links === true;
  };

  async function load() {
    const mine = ++request;
    try {
      if (!await available()) {
        if (mine === request) set({ status: 'off', links: [], error: null });
        return;
      }
      const links = await data.listLinks();
      if (mine === request) set({ links, ...(['loading', 'error', 'off'].includes(state.status) && { status: 'ready', error: null }) });
    } catch (error) {
      asked = null; // 服務可能已經用其他設定重新啟動
      if (mine === request) set({ status: 'error', error: error.message });
    }
  }

  /** 跟著最後一個匯入的事件，直到離開頁面。回傳停止函式。 */
  function follow() {
    let job = null; // 最後一個匯入；link 建立完成後不再連線，但仍記得它
    let stop = null;
    let timer;
    let seen = null; // 已經處理過的 links.finished
    let left = false;
    const close = () => { clearTimeout(timer); stop?.(); stop = null; };

    function listen(id) {
      let finished = false;
      let result = null;
      const judge = () => {
        if (!finished) return;
        if (!result) set({ status: 'building', error: null });
        else if (result.seq !== seen) {
          seen = result.seq;
          const { error, files, links, ms } = result.payload;
          set(error ? { status: 'failed', error } : { status: 'ready', error: null, result: { files, links, ms } });
          load();
        }
        if (result && !result.payload.error) close(); // 有新的匯入時才再次連線；失敗時，服務重新啟動後會再建立一次
      };
      stop = data.subscribe(`job:${id}`, {
        keep: true,
        onEvent: (event) => {
          if (event.type === 'job.started') [finished, result] = [false, null];
          else if (event.type === 'job.finished') [finished, result] = [true, null];
          else if (event.type === 'links.finished') result = event;
          else return;
          clearTimeout(timer);
          timer = setTimeout(judge, QUIET);
        },
      });
    }

    async function choose({ jobs }) {
      if (!await available().catch(() => false) || features.offline === false || left) return;
      // 還有匯入在等待時不會建立，全部結束後才建立一次，記錄在最後一個匯入。
      const last = jobs.some(jobActive) ? null : jobs[0]?.id ?? null;
      if (last === job) return;
      close();
      job = last;
      if (last) listen(last);
    }
    const unwatch = updates.watch({ onChange: (now) => { load(); if (data.mode === 'live') choose(now); } });
    load();
    if (data.mode === 'live') updates.load().then((now) => { if (!left) choose(now); }).catch(() => {}); // 檔案清單會顯示連線錯誤
    return () => {
      left = true;
      unwatch();
      close();
      if (state.status === 'building') set({ status: 'loading' }); // 之後不再知道進度，不能一直顯示建立中
    };
  }

  return {
    get state() { return state; },
    load,
    follow,
    watch(watcher) {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    /** 一個檔案的 link：{ links, off, note }。note 是不能顯示的原因。 */
    async of(sourceId) {
      if (!await available()) return { links: [], off: true, note: null };
      const note = data.linksNote?.(sourceId) ?? null;
      return { links: note ? [] : strongestFirst(await data.listSourceLinks(sourceId)), off: false, note };
    },
  };
}
