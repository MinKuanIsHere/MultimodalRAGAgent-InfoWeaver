// 顯示用的文字與分類。純函式，不接觸 DOM。

export const SOURCE_STATUS = {
  queued: { label: 'Queued', tone: 'gray' },
  parsing: { label: 'Processing', tone: 'blue' },
  indexed: { label: 'Ready', tone: 'green' },
  partial: { label: 'Partial', tone: 'orange' },
  failed: { label: 'Failed', tone: 'red' },
};

export const RUN_STATUS = {
  running: { label: 'Running', tone: 'blue' },
  answered: { label: 'Answered', tone: 'green' },
  insufficient: { label: 'Not enough evidence', tone: 'orange' },
  failed: { label: 'Failed', tone: 'red' },
};

export const AGENTS = {
  builtin: { label: 'Built-in agent', tone: 'blue' },
  codex: { label: 'Codex', tone: 'purple' },
  hermes: { label: 'Hermes', tone: 'teal' },
  other: { label: 'Other agent', tone: 'gray' },
};

export const UNIT_KINDS = {
  text: { label: 'Text', icon: 'text' },
  table: { label: 'Table', icon: 'table' },
  image: { label: 'Image', icon: 'image' },
  page: { label: 'Page', icon: 'files' },
  frame: { label: 'Video frame', icon: 'video' },
  transcript: { label: 'Transcript', icon: 'audio' },
};

export const ORIGINS = { extracted: 'Extracted', ocr: 'OCR', vlm: 'Described by a vision model', asr: 'Speech recognition' };

export const STAGES = [
  { id: 'parse', label: 'Parse' },
  { id: 'describe', label: 'Describe' },
  { id: 'index', label: 'Index' },
];

export const TOOLS = {
  start: { label: 'Start', icon: 'play' },
  search: { label: 'Search evidence', icon: 'search' },
  read: { label: 'Read', icon: 'read' },
  view: { label: 'Look at picture', icon: 'view' },
  submit: { label: 'Submit answer', icon: 'submit' },
};

export const lookup = (table, key) => table[key] ?? { label: String(key ?? 'Unknown'), tone: 'gray', icon: 'files' };

export const FAMILIES = {
  pdf: { label: 'PDF', icon: 'files', color: 'orange' },
  image: { label: 'Image', icon: 'image', color: 'blue' },
  video: { label: 'Video', icon: 'video', color: 'purple' },
  audio: { label: 'Audio', icon: 'audio', color: 'teal' },
  text: { label: 'Text', icon: 'text', color: 'green' },
  other: { label: 'Other', icon: 'files', color: 'gray' },
};
const TEXT_TYPES = new Set(['application/json', 'application/xml', 'application/yaml', 'application/x-ndjson']);

/** media type → 檢視方式。 */
export function family(mediaType) {
  const type = String(mediaType ?? '').split(';')[0].trim().toLowerCase();
  let id = 'other';
  if (type === 'application/pdf') id = 'pdf';
  else if (/^(image|video|audio|text)\//.test(type)) id = type.split('/')[0];
  else if (TEXT_TYPES.has(type)) id = 'text';
  return { id, ...FAMILIES[id] };
}

export const fileName = (path) => String(path ?? '').split('/').pop() || 'Unnamed file';

export function clock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const parts = [Math.floor(total / 60) % 60, total % 60].map((n) => String(n).padStart(2, '0'));
  const hours = Math.floor(total / 3600);
  return (hours ? [hours, ...parts] : parts).join(':');
}

/** locator → 「Page 3 · 00:12–00:19 · Marked region」 */
export function locatorLabel(locator) {
  const { page, t_start: start, t_end: end, region, heading } = locator ?? {};
  const parts = [];
  if (page !== undefined && page !== null) parts.push(`Page ${page}`);
  if (start !== undefined && start !== null) {
    parts.push(end !== undefined && end !== null && end !== start ? `${clock(start)}–${clock(end)}` : clock(start));
  }
  if (region) parts.push('Marked region');
  if (!parts.length && heading) parts.push(`“${heading}”`);
  return parts.join(' · ') || 'Whole file';
}

export const number = (value) => new Intl.NumberFormat('en-US').format(value ?? 0);

/** 「1 file」、「1,298 units」 */
export const count = (value, noun) => `${number(value)} ${noun}${value === 1 ? '' : 's'}`;

export function duration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return elapsed(Math.round(ms / 1000));
}

/** 經過的整數秒 → 「45 s」、「2 min 5 s」、「1 h 3 min」 */
export function elapsed(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return `${seconds} s`;
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** 現在的時間（毫秒）。重播真實紀錄的 Demo 換成紀錄當時的時間，畫面上的秒數才會和紀錄相同。 */
export const time = { now: () => Date.now() };

/** 從某個時間到現在的整數秒；電腦時間不一致時不會是負數。 */
export const secondsSince = (value) => Math.max(0, Math.floor((time.now() - (millis(value) ?? time.now())) / 1000));

export function bytes(size) {
  if (!Number.isFinite(Number(size))) return '—';
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(0)} KB`;
  if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)} MB`;
  return `${(size / 1024 ** 3).toFixed(1)} GB`;
}

/** ISO 字串、epoch 秒或毫秒 → 毫秒；無法解析時為 null。 */
export function millis(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  const ms = Number.isFinite(parsed) ? (parsed < 1e12 ? parsed * 1000 : parsed) : Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

export function when(value) {
  const ms = millis(value);
  if (ms === null) return '—';
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
}

/** 去掉看不見的控制字元。瀏覽器會為它們搜尋所有字型，畫面會停住約一秒。 */
export const printable = (text) => String(text).replace(/[^\P{Cc}\t\n\r]/gu, '');

/** 單行摘要：移除表格線與 Markdown 符號。 */
export const plainText = (text) => printable(text ?? '')
  .replace(/^[\s|:-]+$/gm, ' ').replace(/^\s*#{1,6}\s/gm, ' ').replace(/\*\*|`/g, '').replace(/\|/g, ' ')
  .replace(/\s+/g, ' ').trim();

export const sourceIdOf = (unitId) => String(unitId).replace(/-\d+$/, '');
