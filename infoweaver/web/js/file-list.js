// 檔案清單的搜尋、篩選與排序。純函式，不接觸 DOM。
import { family, fileName, millis } from './format.js';

/** 沒有紀錄（null 或 undefined）和真正的 0 不同，所以不能換成 0。 */
const known = (value) => (value === undefined || value === '' ? null : value);

/**
 * 模型用量。舊的紀錄沒有記錄每個檔案的用量，calls 是 null。
 * 還沒結束的匯入不是完整的數字，也當成沒有。
 * 所有呼叫都沒有回報 token 時，token 是 null；只有部分沒有回報時，partial 是 true。
 */
export function usageOf(source) {
  const { model_calls: calls, unreported_calls: unreported, input_tokens: input, output_tokens: output } = source.import?.finished_at ? source.import : {};
  const silent = calls > 0 && unreported >= calls;
  return {
    calls: known(calls),
    input: silent ? null : known(input),
    output: silent ? null : known(output),
    silent,
    partial: !silent && unreported > 0,
  };
}

const byName = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare;
const STATUS_ORDER = ['queued', 'parsing', 'indexed', 'partial', 'failed'];

/** 可以排序的欄位。value 回傳數字、文字，或沒有數值時的 null。 */
export const COLUMNS = [
  { id: 'file', label: 'File', value: (s) => fileName(s.path) },
  { id: 'type', label: 'Type', value: (s) => family(s.media_type).label },
  { id: 'size', label: 'Size', value: (s) => known(s.size) },
  { id: 'units', label: 'Units', value: (s) => known(s.units) },
  { id: 'status', label: 'Status', value: (s) => STATUS_ORDER.indexOf(s.status) },
  { id: 'imported', label: 'Imported', value: (s) => millis(s.import?.finished_at) },
  { id: 'time', label: 'Total time', value: (s) => known(s.import?.ms) },
  { id: 'calls', label: 'Model calls', value: (s) => usageOf(s).calls },
  { id: 'input', label: 'Tokens in', value: (s) => usageOf(s).input },
  { id: 'output', label: 'Tokens out', value: (s) => usageOf(s).output },
];

/** query 比對檔名與路徑，不分大小寫。type 與 status 是空字串時不篩選。 */
export function filterFiles(sources, { query = '', type = '', status = '' } = {}) {
  const wanted = query.trim().toLowerCase();
  return sources.filter((s) => (!wanted || String(s.path ?? '').toLowerCase().includes(wanted))
    && (!type || family(s.media_type).id === type) && (!status || s.status === status));
}

/** 沒有數值的檔案不論升冪或降冪都在最後；相同時維持原本的順序。 */
export function sortFiles(sources, { column = null, descending = false } = {}) {
  const { value } = COLUMNS.find(({ id }) => id === column) ?? {};
  if (!value) return sources;
  const keyed = sources.map((source) => ({ source, key: value(source) }));
  return keyed.sort((a, b) => {
    if (a.key === null || b.key === null) return (a.key === null) - (b.key === null);
    const order = typeof a.key === 'string' ? byName(a.key, b.key) : a.key - b.key;
    return descending ? -order : order;
  }).map(({ source }) => source);
}
