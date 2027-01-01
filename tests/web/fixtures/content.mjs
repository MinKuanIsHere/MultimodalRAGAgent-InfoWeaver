// 虛構的「霧嶺溫室」資料。全部內容由這個檔案產生，沒有使用任何真實資料集。

const FONT = 'font-family="Noto Sans TC, Noto Sans CJK TC, Microsoft JhengHei, sans-serif"';

const svg = (w, h, body, bg = '#ffffff') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${bg}"/><g ${FONT}>${body}</g></svg>`;

const text = (x, y, size, content, extra = '') =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="#24312a" ${extra}>${content}</text>`;

const paragraph = (x, y, lines) => lines.map((line, i) => text(x, y + i * 40, 24, line)).join('');

const page = (number, title, body) =>
  svg(900, 1200, `
    <rect x="0" y="0" width="900" height="16" fill="#3f7d58"/>
    ${text(80, 100, 20, '霧嶺溫室 · 操作手冊', 'opacity="0.6"')}
    ${text(80, 170, 40, title, 'font-weight="700"')}
    <line x1="80" y1="200" x2="820" y2="200" stroke="#c9d6cc" stroke-width="2"/>
    ${body}
    ${text(440, 1140, 20, String(number), 'opacity="0.6"')}`);

const row = (y, cells, bold = false, fill = 'none') => `
  <rect x="80" y="${y}" width="740" height="64" fill="${fill}" stroke="#c9d6cc"/>
  ${cells.map((cell, i) => text(104 + i * 185, y + 41, 24, cell, bold ? 'font-weight="700"' : '')).join('')}`;

const leaf = '<ellipse cx="450" cy="800" rx="250" ry="70" fill="#dfeae1"/><path d="M450 800C450 650 360 590 270 580c10 110 80 170 180 180M450 740c0-110 80-180 190-190-10 120-90 180-190 200" fill="#6aa57f"/>';

const guidePages = [
  page(1, '關於這份手冊', paragraph(80, 270, [
    '這份手冊說明霧嶺溫室每天的巡檢方式。', '輪值人員在開工前先閱讀第 2 到第 4 頁。', '所有讀值都要寫進交接紀錄。',
  ]) + leaf),
  page(2, '每日巡檢順序', paragraph(80, 270, [
    '1. 07:00 查看控制面板的溫度與濕度。', '2. 走完三條走道，確認葉面沒有積水。', '3. 07:30 前完成紀錄。',
  ])),
  page(3, '環境範圍', `
    ${row(260, ['項目', '下限', '上限', '單位'], true, '#eef4ef')}
    ${row(324, ['溫度', '18', '28', '°C'])}
    ${row(388, ['相對濕度', '55', '80', '%'])}
    ${row(452, ['二氧化碳', '400', '1000', 'ppm'])}
    ${paragraph(80, 600, ['任何一項超過上限時，依第 4 頁的步驟處理。'])}`),
  page(4, '超過上限時的處理', paragraph(80, 270, [
    '溫度超過上限：', '1. 先開啟屋頂通風窗。', '2. 十分鐘後再讀一次溫度。', '3. 仍超過上限時，通知值班主管。',
  ])),
];

const scanPages = [
  page(1, '維修紀錄', paragraph(80, 270, ['通風窗二號馬達已上油。', '下次保養：一個月後。'])),
  svg(900, 1200, '<g opacity="0.35"><path d="M90 260h700M90 320h640M90 380h690M90 440h500" stroke="#777" stroke-width="16" stroke-dasharray="60 24 14 30"/><circle cx="560" cy="700" r="210" fill="#b8b2a6"/></g>', '#e9e5dc'),
];

const gauge = (x, label, value, unit, color) => `
  <rect x="${x}" y="250" width="320" height="330" rx="24" fill="#1f2b25"/>
  <text x="${x + 160}" y="310" font-size="28" fill="#b9cabf" text-anchor="middle">${label}</text>
  <text x="${x + 160}" y="450" font-size="110" font-weight="700" fill="${color}" text-anchor="middle">${value}</text>
  <text x="${x + 160}" y="525" font-size="32" fill="#b9cabf" text-anchor="middle">${unit}</text>`;

const panel = svg(1280, 800, `
  <rect x="50" y="50" width="1180" height="700" rx="36" fill="#33443a"/>
  <text x="100" y="140" font-size="40" font-weight="700" fill="#ffffff">控制面板 A</text>
  <text x="1180" y="140" font-size="34" fill="#b9cabf" text-anchor="end">07:04</text>
  ${gauge(100, '溫度', '31', '°C', '#ffb35c')}
  ${gauge(480, '相對濕度', '72', '%', '#8fe0ae')}
  ${gauge(860, '二氧化碳', '640', 'ppm', '#8fe0ae')}
  <rect x="100" y="630" width="1080" height="70" rx="16" fill="#1f2b25"/>
  <text x="130" y="677" font-size="28" fill="#ffb35c">提示：溫度偏高</text>`, '#cfd8d1');

const plants = [180, 260, 360, 440, 540, 620, 720, 790]
  .map((x) => `<ellipse cx="${x}" cy="380" rx="34" ry="46"/>`).join('');

const scene = (caption, clock, windowAngle) => svg(960, 540, `
  <rect y="400" width="960" height="140" fill="#7d6b55"/>
  <path d="M120 400V220L480 80l360 140v180z" fill="#dcefe6" stroke="#4b6b5b" stroke-width="8"/>
  <path d="M480 80v320M300 150v250M660 150v250" stroke="#4b6b5b" stroke-width="5"/>
  <g transform="rotate(${windowAngle} 480 80)"><path d="M480 80l180 70" stroke="#f08a3c" stroke-width="16"/></g>
  <g fill="#5c9b73">${plants}</g>
  <rect x="0" y="470" width="960" height="70" fill="#17211b"/>
  <text x="30" y="515" font-size="30" fill="#ffffff">${caption}</text>
  <text x="930" y="515" font-size="30" fill="#ffffff" text-anchor="end">${clock}</text>`, '#a9cbe0');

export const videoScenes = [
  { t: 0, duration: 6, svg: scene('走道巡檢', '07:01', 0) },
  { t: 6, duration: 6, svg: scene('查看控制面板', '07:04', 0) },
  { t: 12, duration: 7, svg: scene('開啟屋頂通風窗', '07:06', -34) },
  { t: 19, duration: 5, svg: scene('巡檢結束', '07:16', -34) },
];

export const handover = `# 交接紀錄

