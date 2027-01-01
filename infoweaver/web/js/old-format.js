// 改用英文以前的紀錄，工具的摘要是中文。只在顯示時換成目前的英文格式，紀錄本身不變。
const many = (count, noun) => `${count} ${noun}${count === '1' ? '' : 's'}`;

const PHRASES = [
  [/^最多查詢 (\d+) 次$/, (_, n) => `Up to ${many(n, 'call')}`],
  [/^找到 (\d+) 個單元/, (_, n) => `Found ${many(n, 'unit')}`],
  [/^退回 (\d+) 個引用$/, (_, n) => `Rejected ${many(n, 'citation')}`],
  [/^接受 (\d+) 個引用$/, (_, n) => `Accepted ${many(n, 'citation')}`],
  [/^呼叫(?:失敗|中斷)$/, () => 'Failed'],
  [/（已降級：只有關鍵字搜尋）$/, () => ' (keywords only)'],
  [/（過長，未全部回傳）$/, () => ' (too long, partly returned)'],
  [/，(\d+)x(\d+)/, (_, width, height) => ` · ${width}×${height}`],
  [/，共 (\d+) 個單元/, (_, n) => ` · ${many(n, 'unit')}`],
  [/，第 (\d+) 頁(，)?/, (_, page, more) => `, page ${page}${more ? ', ' : ''}`],
  [/，([\d.]+) 到 ([\d.]+) 秒/, (_, from, to) => `, ${from}–${to} s`],
  [/，([\d.]+) 秒/, (_, at) => `, ${at} s`],
  [/，區域 \[([\d, ]+)\]/, (_, region) => ` · region ${region}`],
  [/，縮為 ([\d.]+) 倍/, (_, scale) => ` · scaled ${Number(Number(scale).toPrecision(2))}×`],
  [/(\.\w{1,5})，/, (_, suffix) => `${suffix}, `],
];

export const englishSummary = (summary) => (typeof summary === 'string'
  ? PHRASES.reduce((text, [pattern, english]) => text.replace(pattern, english), summary) : summary);
