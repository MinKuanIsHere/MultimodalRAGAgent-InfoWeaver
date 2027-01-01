// 一次問答的畫面：問題、執行者與狀態、步驟、答案，由上往下排列。即時、重播和離線 Demo 共用。
import { h, icon, replace } from './dom.js';
import {
  AGENTS, TOOLS, UNIT_KINDS, count, duration, elapsed as spent, fileName, locatorLabel, lookup, number, plainText, secondsSince, sourceIdOf,
} from './format.js';
import { relatedLabel } from './links.js';
import { renderMarkdown } from './markdown.js';
import { metric, tokenMetrics, unreportedNote } from './metrics.js';
import { runModel, shownSteps } from './timeline.js';
import { agentBadge, button, chip, notice, runChip, since } from './ui.js';
import { assetPicture } from './viewer.js';

const VISIBLE_EVIDENCE = 4;
// 等待的秒數：說明原因、提醒可能已經停止。
const EXPLAIN_WAIT_AFTER = 15;
const LONG_WAIT_AFTER = 300;

/** 內建 agent 會自行逾時；外部 agent 停止時，伺服器不會知道。 */
function explainWait(agent, seconds) {
  if (seconds < EXPLAIN_WAIT_AFTER) return '';
  const long = seconds >= LONG_WAIT_AFTER;
  if (agent === 'builtin') return long ? 'This is longer than usual. The run stops by itself at its time limit.' : 'One model reply can take more than a minute.';
  const name = AGENTS[agent] && agent !== 'other' ? AGENTS[agent].label : 'The external agent';
  return long
    ? `${name} may have stopped. Check it where you started it. The run stays open until it submits an answer.`
    : `${name} runs outside this page. Its next step appears here by itself.`;
}

/**
 * open(unitId) 開啟證據。reading() 表示使用者往上捲，正在看前面的內容。
 * stepTitle(step, describe) 換掉工具步驟的標題，idle 換掉等待模型時的文字；預設是工具名稱與 Thinking。
 * refusalNote(run) 是證據不足時補充的說明。
 */
