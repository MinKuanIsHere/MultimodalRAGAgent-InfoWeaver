// 問答、匯入與檔案清單的共用狀態。清單沒有事件串流，所以即時模式會定期重新讀取。
import { time } from './format.js';

const INTERVAL = 3000;
const LONG_RUN = 30 * 60 * 1000;

/** 執行中但很久沒有結束。內建 agent 有時間上限，所以通常是外部 agent 已經停止。 */
export const isOverdue = (run, now = time.now()) => run.status === 'running' && now - Date.parse(run.started_at) > LONG_RUN;
export const isActive = (run) => run.status === 'running' && !isOverdue(run);

/**
 * load()：已有的狀態，沒有時才讀取。refresh()：立即重新讀取。
 * watch({ onChange, onStatus })：內容改變時通知，回傳停止函式。
 * 狀態是 { runs, jobs, sources }；頁面在背景或使用內嵌資料時不會輪詢。
 */
export function createUpdates(data, { interval = INTERVAL, page = document } = {}) {
  const watchers = new Set();
  const notify = (name, value) => { for (const watcher of [...watchers]) watcher[name]?.(value); };
  let state = null;
  let signature = '';
  let online = true;
  let pending = null;
  let stale = false;
  let timer;

  async function read() {
    const [runs, jobs, first] = await Promise.all([data.listRuns(), data.listJobs(), state ? null : data.listSources()]);
    // 檔案只會因為匯入而改變，所以匯入沒有變化時不必重新讀取。
    const same = state && JSON.stringify(jobs) === JSON.stringify(state.jobs);
    const sources = first ?? (same ? state.sources : await data.listSources());
    state = { runs, jobs, sources };
    const next = JSON.stringify([state, runs.filter((run) => isOverdue(run)).length]);
    const recovered = !online;
    const changed = next !== signature || recovered;
    signature = next;
    online = true;
    if (recovered) notify('onStatus', true);
    if (changed) notify('onChange', state);
  }

  async function cycle() {
    clearTimeout(timer);
    try {
      do {
        stale = false;
        await read();
      } while (stale);
      return state;
    } catch (error) {
      if (online) {
        online = false;
        notify('onStatus', false);
      }
      throw error;
    } finally {
      pending = null;
      schedule();
    }
  }

  /** 讀取途中再次要求時，結束後會再讀一次，不會只拿到舊資料。 */
  function refresh() {
    if (pending) stale = true;
    else pending = cycle();
    return pending;
  }
  const poll = () => { refresh().catch(() => {}); }; // 錯誤由 onStatus 通知

  function schedule() {
    clearTimeout(timer);
    if (data.mode === 'live' && !page.hidden) timer = setTimeout(poll, interval);
  }
  if (data.mode === 'live') {
    page.addEventListener('visibilitychange', () => {
      if (page.hidden) clearTimeout(timer);
      else poll();
    });
  }

  return {
    load: async () => state ?? pending ?? refresh(),
    refresh,
    poll,
    watch(watcher) {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
  };
}