## 早班

07:04 控制面板 A 的溫度偏高，已依手冊處理。
07:16 重新讀取溫度為 27 °C，回到範圍內。

## 待辦

- 補充二號走道的標籤
- 確認通風窗馬達的保養日期
`;

const source = (id, path, media_type, status = 'indexed', extra = {}) =>
  ({ id, path, media_type, sha256: id.padEnd(64, '0'), size: 0, status, error: null, parser: null, ...extra });

export const sources = [
  source('src1guide', 'manual/greenhouse-guide.pdf', 'application/pdf', 'indexed', { parser: 'pdf-text' }),
  source('src2panel', 'photos/control-panel.png', 'image/png', 'indexed', { parser: 'vlm-image' }),
  source('src3round', 'videos/morning-round.webm', 'video/webm', 'indexed', { parser: 'video-frames' }),
  source('src4notes', 'notes/handover.md', 'text/markdown', 'indexed', { parser: 'plain-text' }),
  source('src5scans', 'scans/repair-log.pdf', 'application/pdf', 'partial', {
    parser: 'pdf-ocr', error: '第 2 頁影像過於模糊，OCR 沒有取得文字；其他頁面可正常使用。',
  }),
  source('src6clips', 'videos/evening-round.webm', 'video/webm', 'failed', {
    parser: 'video-frames', error: '檔案不完整，無法讀取影片長度。',
  }),
];

/** /api/sources 的 import：最近一次匯入。數字是虛構的，包含真正的 0、沒有記錄用量的舊紀錄、快取和沒有回報用量的模型。 */
const imported = (time, ms, [parse, describe, index], usage = {}) => ({
  job_id: 'jobpast', status: 'indexed', started_at: new Date(Date.parse(time) - ms).toISOString(), finished_at: new Date(time).toISOString(), ms,
  stages: { parse, describe, index }, model_calls: null, failed_calls: null, cached: null, input_tokens: null, output_tokens: null, unreported_calls: null, ...usage,
});
const used = (model_calls, input_tokens, output_tokens, extra) => ({ model_calls, input_tokens, output_tokens, failed_calls: 0, cached: 0, unreported_calls: 0, ...extra });
export const imports = {
  src1guide: imported('2026-01-02T08:10:00Z', 42100, [1200, 39800, 900], used(5, 4166, 1240)),
  src2panel: imported('2026-01-02T08:20:00Z', 9300, [90, 8900, 280], used(2, 1120, 310, { failed_calls: 1 })),
  src3round: imported('2026-01-02T08:05:00Z', 128400, [7000, 120900, 450], used(6, 5406, 880, { unreported_calls: 1 })),
  src4notes: imported('2026-01-03T09:00:00Z', 640, [12, 3, 610], used(0, 0, 0, { cached: 2 })),
  src5scans: imported('2026-01-01T07:00:00Z', 15200, [2100, null, 300], { status: 'partial' }),
  src6clips: null,
};

const asset = (id, source_id, kind, width, height, locator, image) => ({
  record: { id, source_id, kind, path: `assets/${id}.png`, width, height, locator }, svg: image,
});

export const assets = [
  ...guidePages.map((image, i) => asset(`src1guidep${i + 1}`, 'src1guide', 'page', 900, 1200, { page: i + 1 }, image)),
  asset('src2panelimg', 'src2panel', 'image', 1280, 800, {}, panel),
  ...videoScenes.map((s, i) => asset(`src3roundf${i + 1}`, 'src3round', 'frame', 960, 540, { t_start: s.t, t_end: s.t + s.duration }, s.svg)),
  ...scanPages.map((image, i) => asset(`src5scansp${i + 1}`, 'src5scans', 'page', 900, 1200, { page: i + 1 }, image)),
];

const unitsOf = (source_id, list) => list.map(([kind, body, locator, asset_id, origin], i) => ({
  id: `${source_id}-${i + 1}`, source_id, seq: i + 1, kind, text: body, locator, asset_id: asset_id ?? null, origin,
}));

export const units = [
  ...unitsOf('src1guide', [
    ['text', '這份手冊說明霧嶺溫室每天的巡檢方式。輪值人員在開工前先閱讀第 2 到第 4 頁。', { page: 1, heading: '關於這份手冊' }, 'src1guidep1', 'extracted'],
    ['text', '1. 07:00 查看控制面板的溫度與濕度。\n2. 走完三條走道，確認葉面沒有積水。\n3. 07:30 前完成紀錄。', { page: 2, region: [70, 236, 760, 130], heading: '每日巡檢順序' }, 'src1guidep2', 'extracted'],
    ['table', '| 項目 | 下限 | 上限 | 單位 |\n|---|---|---|---|\n| 溫度 | 18 | 28 | °C |\n| 相對濕度 | 55 | 80 | % |\n| 二氧化碳 | 400 | 1000 | ppm |', { page: 3, region: [80, 260, 740, 256], heading: '環境範圍' }, 'src1guidep3', 'extracted'],
    ['text', '溫度超過上限：\n1. 先開啟屋頂通風窗。\n2. 十分鐘後再讀一次溫度。\n3. 仍超過上限時，通知值班主管。', { page: 4, region: [70, 236, 760, 170], heading: '超過上限時的處理' }, 'src1guidep4', 'extracted'],
  ]),
  ...unitsOf('src2panel', [
    ['image', '控制面板 A 的照片，時間 07:04。面板有三個讀值：溫度、相對濕度、二氧化碳，下方提示「溫度偏高」。', {}, 'src2panelimg', 'vlm'],
    ['image', '溫度讀值為 **31 °C**，以橘色顯示。', { region: [100, 250, 320, 330] }, 'src2panelimg', 'vlm'],
    ['text', '提示：溫度偏高', { region: [100, 630, 1080, 70] }, 'src2panelimg', 'ocr'],
  ]),
  ...unitsOf('src3round', [
    ['frame', '人員開始走道巡檢，屋頂通風窗關閉。', { t_start: 0, t_end: 6 }, 'src3roundf1', 'vlm'],
    ['transcript', '現在七點零四分，面板顯示溫度偏高。', { t_start: 6, t_end: 12 }, 'src3roundf2', 'asr'],
    ['frame', '屋頂通風窗由關閉變成開啟，畫面時間 07:06。', { t_start: 12, t_end: 19, region: [430, 10, 240, 100] }, 'src3roundf3', 'vlm'],
    ['frame', '巡檢結束，通風窗維持開啟，畫面時間 07:16。', { t_start: 19, t_end: 24 }, 'src3roundf4', 'vlm'],
  ]),
  ...unitsOf('src4notes', [
    ['text', '07:04 控制面板 A 的溫度偏高，已依手冊處理。\n07:16 重新讀取溫度為 27 °C，回到範圍內。', { heading: '早班' }, null, 'extracted'],
    ['text', '- 補充二號走道的標籤\n- 確認通風窗馬達的保養日期', { heading: '待辦' }, null, 'extracted'],
  ]),
  ...unitsOf('src5scans', [
    ['page', '通風窗二號馬達已上油。\n下次保養：一個月後。', { page: 1, region: [70, 236, 760, 90] }, 'src5scansp1', 'ocr'],
  ]),
];

/** 檔案之間的 link，最強的在前。src6clips 沒有 link；same_day 預設隱藏。 */
const link = (id, type, strength, reason, [from, fromEvidence], [to, toEvidence], directed = false) => ({
  id, type, directed, strength, reason,
  ends: [[from, fromEvidence], [to, toEvidence]].map(([unit_id, evidence]) => ({ source_id: unit_id.split('-')[0], unit_id, evidence })),
});
export const links = [
  link('link1', 'mentions', 1, 'handover.md contains the title of greenhouse-guide.pdf: “手冊”.', ['src4notes-1', '已依手冊處理'], ['src1guide-1', '這份手冊說明霧嶺溫室每天的巡檢方式'], true),
  link('link2', 'same_view', 0.92, '40 details lie in the same arrangement in both pictures.', ['src2panel-1', 'the picture'], ['src3round-2', 'the frame at 0:06']),
  link('link3', 'same_name', 0.6, 'Both files name 控制面板. 2 files of the library do.', ['src1guide-2', '查看控制面板的溫度與濕度'], ['src2panel-1', '控制面板 A 的照片']),
  link('link4', 'same_day', 0.5, 'Both files carry the date 2026-01-03. 2 files of the library do.', ['src4notes-1', '07:04 控制面板 A'], ['src5scans-1', '通風窗二號馬達已上油']),
];
/** read 列出的相關檔案，和 links 相同，從 src1guide 看過去。 */
const RELATED = [
  { path: 'notes/handover.md', unit_id: 'src4notes-1', type: 'mentions', direction: 'from_related', reason: links[0].reason },
  { path: 'photos/control-panel.png', unit_id: 'src2panel-1', type: 'same_name', direction: null, reason: links[2].reason },
];

/** 上千個單元的檔案，用來確認長清單。 */
export const longFile = {
  source: source('src7long', 'notes/sensor-log.txt', 'text/plain', 'indexed', { parser: 'plain-text' }),
  units: unitsOf('src7long', Array.from({ length: 1200 }, (_, i) => ['text', `第 ${i + 1} 筆讀值：溫度 ${18 + (i % 10)} °C。\n`.repeat(1 + (i % 4)), { heading: `讀值 ${i + 1}` }, null, 'extracted'])),
};

/** 匯入時的模型呼叫。tokens 是 null 時，模型沒有回報用量。 */
const modelCall = (purpose, ms, tokens, error = null) => ({
  after: 0, type: 'model.called', payload: { purpose, model: `mock-${purpose}`, ms, input_tokens: tokens?.[0] ?? null, output_tokens: tokens?.[1] ?? null, error },
});

/** 上傳檔案的匯入過程。failure 是失敗的原因；cached 使用快取，所以沒有描述用的呼叫；silent 的模型沒有回報 token。 */
export function uploadScript(job, uploaded, { failure, cached, silent } = {}) {
  const { id, path } = uploaded;
  const stage = (name, ms) => ({ after: 400, type: 'source.stage', payload: { source_id: id, stage: name, ms, detail: null } });
  return [
    { after: 0, type: 'job.started', payload: { ...job, status: 'running' } },
    { after: 200, type: 'source.started', payload: { source_id: id, path } },
    stage('parse', 380),
    ...(failure ? [] : [
      ...(cached ? [] : [modelCall('describe', 400, silent ? null : [1200, 340])]), stage('describe', cached ? 3 : 420),
      modelCall('embed', 80, [60, 0]), stage('index', 90),
    ]),
    { after: 150, type: 'source.finished', cached: cached ? 1 : 0, payload: { source_id: id, status: failure ? 'failed' : 'indexed', units: failure ? 0 : 1, assets: 0, error: failure ?? null } },
    { after: 100, type: 'job.finished', payload: { ...job, status: 'finished', done: failure ? 0 : 1, failed: failure ? 1 : 0 } },
  ];
}

/** 事件的 `after` 是與前一個事件的間隔（毫秒），由 mock server 換算成 ts。 */
export function jobScript(job) {
  const events = [{ after: 0, type: 'job.started', payload: { ...job, status: 'running', done: 0, failed: 0 } }];
  let failed = 0;
  for (const s of sources) {
    const own = units.filter((u) => u.source_id === s.id).length;
    const pictures = assets.filter((a) => a.record.source_id === s.id).length;
    events.push({ after: 200, type: 'source.started', payload: { source_id: s.id, path: s.path } });
    events.push({ after: 500, type: 'source.stage', payload: { source_id: s.id, stage: 'parse', ms: 480, detail: s.parser } });
    if (s.status === 'failed') {
      failed += 1;
    } else {
      // 影片的語音模型沒有回報 token。
      const called = (...args) => events.push({ ...modelCall(...args), file: s.id }); // 事件沒有檔案的 id，file 只讓 mock server 挑選
      for (let i = 0; i < pictures; i += 1) called('describe', 600, [1000 + i, 200]);
      if (s.media_type.startsWith('video/')) called('transcribe', 300, null);
      events.push({ after: 700, type: 'source.stage', payload: { source_id: s.id, stage: 'describe', ms: 690, detail: `${pictures} frames` } });
      called('embed', 150, [own * 40, 0]);
      events.push({ after: 300, type: 'source.stage', payload: { source_id: s.id, stage: 'index', ms: 210, detail: `${own} units` } });
    }
    events.push({ after: 150, type: 'source.finished', payload: { source_id: s.id, status: s.status, units: own, assets: pictures, error: s.error } });
  }
  events.push({ after: 200, type: 'job.finished', payload: { ...job, status: 'finished', done: sources.length - failed, failed } });
  return events;
}

const call = (call_id, tool, args, result) => [
  { after: 500, type: 'model.called', payload: { purpose: 'agent', model: 'mock-model', ms: 500, input_tokens: 900, output_tokens: 60, error: null } },
  { after: 60, type: 'tool.called', payload: { call_id, tool, args } },
  { after: result.ms, type: 'tool.returned', payload: { call_id, tool, unit_ids: [], asset_ids: [], error: null, ...result } },
];

const answer = `**有，早上的溫度超過手冊上限。**