export function createRunView(data, { open, reading = () => false, stepTitle = (step) => lookup(TOOLS, step.tool).label, idle = 'Thinking', refusalNote }) {
  const sourceNames = new Map();
  const nameOf = (sourceId) => {
    if (!sourceNames.has(sourceId)) {
      sourceNames.set(sourceId, data.getSource(sourceId).then((s) => fileName(s.path)).catch(() => sourceId));
    }
    return sourceNames.get(sourceId);
  };
  /** 事件只帶 unit id，檔名與位置在讀到單元後補上。 */
  const describe = async (unitId, fill) => {
    const [name, unit] = await Promise.all([nameOf(sourceIdOf(unitId)), data.getUnit(unitId).catch(() => null)]);
    fill(name, unit);
  };

  function evidenceRow(unitId) {
    if (!data.hasUnit(unitId)) {
      return h('li', { class: 'evidence excluded' }, h('span', { class: 'kind' }, icon('files')),
        h('span', { class: 'ev-main' }, h('span', { class: 'ev-title' }, unitId), h('span', { class: 'ev-text' }, 'Not included in the demo')));
    }
    const mark = h('span', { class: 'kind' }, icon('files'));
    const title = h('span', { class: 'ev-title' }, unitId);
    const snippet = h('span', { class: 'ev-text' });
    describe(unitId, (name, unit) => {
      if (!unit) return;
      replace(mark, icon(lookup(UNIT_KINDS, unit.kind).icon));
      replace(title, h('b', {}, name), ` · ${locatorLabel(unit.locator)}`);
      snippet.textContent = plainText(unit.text).slice(0, 120);
    });
    return h('li', {}, h('button', { type: 'button', class: 'evidence', dataset: { unit: unitId }, onclick: () => open(unitId) },
      mark, h('span', { class: 'ev-main' }, title, snippet)));
  }

  function evidenceList(ids) {
    if (!ids.length) return null;
    const rest = ids.slice(VISIBLE_EVIDENCE);
    return [
      h('ul', { class: 'evidence-list' }, ids.slice(0, VISIBLE_EVIDENCE).map(evidenceRow)),
      rest.length > 0 && h('details', {}, h('summary', {}, `${rest.length} more`), h('ul', { class: 'evidence-list' }, rest.map(evidenceRow))),
    ];
  }

  /** read 列出的相關檔案，預設收起。舊的問答、link 關閉或檔案沒有 link 時，紀錄沒有 related，這時和以前相同。 */
  function relatedFiles({ related }) {
    if (!related?.length) return null;
    return h('details', { class: 'related' }, h('summary', {}, `${count(related.length, 'related file')} listed`),
      h('ul', { class: 'related-list' }, related.map((item) => {
        const name = h('b', {}, fileName(item.path));
        const text = [h('span', { class: 'related-top' }, name, h('span', { class: 'link-type' }, relatedLabel(item))), h('span', { class: 'related-why' }, item.reason)];
        return h('li', {}, data.hasUnit(item.unit_id)
          ? h('button', { type: 'button', class: 'related-file', dataset: { unit: item.unit_id }, onclick: () => open(item.unit_id) }, text)
          : h('div', { class: 'related-file excluded' }, text, h('span', { class: 'related-why' }, 'Not included in the demo')));
      })),
      h('p', { class: 'step-sum' }, 'The agent saw these names and reasons after the text. It decides by itself whether to open one.'));
  }

  function listedNote({ listed }) {
    if (!listed) return null;
    const source = h('span', {}, 'another file');
    nameOf(listed.source).then((name) => { source.textContent = name; });
    return h('p', { class: 'step-listed' }, h('span', { class: 'listed-mark' }, 'Listed as related'),
      h('span', {}, `Step ${listed.step} listed this file when it read `, source, '. This shows the order only, not why the agent opened it.'));
  }

  function viewedPicture(assetId, unitId, region) {
    const holder = h('span', { class: 'shot' });
    const paint = (area, alt) => replace(holder, assetPicture(data, assetId, { region: area, alt }));
    if (Array.isArray(region)) paint(region, 'The region the agent looked at');
    else if (unitId) describe(unitId, (name) => paint(null, `The whole picture the agent looked at, from ${name}`));
    else paint(null, 'The whole picture the agent looked at');
    if (!unitId) return holder;
    return h('button', { type: 'button', class: 'shot-btn', 'aria-label': 'Open the source of this picture', onclick: () => open(unitId) }, holder);
  }

  function describeArgs({ tool, args }) {
    const target = args.unit_id ?? args.asset_id;
    if (tool === 'search') {
      const kinds = Array.isArray(args.kinds) ? args.kinds.map((k) => lookup(UNIT_KINDS, k).label.toLowerCase()).join(', ') : '';
      return `“${args.query ?? ''}”${kinds ? ` · only ${kinds}` : ''}`;
    }
    if (tool === 'start') return ''; // 問題與執行者已經在頁首
    if (tool === 'submit') {
      const cited = Array.isArray(args.citations) && args.citations.length ? `with ${count(args.citations.length, 'citation')}` : '';
      return [args.status === 'insufficient' && 'Reports that there is not enough evidence', cited].filter(Boolean).join(', ');
    }
    if (target) return Array.isArray(args.region) ? `${target} · zoomed in` : String(target);
    return Object.keys(args).length ? JSON.stringify(args) : '';
  }

  function outcome({ result, rejected, abandoned }) {
    if (abandoned) return h('p', { class: 'step-sum' }, 'The run ended before this call returned.');
    if (!result) return null;
    if (result.error) return h('p', { class: 'step-error' }, icon('alert'), h('span', {}, result.error));
    if (rejected) {
      return h('div', { class: 'step-rejected' },
        h('p', {}, chip('Rejected', 'orange'), h('b', {}, result.summary)),
        h('p', {}, 'An agent can only cite what it has read or looked at. It can correct this and submit again.'),
        rejected.length > 0 && h('p', {}, 'Not seen yet: ', rejected.map((id) => h('code', {}, id))));
    }
    return h('p', { class: 'step-sum' }, result.summary);
  }

  // 高度改變後才知道有沒有被收起的內容。延後一格更新，避免在同一次排版中又改變高度。
  const clamped = new ResizeObserver((entries) => requestAnimationFrame(() => {
    for (const { target } of entries) {
      const { scrollHeight, clientHeight, nextElementSibling: more } = target;
      if (more.getAttribute('aria-expanded') === 'false') more.hidden = scrollHeight <= clientHeight + 1;
    }
  }));

  /**
   * 模型回傳的思考文字。原樣顯示成文字，不解析 Markdown 或 HTML；預設只顯示開頭幾行。
   * 內容可能有還沒檢查引用的答案草稿，所以標示為未驗證，其中的 [unit id] 也不能點開。
   */
  function thoughtText({ thinking, thinking_truncated: cut }) {
    const text = h('div', { class: 'thought-text' }, thinking.trim());
    const more = h('button', { type: 'button', class: 'link expand', 'aria-expanded': 'false', hidden: true, onclick: () => {
      const open = more.getAttribute('aria-expanded') === 'false';
      more.setAttribute('aria-expanded', String(open));
      more.textContent = open ? 'Show less' : 'Show all';
      text.classList.toggle('open', open);
      // 展開後很長的文字在自己的範圍內捲動，所以要能用鍵盤操作。
      if (open) for (const [name, value] of [['tabindex', 0], ['role', 'group'], ['aria-label', 'Thinking']]) text.setAttribute(name, value);
      else {
        for (const name of ['tabindex', 'role', 'aria-label']) text.removeAttribute(name);
        text.scrollTop = 0;
      }
    } }, 'Show all');
    clamped.observe(text);
    return [text, more, cut && h('p', { class: 'step-sum' }, `Only the first ${number(thinking.length)} characters were recorded.`)];
  }

  function stepNode(step, index) {
    if (step.kind === 'model') {
      return h('li', { class: step.error ? 'step failed' : 'thought' }, h('span', { class: 'step-ic' }, icon('model')), h('div', { class: 'step-body' },
        h('div', { class: 'step-head' }, h('b', {}, step.error ? 'Model call failed' : 'Thinking'),
          step.thinking && h('span', { class: 'unverified' }, 'Model’s own notes, unverified'),h('span', { class: 'ms' }, duration(step.ms))),
        step.error && h('p', { class: 'step-error' }, step.error),
        step.thinking && thoughtText(step)));
    }
    const info = lookup(TOOLS, step.tool);
    const { result } = step;
    const isView = step.tool === 'view';
    const state = [[result?.error, 'failed'], [step.rejected, 'rejected'], [!result && !step.abandoned, 'active']].find(([on]) => on)?.[1] ?? '';
    return h('li', { class: `step tool-${TOOLS[step.tool] ? step.tool : 'other'} ${state}` },
      h('span', { class: 'step-ic' }, icon(info.icon)),
      h('div', { class: 'step-body' },
        h('div', { class: 'step-head' },
          h('b', {}, `${index}. `, stepTitle(step, describe)),
          h('span', { class: 'ms' }, result ? duration(result.ms) : step.abandoned ? 'Not finished' : 'Working…')),
        h('p', { class: 'step-args' }, describeArgs(step)),
        listedNote(step),
        outcome(step),
        isView && result && h('div', { class: 'shots' }, result.asset_ids.map((id) =>
          viewedPicture(id, result.unit_ids.find((unitId) => unitId === step.args.unit_id) ?? result.unit_ids[0], step.args.region))),
        // 只有一個單元時，畫面本身就是它的連結。
        result && !(isView && result.asset_ids.length && result.unit_ids.length < 2) && evidenceList(result.unit_ids),
        result && !result.error && relatedFiles(result)));
  }

  function citationCard(unitId, position) {
    const thumb = h('span', { class: 'thumb' }, icon('files', false));
    const title = h('b', {}, unitId);
    const place = h('span', { class: 'place' });
    describe(unitId, (name, unit) => {
      title.textContent = name;
      place.textContent = unit ? locatorLabel(unit.locator) : 'This evidence unit was not found';
      if (unit?.asset_id && data.assetUrl(unit.asset_id)) replace(thumb, assetPicture(data, unit.asset_id, { region: unit.locator?.region }));
      else if (unit) replace(thumb, icon(lookup(UNIT_KINDS, unit.kind).icon, false));
    });
    return h('li', {}, h('button', { type: 'button', class: 'citation', dataset: { unit: unitId }, onclick: () => open(unitId) },
      thumb, h('span', { class: 'cite-main' }, h('span', { class: 'cite-top' }, h('span', { class: 'num' }, position), title), place)));
  }

  function answerNode({ run, finished, error }) {
    if (!finished) return null;
    if (run.status === 'failed') return h('div', { class: 'card answer failed' }, h('h2', { class: 'sec' }, 'No answer'), notice('red', h('b', {}, 'This run did not finish'), h('p', {}, error)));
    const renderCite = (id) => {
      const position = run.citations.indexOf(id) + 1;
      return position > 0 && h('button', { type: 'button', class: 'cite', 'aria-label': `Open source ${position}`, onclick: () => open(id) }, position);
    };
    return h('div', { class: `card answer ${run.status}` }, h('h2', { class: 'sec' }, 'Answer'),
      run.status === 'insufficient' && notice('orange', 'The files do not hold enough evidence, so the agent did not guess.'),
      refusalNote?.(run),
      run.answer ? renderMarkdown(run.answer, { renderCite }) : h('p', { class: 'muted' }, 'The answer is empty.'),
      run.citations.length > 0 && [
        h('h3', { class: 'sub' }, 'Sources'),
        h('ol', { class: 'citations' }, run.citations.map((id, i) => citationCard(id, i + 1))),
      ]);
  }

  // 外部 agent 的事件只有搜尋用的 embedding，不是 agent 自己的用量。
  const statsNode = ({ run, toolCalls, elapsed, tokens, usage }) => [
    agentBadge(run.agent), runChip(run.status), metric(duration(elapsed), 'total'),
    metric(number(toolCalls), toolCalls === 1 ? 'tool call' : 'tool calls'),
    run.agent === 'builtin' ? tokenMetrics(usage, tokens) : h('span', {}, 'Agent token usage not provided'),
    run.agent === 'builtin' && unreportedNote(usage).map((note) => h('span', { class: 'metric-notes' }, note)),
  ];

  const question = h('p', { class: 'question' });
  const stats = h('div', { class: 'run-stats', role: 'group', 'aria-label': 'Status and usage', hidden: true });
  const banner = h('div', { role: 'status' });
  const answer = h('div', { class: 'answer-slot' });
  const list = h('ol', { class: 'steps' });
  const fold = button('Hide steps', () => setFolded(!list.hidden), { class: 'link', 'aria-expanded': 'true' });
  const activity = h('b', {}, idle);
  const waited = h('span', { class: 'waited' });
  const progress = h('span', { class: 'so-far' });
  const reason = h('span', { class: 'reason-wait' });
  const waiting = h('div', { class: 'waiting' }, h('span', { class: 'pulse', 'aria-hidden': 'true' }), h('div', {}, activity, waited, progress, reason));
  const live = h('p', { class: 'sr-only', 'aria-live': 'polite' });
  const actions = h('div', { class: 'run-actions' }, fold);
  // 狀態與用量在最後，結束後才顯示；執行中只在目前的步驟旁顯示進行中與經過時間。
  const node = h('article', { class: 'run' }, question, actions, banner,
    h('section', { 'aria-label': 'Steps' }, list, waiting), answer, stats, live);

  function setFolded(folded) {
    list.hidden = folded;
    fold.setAttribute('aria-expanded', String(!folded));
    fold.textContent = folded ? 'Show steps' : 'Hide steps';
  }

  /** 內容沒變的區塊保留原本的節點，避免重播時失去 focus 或重新載入圖片。 */
  function sync(slot, signature, build) {
    if (slot.dataset.signature === signature) return;
    slot.dataset.signature = signature;
    replace(slot, build());
  }

  /** following：正在接收即時事件，不是重播。 */
  function update(events, base, { following = false } = {}) {
    const model = runModel(events, base);
    const { run, finished, error } = model;
    question.textContent = run.question ?? '';
    stats.hidden = !finished;
    sync(stats, JSON.stringify([finished, run.agent, run.status, model.toolCalls, model.elapsed, model.tokens, model.usage]), () => finished && statsNode(model));
    sync(progress, JSON.stringify([finished, following || model.soFar]), () => !finished && ['In progress, ', following ? since(run.started_at) : duration(model.soFar)]);
    sync(answer, JSON.stringify([finished, run.status, run.answer, run.citations, error]), () => answerNode(model));

    let index = 0;
    const steps = shownSteps(model.steps);
    steps.forEach((step, i) => {
      if (step.kind === 'tool') index += 1;
      const signature = JSON.stringify([step, index]);
      const existing = list.children[i];
      if (existing?.dataset.signature === signature) return;
      const next = stepNode(step, index);
      next.dataset.signature = signature;
      if (existing) existing.replaceWith(next);
      else {
        if (i === steps.length - 1) next.classList.add('enter'); // 只有最新的步驟有動畫，更新結果時沒有
        list.append(next);
      }
    });
    while (list.children.length > steps.length) list.lastElementChild.remove();
    // 執行中最新的一段顯示比較多行。使用者在看前面的內容時不收起，位置才不會跳動。
    const newest = finished ? -1 : steps.findLastIndex((step) => step.thinking);
    if (reading()) list.children[newest]?.classList.add('latest');
    else [...list.children].forEach((item, i) => item.classList.toggle('latest', i === newest));
    waiting.hidden = finished;
    const working = steps.some((step) => step.result === null);
    activity.textContent = working ? 'Working' : idle;

    const latest = steps.findLast((step) => step.kind === 'tool' || step.error);
    const label = latest && (latest.kind === 'model' ? 'Model call failed' : `Step ${index}: ${lookup(TOOLS, latest.tool).label}${latest.rejected ? ', rejected' : ''}`);
    const message = finished ? (error ? 'The run did not finish' : 'The answer is ready') : label;
    if (message && live.textContent !== message) live.textContent = message;
    return model;
  }

  function setConnection(status) {
    // 只在狀態改變時更新，重試期間才不會重複朗讀。
    sync(banner, String(status === 'reconnecting'), () => status === 'reconnecting' && notice('orange', 'Connection lost. Reconnecting; the steps so far are kept.'));
  }

  /** 距離上一個事件的秒數，讓人知道較慢的步驟仍在執行。 */
  function setWaited(seconds, agent) {
    waited.textContent = seconds < 1 ? '' : ` ${spent(seconds)}`;
    reason.textContent = explainWait(agent, seconds);
    waiting.classList.toggle('long', seconds >= LONG_WAIT_AFTER);
  }

  /** node 是完整的畫面；answer 與 stats 可以單獨放置，actions 可以加入其他按鈕。 */
  return { node, answer, stats, actions, update, setConnection, setWaited };
}

/** 訂閱執行中的 run；回傳停止函式。 */
export function followRun(data, view, run, { onFinish } = {}) {
  const events = [];
  // 單純的內嵌資料沒有「現在」，時間是錄製當時的時間，不能用來計算等待。
  const following = data.interactive;
  const tick = () => view.setWaited(secondsSince(events.at(-1)?.ts ?? run.started_at), run.agent);
  const timer = following ? setInterval(tick, 1000) : null;
  view.update(events, run, { following });
  const unsubscribe = data.subscribe(`run:${run.id}`, {
    onEvent: (event) => {
      events.push(event);
      if (view.update(events, run, { following }).finished) {
        clearInterval(timer);
        onFinish?.(events);
      } else if (timer) tick();
    },
    onStatus: view.setConnection,
  });
  return () => {
    clearInterval(timer);
    unsubscribe();
  };
}
