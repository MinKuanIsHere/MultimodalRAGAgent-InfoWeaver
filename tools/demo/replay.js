// 依紀錄的時間重播。畫面上的時間一律是紀錄當時的時間；播放速度只決定多快走完。
import { h, icon, replace } from '../../infoweaver/web/js/dom.js';
import { duration } from '../../infoweaver/web/js/format.js';
import { button } from '../../infoweaver/web/js/ui.js';

const LONGEST_WAIT = 1600; // 縮短等待時，每一段最多播放多久

/**
 * items：[{ ts, run }]，ts 是紀錄的毫秒，依時間排列。floor 是縮短等待時每一段至少播放多久，步驟才不會一閃而過。
 * settings：{ speed, shorten }，是這個重播自己的設定。
 */
export function createReplay(items, { settings, floor = 0, onEnd } = {}) {
  const watchers = new Set();
  let next = 0; // 下一個要執行的項目
  let passed = 0; // 目前這一段已經播放的比例
  let since = null; // 這一段從什麼時候繼續播放；null 是暫停
  let timer = null;

  const gap = () => (next > 0 && next < items.length ? items[next].ts - items[next - 1].ts : 0);
  const length = () => (settings.shorten ? Math.min(LONGEST_WAIT, Math.max(floor, gap())) : gap()) / settings.speed;
  const share = () => {
    if (since === null) return passed;
    const whole = length();
    return whole > 0 ? Math.min(1, passed + (performance.now() - since) / whole) : 1;
  };
  const changed = () => { for (const watcher of [...watchers]) watcher(); };
  const ended = () => next >= items.length;

  function hold() {
    passed = share();
    since = null;
    clearTimeout(timer);
  }
  function step() {
    // 更新畫面需要時間，所以下一段從原定的時間開始計算，延遲不會累積。
    const due = since + length() * (1 - passed);
    // 同一個時間的項目一起執行。
    do {
      const item = items[next];
      next += 1;
      passed = 0;
      item.run();
    } while (!ended() && length() === 0);
    if (ended()) end();
    else if (since !== null) wait(due); // 執行項目時可能已經暫停
  }
  function wait(from = performance.now()) {
    since = from;
    timer = setTimeout(step, Math.max(0, from + length() * (1 - passed) - performance.now()));
  }
  function end() {
    since = null;
    clearTimeout(timer);
    changed();
    onEnd?.();
  }

  return {
    get playing() { return since !== null; },
    get ended() { return ended(); },
    /** 紀錄中的現在。 */
    now: () => (items[Math.max(0, next - 1)]?.ts ?? 0) + gap() * share(),
    from: items[0]?.ts ?? 0,
    to: items.at(-1)?.ts ?? 0,
    play() {
      if (since !== null || ended()) return;
      wait();
      changed();
    },
    pause() { hold(); changed(); },
    /** 改變速度時，維持目前的位置。 */
    set(values) {
      const playing = since !== null;
      hold();
      Object.assign(settings, values);
      if (playing) wait();
      changed();
    },
    /** 立即執行剩下的項目。 */
    finish() {
      if (ended()) return;
      hold();
      while (!ended()) { next += 1; items[next - 1].run(); }
      passed = 0;
      end();
    },
    /** 不再播放，也不執行剩下的項目。 */
    stop() { hold(); watchers.clear(); },
    watch(watcher) { watchers.add(watcher); return () => watchers.delete(watcher); },
  };
}

const ACTIONS = { idle: ['play', 'Replay'], playing: ['pause', 'Pause'], paused: ['play', 'Resume'], ended: ['play', 'Replay'] };

/**
 * 一個重播的控制：播放、暫停、跳到完成、速度、縮短等待，以及紀錄的時間。
 * session 由 replay-data.js 提供；onStart() 從頭開始。canSkip：還沒開始時也能直接跳到完成。
 */
export function replayControls(session, { label, onStart, canSkip = false }) {
  const act = { idle: onStart, ended: onStart, playing: session.pause, paused: session.resume };
  const toggle = button('', () => { act[session.state](); paint(); }, { class: 'btn play' });
  const skip = button([icon('next'), h('span', {}, 'Skip to end')], () => {
    if (session.state === 'idle') onStart({ play: false });
    session.finish();
    paint();
    toggle.focus(); // 這個按鈕在結束後停用
  }, { class: 'btn skip', 'aria-label': 'Skip to end' });
  const speeds = h('select', { 'aria-label': 'Replay speed', onchange: () => { session.set({ speed: Number(speeds.value) }); paint(); } },
    [1, 2, 4].map((n) => h('option', { value: n }, `${n}×`)));
  const shorten = h('input', { type: 'checkbox', onchange: () => { session.set({ shorten: shorten.checked }); paint(); } });
  const clock = h('span', { class: 'counter recorded' });
  const pace = h('span', { class: 'pace', role: 'status' });
  const node = h('div', { class: 'replay-bar', role: 'group', 'aria-label': label }, toggle, skip, speeds,
    h('label', { class: 'check' }, shorten, 'Shorten waits'), clock, pace);

  let shown = null;
  function paint() {
    const { state, settings, passed, total } = session;
    if (shown !== state) {
      shown = state;
      const [iconName, text] = ACTIONS[state];
      replace(toggle, icon(iconName), text);
    }
    skip.disabled = state === 'ended' || state === 'idle' && !canSkip;
    speeds.value = settings.speed;
    shorten.checked = settings.shorten;
    clock.textContent = `Recorded time ${state === 'idle' ? '' : `${duration(passed)} of `}${duration(total)}`;
    const faster = settings.speed > 1 || settings.shorten;
    const text = { idle: '', playing: faster ? 'Faster than recorded' : 'Recorded speed', paused: 'Paused', ended: 'Finished' }[state];
    if (pace.textContent !== text) pace.textContent = text;
    node.classList.toggle('fast', state === 'playing' && faster);
  }
  paint();
  return { node, paint };
}
