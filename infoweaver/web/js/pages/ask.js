// 提問與問答過程。沒有 id 時是新的問題；有 id 時顯示那次問答，執行中就即時更新。
import { h, icon, replace } from '../dom.js';
import { TOOLS } from '../format.js';
import { createFollower } from '../follow.js';
import { createPlayer } from '../player.js';
import { createRunView, followRun } from '../run-view.js';
import { button, empty, notice, pageHead, section } from '../ui.js';

const GUIDE = [
  ['search', 'Finds evidence that may be related, as short excerpts.'],
  ['read', 'Reads the full text around it.'],
  ['view', 'Looks at the page, picture or video frame itself.'],
  ['submit', 'Answers with citations. Citing something it has not seen is rejected.'],
];

const guide = () => h('section', { class: 'guide' }, h('h2', { class: 'sec' }, 'How the agent answers'),
  h('ol', {}, GUIDE.map(([tool, text]) => h('li', {}, h('span', { class: `step-ic tool-${tool}` }, icon(TOOLS[tool].icon)),
    h('div', {}, h('b', {}, TOOLS[tool].label), h('p', {}, text))))));

/** 固定在底部的輸入框。整個 app 共用一個，換頁時不會遺失還沒送出的文字。 */
export function createComposer(data, { navigate }) {
  const message = h('div', { role: 'status' });
  const input = h('textarea', {
    id: 'question', rows: 1, 'aria-label': 'Question', placeholder: 'Ask about your files', 'aria-describedby': 'question-hint',
    oninput: () => fit(),
    onkeydown: (event) => {
      // 選字時的 Enter 是確認文字，不是送出。
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (!submit.disabled) form.requestSubmit();
    },
  });
  const submit = button('Ask', null, { type: 'submit', class: 'btn primary' });
  const fit = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight + 2, 160)}px`;
  };
  const form = h('form', {
    class: 'composer',
    onsubmit: async (event) => {
      event.preventDefault();
      const question = input.value.trim();
      if (!question) {
        input.focus();
        return;
      }
      submit.disabled = true;
      replace(message);
      try {
        const run = await data.ask(question);
        input.value = '';
        fit();
        navigate(`#/runs/${encodeURIComponent(run.id)}`);
      } catch (error) {
        replace(message, notice('red', `The question could not be sent. ${error.message}`));
      } finally {
        submit.disabled = 'unavailable' in submit.dataset;
      }
    },
  }, message, h('div', { class: 'composer-row' }, input, submit),
  h('p', { class: 'muted', id: 'question-hint' }, 'Every question is a new run by the built-in agent. Enter to send, Shift + Enter for a new line.'));

  // 後端還沒有某項功能時，說明原因並停用按鈕。
  data.getFeatures?.().then((features) => {
    if (features.online === false) {
      submit.disabled = true;
      submit.dataset.unavailable = 'true';
      replace(message, notice('orange', 'This service cannot answer questions yet. Existing runs can still be viewed.'));
    } else if (features.models === false) {
      replace(message, notice('orange', 'No model service is set, so a new question will fail.'));
    }
  }).catch(() => {}); // 無法連線時，頁首會顯示
  return { node: form, focus: () => input.focus({ preventScroll: true }) };
}

function recordedQuestions(data) {
  const node = h('div', { class: 'card list-card' });
  section(node, () => data.listRuns(), (runs) => (runs.length
    ? h('ul', { class: 'rows' }, runs.map((run) => h('li', {}, h('a', { class: 'row', href: `#/runs/${encodeURIComponent(run.id)}?play=1` },
      icon('play'), h('span', { class: 'row-main' }, h('b', {}, run.question))))))
    : empty('No recorded questions')));
  return node;
}

/**
 * dock 是底部固定的區域；main 是捲動區。
 * parts.askIntro() 是問題清單，parts.runView 是 createRunView 的選項；parts.ownReplay 表示重播由頁面以外的控制負責。
 */
export function askPage({ main, scroller, dock, composer, data, panel, id, query, track, updates, parts }) {
  const player = h('div', { class: 'player-slot' });
  const jump = button('Jump to latest', () => follower.start(), { iconName: 'down', class: 'btn jump', hidden: true });
  const live = data.interactive;
  replace(dock, jump, player, live && composer.node);

  if (!id) {
    replace(main, h('div', { class: 'column' },
      pageHead(live ? 'Ask about your files' : 'Recorded questions', 'The agent answers only from evidence, and every step is shown.'),
      live ? [parts.askIntro?.(), guide()] : recordedQuestions(data)));
    if (live) composer.focus();
    return;
  }

  const body = h('div', { class: 'column' });
  replace(main, h('h1', { class: 'sr-only', tabindex: -1 }, 'Question and answer'), body);
  const follower = createFollower(scroller, body, ({ active, following }) => { jump.hidden = !active || following; });
  track(follower.stop);

  section(body, async () => {
    const run = await data.getRun(id);
    return { run, recording: run.status === 'running' ? null : await data.getRecording(id) };
  }, ({ run, recording }) => {
    const view = createRunView(data, { ...parts.runView, open: panel.openUnit, reading: follower.reading });
    // 只帶入問題與執行者；答案由事件提供，畫面才會跟著步驟出現。
    const base = { id: run.id, question: run.question, agent: run.agent, started_at: run.started_at };

    const offerReplay = (events) => {
      if (parts.ownReplay) return null;
      let current = null;
      const replay = button('Replay', () => start(), { class: 'link' });
      const start = () => {
        replay.hidden = true;
        let shown = 0;
        current = createPlayer(events, (visible) => {
          const { finished } = view.update(visible, base);
          if (finished && visible.length > shown) follower.end();
          shown = visible.length;
        }, {
          onPlay: () => follower.start('instant'),
          onClose: () => {
            follower.end();
            replace(player);
            replay.hidden = false;
            replay.focus();
          },
        });
        replace(player, current.node);
        current.play();
        current.node.querySelector('.play').focus({ preventScroll: true });
      };
      track(() => current?.stop());
      view.actions.append(replay);
      return start;
    };

    if (!recording) {
      track(followRun(data, view, base, {
        onFinish: (events) => {
          updates.poll();
          follower.end();
          offerReplay(events);
        },
      }));
      follower.start('instant');
      return view.node;
    }
    if (!recording.events.length) {
      view.update([], run);
      return [notice('gray', 'No steps were recorded for this run.'), view.node];
    }
    // 已完成的問答從問題開始顯示，不自動捲動。
    view.update(recording.events, base);
    const start = offerReplay(recording.events);
    if (start && query.get('play')) queueMicrotask(start);
    return view.node;
  });
}
