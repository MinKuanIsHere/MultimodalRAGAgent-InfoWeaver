// 事件 → 畫面需要的狀態。即時、重播和離線 Demo 都使用這裡的純函式。
import { millis, sourceIdOf } from './format.js';
import { englishSummary } from './old-format.js';

const RUN_DEFAULTS = { status: 'running', answer: null, citations: [], usage: null };

/** submit 被退回時沒有 error，只有摘要說明退回幾個引用。 */
const REJECTED = /^Rejected \d+ citation/;

/** 模型用量。unreported 是沒有回報 token 的模型與次數；它們不能當成 0，所以要分開計算。 */
export const emptyUsage = () => ({ calls: 0, failed: 0, input: 0, output: 0, unreported: {} });
function addCall(usage, { model, input_tokens: input, output_tokens: output, error }) {
  usage.calls += 1;
  if (error) usage.failed += 1;
  if ((input ?? null) === null && (output ?? null) === null) usage.unreported[model] = (usage.unreported[model] ?? 0) + 1;
  usage.input += input ?? 0;
  usage.output += output ?? 0;
}
const CITED = /\[([a-z0-9]+-\d+)\]/g;

/** 提交時引用、但這次問答還沒有讀過或看過的單元。答案內的 [unit id] 也算引用。 */
function unseenCitations({ citations, answer }, delivered) {
  const written = [...String(answer ?? '').matchAll(CITED)].map(([, id]) => id);
  return [...new Set([...(Array.isArray(citations) ? citations.map(String) : []), ...written])].filter((id) => !delivered.has(id));
}

/**
 * 哪些檔案曾經被 read 列為相關檔案。只說明先後順序：之後開啟這個檔案，不代表是因為它被列出。
 * 列出以前就開啟過的檔案不算。
 */
function createListed() {
  const opened = new Set();
  const listed = new Map(); // source id → { step, source }：在第幾步、讀取哪個檔案時列出
  const target = ({ tool, args, result }) => {
    const unit = args.unit_id ?? result?.unit_ids[0];
    return (tool === 'read' || tool === 'view') && typeof unit === 'string' ? sourceIdOf(unit) : null;
  };
  return {
    mark(step) { step.listed = listed.get(target(step)) ?? null; },
    finish(step, number) {
      const source = target(step);
      if (!source) return;
      opened.add(source);
      for (const { unit_id: unit } of step.result.related ?? []) {
        const id = sourceIdOf(unit);
        if (!opened.has(id) && !listed.has(id)) listed.set(id, { step: number, source });
      }
    },
  };
}

