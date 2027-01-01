// Demo 換掉或加到平台頁面的部分：上方的標示與重播控制、上傳的進度、問題清單與輸入框，以及最下方的說明。
import { h, replace } from '../../infoweaver/web/js/dom.js';
import { AGENTS, bytes, count, duration, lookup, millis, when } from '../../infoweaver/web/js/format.js';
import { button, chip } from '../../infoweaver/web/js/ui.js';
import { createUploadList } from '../../infoweaver/web/js/uploads.js';
import { EARLIER, UPLOAD } from './replay-data.js';
import { replayControls } from './replay.js';

const PACE = 200;

/** 總時間由事件計算，和重播的時鐘與結果相同；run 的開始與結束時間可能差幾毫秒。 */
const span = ({ events }) => duration(millis(events.at(-1).ts) - millis(events[0].ts));

/**
 * 固定在內容上方：這是重播，不是連線中的服務；同一列是目前頁面的重播控制。
 * show(session)：上傳或問答的重播；沒有可以重播的過程時是 null，改為前往重播的連結。
 */
export function createBanner({ label, onReset, onStart, first }) {
  const slot = h('div', { class: 'replay-slot' });
  const links = h('nav', { class: 'replay-links', 'aria-label': 'Replays' },
    h('a', { class: 'btn', href: '#/sources' }, 'Go to upload replay'), h('a', { class: 'btn', href: `#/runs/${first.id}` }, 'Go to question replay'));
  const node = h('div', { class: 'demo-banner' }, h('div', { class: 'demo-row' },
    h('div', { class: 'demo-label' }, chip('Demo', 'purple'), h('b', {}, 'Replay of a real recording'), h('span', { class: 'muted' }, label)),
    slot, button(h('span', {}, 'Reset demo'), onReset, { iconName: 'restart', class: 'btn reset', 'aria-label': 'Reset demo' })));
  let shown; // 目前的 session
  let controls = null;
  setInterval(() => controls?.paint(), PACE);
  return {
    node,
    show(session) {
      if (session !== shown) {
        shown = session;
        controls = session && replayControls(session, {
          label: session.key === UPLOAD ? 'Upload replay controls' : 'Question replay controls', canSkip: session.key === UPLOAD, onStart: (options) => onStart(session, options),
        });
        replace(slot, controls ? controls.node : links);
      }
      controls?.paint();
    },
  };
}

/** 取代平台的上傳區。沒有拖放或選擇檔案，因為這裡不能上傳；控制在上方。 */
export function importArea(demo, { uploads, track }) {
  const { bundle, data } = demo;
  const session = data.session(UPLOAD);
  const [first] = bundle.uploads.map((u) => bundle.jobs.find((j) => j.job.id === u.job).job.created_at).sort();
  const later = bundle.runs.every(({ run }) => run.started_at > bundle.uploads.map((u) => bundle.jobs.find((j) => j.job.id === u.job).events.at(-1).ts).sort().at(-1));
  const names = h('ul', { class: 'plain-list' }, bundle.uploads.map((u) => h('li', {}, h('b', {}, u.name), h('span', { class: 'muted' }, ` ${bytes(u.size)}`))));
  const intro = h('div', { class: 'replay-intro' }, names,
    h('p', {}, 'Select ', h('b', {}, 'Replay'), ' at the top of this page to watch these files being uploaded and imported.'),
    h('p', { class: 'muted' }, `Nothing is uploaded from this page. It plays back the upload recorded on ${when(first)}, with the times, model calls and tokens of that recording.${later ? ' The questions in History were asked after this upload.' : ''}`));
  const done = h('p', { class: 'muted replay-done', hidden: true }, 'The files are ready. The times below are from the recording.');
  const list = createUploadList(uploads, { controls: false });
  const status = h('p', { class: 'sr-only', 'aria-live': 'polite' });
  const paint = () => {
    const { state } = session;
    intro.hidden = state !== 'idle';
    done.hidden = state !== 'ended';
    list.paint(uploads.items);
    const text = { idle: '', ended: 'The files are ready' }[state] ?? 'Replaying the upload';
    if (status.textContent !== text) status.textContent = text;
  };
  track(uploads.watch(paint));
  track(demo.watch(paint));
  paint();
  return h('section', { class: 'card upload', 'aria-label': 'Upload replay' }, h('h2', { class: 'sec' }, `Upload of ${count(bundle.uploads.length, 'file')}`), intro, done, list.node, status);
}

