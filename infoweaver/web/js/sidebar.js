// 唯一的側欄：主要頁面與問答歷史。收折後只剩圖示，指到或以鍵盤選取時顯示名稱。
import { NAME } from './config.js';
import { h, icon, patch, replace } from './dom.js';
import { AGENTS, lookup, number } from './format.js';
import { button, remembered } from './ui.js';
import { isActive, isOverdue } from './updates.js';

const NARROW = '(max-width: 760px)';
const saved = remembered('infoweaver-sidebar');

const runTag = (run) => {
  if (isActive(run)) return h('span', { class: 'tag running' }, 'Running');
  return isOverdue(run) && h('span', { class: 'tag stalled' }, 'Stalled');
};

const askLink = ({ interactive }) => (interactive ? { label: 'New question', iconName: 'plus' } : { label: 'Recorded questions', iconName: 'play' });

/** ask 可以換掉提問連結的名稱與圖示；links 是其他頁面：[{ name, label, iconName, href }]；tag(run) 是問答旁的標示。 */
export function createSidebar(data, { ask = askLink(data), links = [], tag = runTag } = {}) {
  const narrow = matchMedia(NARROW);
  const count = h('span', { class: 'count' });
  const link = (name, label, iconName, href, extra) => h('a', { class: `item ${extra ?? ''}`, href, dataset: { page: name, tip: label } },
    icon(iconName, false), h('span', { class: 'label' }, label), name === 'sources' && count);
  const history = h('div', { class: 'history', role: 'group', 'aria-label': 'History' });
  const none = h('p', { class: 'hist-none label' }, 'No questions yet');
  const tip = h('div', { class: 'tip', 'aria-hidden': 'true', hidden: true });
  const toggle = button('', () => set(!closed), { class: 'icon-btn', iconName: 'sidebar' });
  const node = h('nav', { class: 'side', 'aria-label': 'Main' },
    h('div', { class: 'side-top' }, toggle, h('b', { class: 'label brand' }, `${NAME[0]} `, h('span', {}, NAME[1]))),
    link('ask', ask.label, ask.iconName, '#/ask', 'new'),
    link('overview', 'Overview', 'home', '#/overview'), link('methods', 'Methods', 'methods', '#/methods'), link('sources', 'Sources', 'files', '#/sources'),
    links.map(({ name, label, iconName, href }) => link(name, label, iconName, href)),
    h('h2', { class: 'hist-title label' }, 'History'), none, history);

  let closed = narrow.matches || saved.read() === 'closed';
  function paint() {
    node.classList.toggle('closed', closed);
    const label = closed ? 'Expand sidebar' : 'Collapse sidebar';
    toggle.setAttribute('aria-expanded', String(!closed));
    toggle.setAttribute('aria-label', label);
    toggle.dataset.tip = label;
    tip.hidden = true;
  }
  function set(value) {
    closed = value;
    if (!narrow.matches) saved.write(closed ? 'closed' : 'open'); // 手機每次都從收折開始
    paint();
  }
  paint();
  narrow.addEventListener('change', () => { closed = narrow.matches || saved.read() === 'closed'; paint(); });
  /** 手機的側欄會蓋住內容，所以選擇後、點其他地方或按 Esc 就收起來。 */
  const dismiss = () => { if (narrow.matches && !closed) set(true); };
  document.addEventListener('pointerdown', (event) => { if (!node.contains(event.target)) dismiss(); });
  node.addEventListener('keydown', (event) => { if (event.key === 'Escape') dismiss(); });

  const showTip = (event) => {
    const item = closed && event.target.closest?.('[data-tip]');
    tip.hidden = !item;
    if (!item) return;
    const box = item.getBoundingClientRect();
    tip.textContent = item.dataset.tip;
    Object.assign(tip.style, { left: `${box.right + 10}px`, top: `${box.top + box.height / 2}px` });
  };
  node.addEventListener('pointerover', showTip);
  node.addEventListener('focusin', (event) => { if (event.target.matches(':focus-visible')) showTip(event); });
  for (const type of ['pointerleave', 'focusout']) node.addEventListener(type, () => { tip.hidden = true; });
  history.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });

  let current = {};
  function mark() {
    for (const item of node.querySelectorAll('.item')) {
      const on = current.id ? item.dataset.run === current.id : item.dataset.page === current.page;
      if (on) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
  }

  return {
    node,
    tip,
    update({ sources, runs }) {
      replace(count, number(sources.length));
      none.hidden = runs.length > 0;
      patch(history, runs.map((run) => h('a', {
        class: `item${isActive(run) ? ' active' : ''}`, href: `#/runs/${encodeURIComponent(run.id)}`,
        dataset: { key: run.id, run: run.id, tip: run.question }, 'aria-current': current.id === run.id && 'page',
      }, h('i', { class: `mark-dot bg-${lookup(AGENTS, run.agent).tone}`, 'aria-hidden': 'true' }),
      h('span', { class: 'label' }, run.question), tag(run))));
    },
    /** page：頁面名稱；id：正在看的問答。 */
    select(page, id) {
      current = { page, id };
      mark();
      dismiss();
    },
  };
}