/** 把 run 的事件整理成步驟、統計與最後答案。 */
export function runModel(events, base = {}) {
  const listed = createListed();
  const numberOf = (step) => steps.filter((s) => s.kind === 'tool').indexOf(step) + 1;
  let run = { ...RUN_DEFAULTS, ...base };
  const steps = [];
  const calls = new Map();
  const viewed = [];
  const delivered = new Set();
  const usage = emptyUsage();
  let error = null;
  let finished = false;

  for (const { type, payload = {}, seq, ts } of events) {
    if (type === 'run.started' || type === 'run.finished') {
      run = { ...run, ...payload };
      finished = type === 'run.finished';
      // 失敗的 run 把原因放在 answer。
      if (finished && payload.status === 'failed' && payload.answer) error = payload.answer;
    } else if (type === 'model.called') {
      addCall(usage, payload);
      error = payload.error ?? null;
      // 舊紀錄和外部 agent 沒有 thinking；空白的文字和沒有一樣。
      const thinking = typeof payload.thinking === 'string' && payload.thinking.trim() ? payload.thinking : null;
      steps.push({ kind: 'model', key: `m${seq}`, ...payload, thinking });
    } else if (type === 'tool.called') {
      const step = { kind: 'tool', key: `t${payload.call_id}`, tool: payload.tool, args: payload.args ?? {}, startedAt: ts, result: null };
      calls.set(payload.call_id, step);
      steps.push(step);
      listed.mark(step);
    } else if (type === 'tool.returned') {
      let step = calls.get(payload.call_id);
      if (!step) {
        step = { kind: 'tool', key: `t${payload.call_id}`, tool: payload.tool, args: {}, startedAt: ts };
        steps.push(step);
      }
      step.result = { ...payload, summary: englishSummary(payload.summary), unit_ids: payload.unit_ids ?? [], asset_ids: payload.asset_ids ?? [], related: Array.isArray(payload.related) ? payload.related : undefined };
      if (!step.listed) listed.mark(step);
      for (const id of step.result.asset_ids) if (!viewed.includes(id)) viewed.push(id);
      if (!payload.error) {
        listed.finish(step, numberOf(step));
        if (step.tool === 'read' || step.tool === 'view') step.result.unit_ids.forEach((id) => delivered.add(id));
        if (step.tool === 'submit' && REJECTED.test(step.result.summary)) step.rejected = unseenCitations(step.args, delivered);
      }
    }
  }
  // 沒有事件但已經結束的問答，仍然要顯示結果與狀態。
  if (!events.length && run.status !== 'running') {
    finished = true;
    if (run.status === 'failed') error = run.answer;
  }
  // 問答結束後不會再有結果，沒有回傳的呼叫不能一直顯示成執行中。
  if (finished) for (const step of steps) if (step.result === null) step.abandoned = true;

  const started = millis(run.started_at) ?? millis(events[0]?.ts);
  const ended = finished ? millis(events.at(-1)?.ts) ?? millis(run.finished_at) : null;
  return {
    run: { ...run, citations: run.citations ?? [] },
    steps,
    viewed,
    finished,
    error: run.status === 'failed' ? error ?? 'The run stopped, and no reason was recorded.' : null,
    toolCalls: steps.filter((s) => s.kind === 'tool').length,
    usage,
    tokens: {
      input: run.usage?.input_tokens ?? usage.input,
      output: run.usage?.output_tokens ?? usage.output,
    },
    elapsed: started !== null && ended !== null ? ended - started : null,
    /** 到最後一個事件為止經過的時間，重播時使用。 */
    soFar: Math.max(0, (millis(events.at(-1)?.ts) ?? 0) - (started ?? 0)),
  };
}

/** 畫面上要列出的步驟：工具呼叫、失敗的模型呼叫，以及有思考文字的模型呼叫。 */
export const shownSteps = (steps) => steps.filter((s) => s.kind === 'tool' || s.error || s.thinking);

export const jobActive =(job) => job.status === 'queued' || job.status === 'running';
/** 匯入的結果，用來判斷是否又重新執行過。 */
export const jobResult = ({ status, done, failed }) => `${status} ${done ?? 0} ${failed ?? 0}`;

/**
 * 同一個階段可能分成幾段，而且可以同時進行，例如影片的語音與畫面。
 * 每段的 ms 是自己的耗時，結束時間是事件的時間；重疊的部分只算一次。
 */
function stageTime(parts) {
  if (parts.length === 1 || parts.some((p) => p.end === null)) return parts.reduce((sum, p) => sum + p.ms, 0);
  let total = 0;
  let covered = -Infinity;
  for (const { end, ms } of [...parts].sort((a, b) => (a.end - a.ms) - (b.end - b.ms))) {
    total += Math.max(0, end - Math.max(covered, end - ms));
    covered = Math.max(covered, end);
  }
  return total;
}

/** describe 階段要處理幾個項目。事件的說明是「14 frames」或「speech, 2 parts」；單張圖片沒有說明。 */
const describedItems = (parts) => parts.reduce((sum, { detail }) => sum + Number(/(\d+) (?:pages|frames|parts)\b/.exec(detail ?? '')?.[1] ?? 1), 0);

const VIDEO = /\.(mp4|m4v|mov|mkv|avi|webm)$/i;
/** 執行中的檔案正在進行的階段。階段結束時才有事件，所以從已經結束的部分推算。 */
function activeStage({ status, path, stages }) {
  if (status !== 'parsing' || stages.index) return null;
  const parsed = stages.parse?.parts ?? [];
  if (!parsed.length || VIDEO.test(path) && parsed.length === 1 && parsed[0].detail === 'audio') return 'parse';
  return (stages.describe?.parts.length ?? 0) < parsed.length ? 'describe' : 'index';
}