/** 驗收結果：同一題的幾次執行中有幾次正確，以及正在重播的這一次。 */
const checked = ({ correct, total, this_run: mine }) => [
  h('span', {}, `Acceptance check: ${correct} of ${count(total, 'run')} correct`),
  chip(mine ? 'This recording is correct' : 'This recording is wrong', mine ? 'green' : 'red'),
];

/** 證據不足也是正確結果時，在答案中說明。只有驗收結果確認過的才顯示。 */
export const correctRefusal = (checks) => ({ id, status }) => status === 'insufficient' && checks?.[id]?.this_run
  && h('p', { class: 'correct-refusal' }, chip('Correct result', 'green'), ' The acceptance check expects this: the files do not contain the answer.');

/** Ask 頁面的問題清單。選擇後出現在輸入框，按 Ask 從頭重播。 */
export function questionList(demo) {
  const { bundle, data } = demo;
  if (data.questions.length < 2 && !bundle.checks) return null;
  return h('fieldset', { class: 'questions' }, h('legend', { class: 'sec' }, data.questions.length > 1 ? 'Choose a recorded question' : 'Recorded question'),
    data.questions.map((run) => {
      const check = bundle.checks?.[run.id];
      return h('label', { class: 'card question-option' },
        h('input', { type: 'radio', name: 'question', value: run.id, checked: demo.question === run && true, onchange: () => demo.choose(run) }),
        h('span', { class: 'row-main' }, h('b', {}, run.question),
          h('span', { class: 'facts' }, h('span', {}, `Recorded ${when(run.started_at)}`), h('span', {}, span(bundle.runs.find((r) => r.run === run))),
            run.status === 'insufficient' && h('span', {}, 'The files do not contain the answer'), check && checked(check))));
    }));
}

/** 取代平台的輸入框：問題只能從清單選擇，所以是唯讀。正在看某個問答時不顯示，避免和那個問答混淆。 */
export function createComposer(demo) {
  const input = h('textarea', { id: 'question', rows: 1, readonly: true, 'aria-label': 'Question', 'aria-describedby': 'question-hint' });
  const submit = button('Ask', null, { type: 'submit', class: 'btn primary' });
  const form = h('form', { class: 'composer', onsubmit: (event) => { event.preventDefault(); demo.ask(demo.question); } },
    h('div', { class: 'composer-row' }, input, submit),
    h('p', { class: 'muted', id: 'question-hint' }, 'Ask plays the recorded run from the start. This demo cannot answer new questions.'));
  const paint = () => {
    input.value = demo.question.question;
    form.hidden = demo.viewing !== null;
  };
  demo.watch(paint);
  paint();
  return { node: form, focus: () => submit.focus({ preventScroll: true }) };
}

/** 上傳與問答是分開錄製的，所以分別說明時間。 */
function recordedOn({ jobs, uploads, runs }) {
  const range = (times) => {
    const [first, last] = [times.toSorted()[0], times.toSorted().at(-1)].map(when);
    return first === last ? `on ${first}` : `between ${first} and ${last}`;
  };
  const uploaded = range(uploads.map((u) => jobs.find((j) => j.job.id === u.job).job.created_at));
  return `These parts were recorded separately: the upload ${uploaded}, and the ${runs.length === 1 ? 'question' : 'questions'} ${range(runs.map(({ run }) => run.started_at))}.`;
}

/** 驗收結果怎麼判定。專案審查的題目和評分模型的題目分開說明。 */
function checkedHow({ checks }) {
  const all = Object.values(checks ?? {});
  if (!all.length) return null;
  const reviewed = all.filter((check) => check.reviewed);
  const scored = all.length - reviewed.length;
  const once = reviewed.every(({ total }) => total === 1) ? ', run once each' : '';
  return ['An acceptance check compares a recorded answer with a reference answer.',
    reviewed.length > 0 && `For ${count(reviewed.length, 'question')}${once}, the answers were compared during the project review, not scored by a model.`,
    scored > 0 && `For ${reviewed.length ? 'the other ' : ''}${count(scored, 'question')}, the evaluation model listed in Methods scored the answers.`].filter(Boolean).join(' ');
}