- 手冊規定溫度上限為 28 °C [src1guide-3]。
- 07:04 的控制面板顯示 31 °C，高出 3 °C [src2panel-2]。
- 人員接著開啟屋頂通風窗，影片可以看到窗戶由關閉變成開啟 [src3round-3]。`;

/** 外部 agent 先呼叫 start，所以比內建 agent 多一個步驟。 */
export const opening = (run) => [
  { after: 0, type: 'run.started', payload: { ...run, status: 'running' } },
  ...(run.agent === 'builtin' ? [] : [
    { after: 1, type: 'tool.called', payload: { call_id: 'c0', tool: 'start', args: { question: run.question, agent: run.agent } } },
    { after: 1, type: 'tool.returned', payload: { call_id: 'c0', tool: 'start', ms: 0, summary: 'Up to 30 calls', unit_ids: [], asset_ids: [], error: null } },
  ]),
];

/** 改用英文以前的紀錄，摘要是中文。 */
const OLD_SUMMARIES = [
  [/^Up to (\d+) calls$/, '最多查詢 $1 次'], [/^Found (\d+) units?/, '找到 $1 個單元'], [/^Rejected (\d+) citations?$/, '退回 $1 個引用'],
  [/^Accepted (\d+) citations?$/, '接受 $1 個引用'],
];
const recordedBefore = (script) => (run) => script(run).map(({ payload: { related, ...payload }, ...rest }) => { // 當時還沒有 related
  const event = { ...rest, payload };
  const summary = event.payload.summary && OLD_SUMMARIES.reduce((text, [pattern, old]) => text.replace(pattern, old), event.payload.summary);
  return summary ? { ...event, payload: { ...event.payload, summary } } : event;
});

/** 太長而被截斷的思考文字，正好 20,000 個字元。 */
export const LONG_THOUGHT = Array.from({ length: 400 }, (_, i) => `${i + 1}. Reading ${(i % 24) + 1}: compare the panel with the limits on page 3 before deciding.\n`).join('').slice(0, 20_000);

/** 內建 agent 每次模型呼叫的思考文字，依序對應；沒有文字的那一次是 null。 */
const THOUGHTS = [
  'I need two facts: the upper limit in the manual, and the reading from this morning. Start with the manual.',
  'src1guide-3 looks like the table of limits. A search excerpt is not enough to cite, so I should read the whole unit.\n\nThings to confirm:\n- the upper limit for temperature\n- the unit, °C or °F\n- whether page 4 describes what to do when a value is over the limit',
  LONG_THOUGHT,
  null,
  'Panel 31, limit 28. So yes. Video should show vent opening. Answer now.\n\nDraft: **Yes, it was over the limit.** The limit is 28 °C [src1guide-3] and the panel shows 31 °C [src2panel-2]. The vent was opened [src3round-3].',
  'The submission was rejected because I had not looked at src3round-3 myself. View that frame first, then submit again.',
  'The frame shows the roof vent open. All three citations have now been read or viewed.',
];
const withThinking = (run, events) => {
  let index = 0;
  return events.map((event) => {
    if (event.type !== 'model.called' || run.agent !== 'builtin') return event;
    const thinking = THOUGHTS[index];
    index += 1;
    return { ...event, payload: { ...event.payload, thinking, thinking_truncated: thinking === LONG_THOUGHT } };
  });
};

export function answeredScript(run) {
  const citations = ['src1guide-3', 'src2panel-2', 'src3round-3'];
  return withThinking(run, [
    ...opening(run),
    ...call('c1', 'search', { query: '溫室 溫度 上限', limit: 8 }, { ms: 320, summary: 'Found 4 units', unit_ids: ['src1guide-3', 'src1guide-4', 'src2panel-1', 'src4notes-1'] }),
    ...call('c2', 'read', { unit_id: 'src1guide-3', before: 0, after: 0 }, { ms: 90, summary: 'greenhouse-guide.pdf, page 3, 環境範圍', unit_ids: ['src1guide-3'], related: RELATED }),
    ...call('c3', 'view', { unit_id: 'src2panel-2', region: [100, 250, 320, 330] }, { ms: 420, summary: 'control-panel.png · 1280×800 · region 100, 250, 320, 330', unit_ids: ['src2panel-1', 'src2panel-2'], asset_ids: ['src2panelimg'] }),
    ...call('c4', 'search', { query: '開啟 通風窗', limit: 8, kinds: ['frame', 'transcript'] }, { ms: 280, summary: 'Found 2 units (keywords only)', unit_ids: ['src3round-3', 'src3round-4'] }),
    ...call('c5', 'submit', { answer, citations, status: 'answered' }, { ms: 40, summary: 'Rejected 1 citation' }),
    ...call('c6', 'view', { unit_id: 'src3round-3' }, { ms: 460, summary: 'morning-round.webm, 0:12–0:19 · 960×540', unit_ids: ['src3round-3'], asset_ids: ['src3roundf3'] }),
    ...call('c7', 'submit', { answer, citations, status: 'answered' }, { ms: 50, summary: 'Accepted 3 citations', unit_ids: citations }),
    { after: 80, type: 'run.finished', payload: { ...run, status: 'answered', answer, citations, usage: { input_tokens: 6300, output_tokens: 420 } } },
  ]);
}

export function insufficientScript(run) {
  const reply = '現有檔案沒有記錄灌溉水量，所以無法回答。交接紀錄只提到溫度與待辦事項 [src4notes-1]。';
  const citations = ['src4notes-1'];
  return [
    ...opening(run),
    ...call('c1', 'search', { query: '灌溉 水量 紀錄', limit: 8 }, { ms: 300, summary: 'Found 1 unit', unit_ids: ['src4notes-1'] }),
    ...call('c2', 'read', { unit_id: 'src4notes-1', before: 0, after: 1 }, { ms: 80, summary: 'handover.md, 早班 · 2 units', unit_ids: ['src4notes-1', 'src4notes-2'] }),
    ...call('c3', 'submit', { answer: reply, citations, status: 'insufficient' }, { ms: 40, summary: 'Accepted 1 citation', unit_ids: citations }),
    { after: 80, type: 'run.finished', payload: { ...run, status: 'insufficient', answer: reply, citations, usage: { input_tokens: 2700, output_tokens: 180 } } },
  ];
}

export function failedScript(run) {
  return [
    ...opening(run),
    ...call('c1', 'search', { query: '通風窗 保養', limit: 8 }, { ms: 310, summary: 'Found 1 unit', unit_ids: ['src5scans-1'] }),
    ...call('c2', 'view', { unit_id: 'src5scans-1', region: [0, 0, 4000, 4000] }, {
      ms: 12, summary: 'Failed',
      error: 'Invalid arguments for view. region: The region is outside of the picture. The picture is 900 x 1200 pixels, so x + width must be at most 900 and y + height must be at most 1200.',
    }),
    { after: 900, type: 'model.called', payload: { purpose: 'agent', model: 'mock-model', ms: 900, input_tokens: 0, output_tokens: 0, error: 'ReadTimeout: no reply from the model' } },
    { after: 50, type: 'run.finished', payload: { ...run, status: 'failed', answer: 'The model call failed: ReadTimeout: no reply from the model', citations: [], usage: null } },
  ];
}

export const pastRuns = [
  { id: 'runcodex1', agent: 'codex', question: '早上巡檢時，溫室溫度有沒有超過手冊上限？人員做了什麼處理？', script: recordedBefore(answeredScript), minutesAgo: 45 },
  { id: 'runhermes1', agent: 'hermes', question: '昨天的灌溉水量是多少？', script: insufficientScript, minutesAgo: 90 },
  { id: 'runbuiltin1', agent: 'builtin', question: '通風窗馬達下次什麼時候保養？', script: failedScript, minutesAgo: 180 },
];

/** 惡意文字，用來確認所有欄位都只顯示成文字。 */
export const HOSTILE = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';