/**
 * 把匯入的事件整理成每個檔案的階段、耗時，以及整個匯入的模型用量。
 * model.called 沒有檔案的 id，所以用量只能算到整個匯入。
 * 重新執行時會再收到 job.started，之前的檔案狀態與用量都不再適用，只留下 earlierCalls。
 */
export function jobModel(events, base = {}) {
  let job = { status: 'running', total: 0, ...base };
  const files = new Map();
  const file = (id) => {
    if (!files.has(id)) files.set(id, { source_id: id, path: id, status: 'parsing', stages: {}, error: null, startedAt: null, elapsed: null });
    return files.get(id);
  };
  let finished = false;
  let usage = emptyUsage();
  let described = 0; // 扣掉建立索引用的 embedding
  let earlierCalls = 0;
  let startedAt = null;
  let elapsed = null;
  for (const { type, payload = {}, ts } of events) {
    if (type === 'job.started' || type === 'job.finished') {
      job = { ...job, ...payload };
      finished = type === 'job.finished';
      if (finished) {
        elapsed = startedAt === null ? null : millis(ts) - startedAt;
      } else {
        files.clear();
        earlierCalls += usage.calls;
        [usage, described, startedAt, elapsed] = [emptyUsage(), 0, millis(ts), null];
      }
    } else if (type === 'source.started') {
      Object.assign(file(payload.source_id), { path: payload.path ?? payload.source_id, status: 'parsing', stages: {}, error: null, startedAt: ts ?? null, elapsed: null });
    } else if (type === 'source.stage') {
      const { stages } = file(payload.source_id);
      const parts = [...stages[payload.stage]?.parts ?? [], { ms: payload.ms, detail: payload.detail, end: millis(ts) }];
      stages[payload.stage] = { ms: stageTime(parts), detail: parts.map((p) => p.detail).filter(Boolean).join('; '), parts };
    } else if (type === 'source.finished') {
      const { status, units, assets, error } = payload;
      const target = file(payload.source_id);
      const from = millis(target.startedAt);
      Object.assign(target, { status, units, assets, error: error ?? null, elapsed: from === null ? null : millis(ts) - from });
    } else if (type === 'model.called') {
      addCall(usage, payload);
      if (payload.purpose !== 'embed') described += 1;
    }
  }
  const list = [...files.values()];
  for (const item of list) item.active = activeStage(item);
  const count = (...statuses) => list.filter((f) => statuses.includes(f.status)).length;
  const items = list.reduce((sum, f) => sum + (f.stages.describe ? describedItems(f.stages.describe.parts) : 0), 0);
  return {
    // done 只計算可以使用的檔案，和 failed 相加才是已處理的數量。
    job: finished ? job : { ...job, done: count('indexed', 'partial'), failed: count('failed') },
    files: list,
    finished,
    startedAt,
    elapsed,
    usage,
    earlierCalls,
    /**
     * 每個要描述的項目至少需要一次模型呼叫，次數較少代表使用了快取。exact：完全沒有呼叫。
     * 有檔案不完整時，也可能是項目無法讀取，所以 certain 是 false。
     */
    reused: finished && items > described
      ? { count: items - described, items, exact: described === 0, certain: list.every((f) => f.status === 'indexed') } : null,
  };
}

/** 重播時縮短過長的等待，也避免步驟快到看不清楚。 */
export function replayDelay(previous, next, speed = 1) {
  const gap = (millis(next?.ts) ?? 0) - (millis(previous?.ts) ?? 0);
  return Math.min(1600, Math.max(250, gap)) / speed;
}

const RESULTS = new Set(['tool.returned', 'source.stage', 'source.finished', 'run.finished', 'job.finished']);

/** 「上一步」和「下一步」停留的位置，以事件數表示：每個有結果的事件。最後一個結果和結束的事件算同一步。 */
export function replayStops(events) {
  const stops = [];
  events.forEach(({ type, payload }, i) => {
    const ending = /^(run|job)\.finished$/.test(events[i + 1]?.type) && i + 2 === events.length;
    if ((RESULTS.has(type) || payload?.error) && !ending) stops.push(i + 1);
  });
  return stops;
}