const one = (items) => [...new Set(items)].join(', ');

/** 回答問題的 agent 與模型，都由紀錄取得。 */
function answeredBy({ runs }) {
  const called = (group, purpose) => one(group.flatMap(({ events }) => events.filter((e) => e.type === 'model.called' && e.payload.purpose === purpose).map((e) => e.payload.model)));
  const agents = [...new Set(runs.map(({ run }) => run.agent))];
  const outside = agents.some((agent) => agent !== 'builtin');
  const found = called(runs, 'search');
  return [
    ...agents.map((agent) => {
      const group = runs.filter(({ run }) => run.agent === agent);
      const answered = agents.length > 1 ?count(group.length, 'question') : group.length > 1 ? `all ${count(group.length, 'question')}` : 'the question';
      if (agent !== 'builtin') return `${lookup(AGENTS, agent).label} answered ${answered} over MCP, with the same five tools. Its model is not recorded.`;
      const model = called(group, 'agent');
      return `The built-in agent answered ${answered}.${model && ` Its model is ${model}.`} It calls the five tools directly.`;
    }),
    !outside && 'Codex and Claude Code can connect to the platform over MCP and use the same five tools. They were not used for these recordings.',
    found && `Searches by meaning used the embedding model ${found}.`,
  ];
}

/** 頁面最下方：使用的 agent 與資料、紀錄的來源、授權與限制。 */
export function about({ bundle, story, meta }) {
  const files = bundle.sources.filter((s) => s.preview).length;
  const list = (items) => h('ul', { class: 'plain-list' }, items.map((item) => h('li', {}, item)));
  return h('section', { class: 'about', 'aria-labelledby': 'about-title' }, h('h2', { class: 'sec gap', id: 'about-title' }, 'About this demo'),
    h('div', { class: 'card' },
      h('h3', { class: 'sub' }, 'Agent, database and files'),
      list([
        ...answeredBy(bundle),
        'The platform kept the evidence units, the keyword index, the vectors and the links in one SQLite database. This page holds a copy of the records it shows, not the database.',
        `The library has ${count(bundle.sources.length, 'file')}${story.library ? ` ${story.library}` : ''}.`,
      ].filter(Boolean)),
      h('h3', { class: 'sub' }, 'What is recorded'),
      list([
        `The library import, the upload of ${count(bundle.uploads.length, 'file')} and ${count(bundle.runs.length, 'question')} are recordings of real runs. Times, model calls, tokens, steps, answers and citations are unchanged.`,
        recordedOn(bundle),
        bundle.older && `${count(bundle.older.runs.length, 'question')} ${bundle.older.runs.length === 1 ? 'was' : 'were'} asked before ${count(bundle.older.sources.length, 'file')} ${bundle.older.sources.length === 1 ? 'was' : 'were'} imported again. Opened from ${bundle.older.runs.length === 1 ? 'that question' : 'those questions'}, ${bundle.older.sources.length === 1 ? 'the file shows' : 'these files show'} the evidence of that time, marked “${EARLIER}”.`,
        bundle.links.length > 0 && `The ${count(bundle.links.length, 'link')} between files ${bundle.links.length === 1 ? 'was' : 'were'} made after the imports, by fixed rules and without a model. The upload replay does not show this step. A link can point to a coincidence, and a connection can be missing.`,
        'History opens each question with its finished answer. Replay plays it from the start, at the recorded speed unless you choose to speed it up or shorten waits. Every time on screen is the recorded time.',
        'A replay pauses when you leave its page, and keeps its place until you come back.',
        `Steps show what the tools did and returned. ${meta.thinking ? 'The model’s own notes are included and are not checked against the evidence.' : 'The model’s own notes are not included.'}`,
        checkedHow(bundle),
        'This file makes no network requests. It cannot import files or answer new questions.',
        files > 0 && `${count(files, 'file')} are shown as reduced previews, marked “Preview only in this demo”. All text and evidence units are complete.`,
        `Built ${when(meta.built_at)}.`,
      ].filter(Boolean)),
      story.credits && [h('h3', { class: 'sub' }, 'Sources and licenses'), list(story.credits)],
      story.limits && [h('h3', { class: 'sub' }, 'Limits'), list(story.limits)],
      h('p', { class: 'muted' }, `${story.label}.`)));
}
