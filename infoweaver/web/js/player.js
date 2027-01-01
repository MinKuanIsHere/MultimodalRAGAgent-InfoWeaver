// 重播控制：播放、暫停、上一步、下一步、拖曳與速度。
import { h, icon, replace } from './dom.js';
import { duration, millis } from './format.js';
import { replayDelay, replayStops } from './timeline.js';
import { button } from './ui.js';

/**
 * onFrame(events) 會收到目前位置以前的所有事件。start 是開始時顯示幾個事件，預設顯示全部。
 * onPlay 在使用者播放或換步驟時呼叫；onClose 有設定時顯示關閉按鈕。
 */
export function createPlayer(events, onFrame, { start = events.length, label = 'Replay', onPlay, onClose } = {}) {
  const stops = replayStops(events);
  const time = (total) => (millis(events[total - 1]?.ts) ?? 0) - (millis(events[0]?.ts) ?? 0);
  let position = start;
  let timer = null;
  let speed = 1;

  const toggle = button('', () => (timer ? pause() : play()), { class: 'btn play' });
  const jump = (target) => { pause(); onPlay?.(); seek(target); };
  const previous = button('', () => jump(stops.findLast((stop) => stop < position) ?? 1), { iconName: 'previous', 'aria-label': 'Previous step', title: 'Previous step' });
  const next = button('', () => jump(stops.find((stop) => stop > position) ?? events.length), { iconName: 'next', 'aria-label': 'Next step', title: 'Next step' });
  const counter = h('span', { class: 'counter' });
  const clock = h('span', { class: 'counter', title: 'Playback shortens long waits. This is the time that really passed.' });
  const range = h('input', {
    type: 'range', min: 1, max: Math.max(1, events.length), value: position, 'aria-label': `${label} position`,
    oninput: () => jump(Number(range.value)),
  });
  const speeds = h('select', { 'aria-label': `${label} speed`, onchange: () => { speed = Number(speeds.value); } },
    [1, 2, 4].map((n) => h('option', { value: n }, `${n}×`)));

  function paint() {
    replace(toggle, icon(timer ? 'pause' : 'play'), timer ? 'Pause' : label);
    range.value = position;
    range.setAttribute('aria-valuetext', `Event ${position} of ${events.length}`);
    counter.textContent = `Step ${stops.filter((stop) => stop <= position).length} / ${stops.length}`;
    clock.textContent = `Real time ${duration(time(position))} / ${duration(time(events.length))}`;
  }
  function seek(target) {
    position = Math.min(events.length, Math.max(1, target));
    onFrame(events.slice(0, position));
    paint();
  }
  function schedule() {
    if (position >= events.length) return pause();
    timer = setTimeout(() => { seek(position + 1); schedule(); }, replayDelay(events[position - 1], events[position], speed));
    return paint();
  }
  function pause() {
    clearTimeout(timer);
    timer = null;
    paint();
  }
  function play() {
    if (position >= events.length) seek(1);
    onPlay?.();
    schedule();
  }

  seek(position);
  return {
    node: h('div', { class: 'player', role: 'group', 'aria-label': `${label} controls` }, toggle, previous, next, range, counter, clock, speeds,
      onClose && button('', () => { jump(events.length); onClose(); }, { iconName: 'close', class: 'btn quiet', 'aria-label': 'Close replay', title: 'Close replay' })),
    play,
    stop: () => clearTimeout(timer),
  };
}
