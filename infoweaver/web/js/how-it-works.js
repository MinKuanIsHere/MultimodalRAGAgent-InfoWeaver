// Overview 的流程圖：offline 與 online 共用同一個證據資料庫。內容在 methods-data.js 的 OVERVIEW。
// 圖本身對螢幕閱讀器隱藏，改由 textVersion 依順序說明。
import { h, icon } from './dom.js';
import { TOOLS as TOOL_ICONS } from './format.js';
import { MODELS, OVERVIEW, TOOLS } from './methods-data.js';

const { offline, online, store } = OVERVIEW;
const modelOf = (setting) => MODELS.find((m) => m.setting === setting);
/** 用途的簡稱：「Vision (VLM)」是 VLM，沒有簡稱時是原本的名稱。 */
const shortRole = ({ role }) => /\((.+)\)/.exec(role)?.[1] ?? role;
const variable = ({ setting }) => setting.toUpperCase();

const modelTag = (setting) => {
  const model = setting && modelOf(setting);
  return model && h('span', { class: 'how-model' }, h('span', {}, shortRole(model)), h('b', {}, model.name), h('code', {}, variable(model)));
};
const box = ({ name, icon: iconName, tool, model }) => h('div', { class: 'how-box' },
  h('span', { class: 'how-name' }, icon(iconName ?? TOOL_ICONS[tool].icon, false), h('b', {}, name)), modelTag(model));
/** note 只在直向排列時顯示，說明箭頭兩端的關係。 */
const arrow = (name, className = '', note = '') => h('div', { class: `how-arrow ${className}` }, icon(name), note && h('span', {}, note));
const head = ({ title, note }) => h('header', {}, h('b', {}, title), h('span', { class: 'muted' }, note));

const agent = ({ names, access, model, note }) => h('div', { class: 'how-box how-agent' },
  h('b', {}, names.map((name) => name.replaceAll(' ', '\u00a0')).join(' / ')), h('span', { class: 'muted' }, access), modelTag(model), note && h('span', { class: 'muted' }, note));

const diagram = () => h('div', { class: 'how', 'aria-hidden': 'true' },
  h('div', { class: 'how-lane how-offline' }, head(offline),
    h('div', { class: 'how-row' }, offline.steps.map((boxes, i) => [i > 0 && arrow('arrow'), h('div', { class: 'how-stack' }, boxes.map(box))]))),
  arrow('arrow', 'to-store', 'Offline fills it'),
  h('div', { class: 'how-store' }, icon('database', false), h('b', {}, store)),
  arrow('both', 'from-store', 'The five tools use it'),
  h('div', { class: 'how-lane how-online' }, head(online),
    h('div', { class: 'how-row' },
      h('div', { class: 'how-stack' }, box({ name: online.question, icon: 'ask' })), arrow('arrow'),
      h('div', { class: 'how-stack' }, online.agents.map(agent)), arrow('both'),
      h('div', { class: 'how-tools' },
        h('p', {}, h('b', {}, 'Five tools'), h('code', {}, TOOLS.map(([name]) => name).join(' · '))),
        h('div', { class: 'how-loop' }, online.steps.map(box), h('div', { class: 'how-again' }, h('span', {}, online.again)))))));

const modelText = (setting) => {
  const model = setting && modelOf(setting);
  return model ? ` (${shortRole(model)}: ${model.name}, set with ${variable(model)})` : '';
};
const stepText = ({ name, model }) => `${name}${modelText(model)}`;

const textVersion = () => h('div', { class: 'sr-only how-text' },
  h('h3', {}, `${offline.title}, ${offline.note}`),
  h('ol', {}, offline.steps.map((boxes) => h('li', {}, boxes.map(stepText).join(' and '))), h('li', {}, `The result is stored in the ${store.toLowerCase()}.`)),
  h('h3', {}, `${online.title}, ${online.note}`),
  h('ol', {}, h('li', {}, online.question),
    h('li', {}, `An agent works on it with five tools: ${TOOLS.map(([name]) => name).join(', ')}. The tools use the same ${store.toLowerCase()}.`,
      h('ul', {}, online.agents.map(({ names, access, model, note }) => h('li', {}, `${names.join(', ')}: ${access}${modelText(model)}. ${note ? `${note}.` : ''}`)))),
    online.steps.slice(0, -1).map((step) => h('li', {}, stepText(step))),
    h('li', {}, `${online.again}.`),
    h('li', {}, stepText(online.steps.at(-1)))));

export const howItWorks = () => h('section', { class: 'how-section', 'aria-labelledby': 'how-title' },
  h('h2', { class: 'sec gap', id: 'how-title' }, 'How it works'),
  h('div', { class: 'card how-card' }, diagram(), textVersion()),
  h('p', { class: 'muted how-note' }, OVERVIEW.models, ' ', h('a', { href: '#/methods' }, 'Methods'), ' has the parsing tools and all details.'));
