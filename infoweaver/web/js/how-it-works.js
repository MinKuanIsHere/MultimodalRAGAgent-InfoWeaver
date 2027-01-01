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
const small = (text) => text && h('span', { class: 'muted' }, text);
const nameTag = (name, iconName) => h('span', { class: 'how-name' }, icon(iconName, false), h('b', {}, name));
const box = ({ name, icon: iconName, tool, model, uses, detail }) => h('div', { class: 'how-box' },
  nameTag(name, iconName ?? TOOL_ICONS[tool].icon), modelTag(model), small(uses?.join(', ')), small(detail));
/** note 只在直向排列時顯示，說明箭頭兩端的關係。 */
const arrow = (name, className = '', note = '') => h('div', { class: `how-arrow ${className}` }, icon(name), note && h('span', {}, note));
const head = ({ title, note }) => h('header', {}, h('b', {}, title), h('span', { class: 'muted' }, note));

/** 一個 agent 的方塊，裡面是可以選擇的 agent；每個問題只使用其中一個。 */
const agentBox = ({ name, icon: iconName, pick, options }) => h('div', { class: 'how-box how-agent' }, nameTag(name, iconName), small(pick),
  options.map(({ names, access, model, note }, i) => [i > 0 && h('span', { class: 'how-or' }, 'or'), h('div', { class: 'how-option' },
    h('b', {}, names.map((each) => each.replaceAll(' ', '\u00a0')).join(' / ')), small(access), modelTag(model), small(note))]));
const storeBox = ({ name, engine, holds, beside }) => h('div', { class: 'how-store' }, icon('database', false),
  h('p', {}, h('b', {}, name), h('span', { class: 'how-engine' }, engine)), h('ul', {}, holds.map((item) => h('li', {}, item))), h('p', { class: 'muted' }, beside));

const diagram = () => h('div', { class: 'how', 'aria-hidden': 'true' },
  h('div', { class: 'how-lane how-offline' }, head(offline),
    h('div', { class: 'how-row' }, offline.steps.map((boxes, i) => [i > 0 && arrow('arrow'), h('div', { class: 'how-stack' }, boxes.map(box))]))),
  arrow('arrow', 'to-store', 'Offline fills it'),
  storeBox(store),
  arrow('both', 'from-store', 'The five tools use it'),
  h('div', { class: 'how-lane how-online' }, head(online),
    h('div', { class: 'how-row' },
      h('div', { class: 'how-stack' }, box({ name: online.question, icon: 'ask' })), arrow('arrow'),
      h('div', { class: 'how-stack' }, agentBox(online.agent)), arrow('both'),
      h('div', { class: 'how-tools' },
        h('p', {}, h('b', {}, 'Five tools'), h('code', {}, TOOLS.map(([name]) => name).join(' · '))),
        h('div', { class: 'how-loop' }, online.steps.map(box), h('div', { class: 'how-again' }, h('span', {}, online.again)))))));

const modelText = (setting) => {
  const model = setting && modelOf(setting);
  return model ? ` (${shortRole(model)}: ${model.name}, set with ${variable(model)})` : '';
};
const stepText = ({ name, model, uses, detail }) => `${name}${modelText(model)}${uses ? ` (with ${uses.join(', ')})` : ''}${detail ? ` (${detail.toLowerCase()})` : ''}`;
const storeName = store.name.toLowerCase();

const textVersion = () => h('div', { class: 'sr-only how-text' },
  h('h3', {}, `${offline.title}, ${offline.note}`),
  h('ol', {}, offline.steps.map((boxes) => h('li', {}, boxes.map(stepText).join(' and '))), h('li', {}, `The result is stored in the ${storeName} (${store.engine}): ${store.holds.join(', ')}. ${store.beside}.`)),
  h('h3', {}, `${online.title}, ${online.note}`),
  h('ol', {}, h('li', {}, online.question),
    h('li', {}, `One agent works on it with five tools: ${TOOLS.map(([name]) => name).join(', ')}. The tools use the same ${storeName}. ${online.agent.pick}:`,
      h('ul', {}, online.agent.options.map(({ names, access, model, note }) => h('li', {}, `${names.join(', ')}: ${access}${modelText(model)}. ${note ? `${note}.` : ''}`)))),
    online.steps.slice(0, -1).map((step) => h('li', {}, stepText(step))),
    h('li', {}, `${online.again}.`),
    h('li', {}, stepText(online.steps.at(-1)))));

export const howItWorks = () => h('section', { class: 'how-section', 'aria-labelledby': 'how-title' },
  h('h2', { class: 'sec gap', id: 'how-title' }, 'How it works'),
  h('div', { class: 'card how-card' }, diagram(), textVersion()),
  h('p', { class: 'muted how-note' }, OVERVIEW.links),
  h('p', { class: 'muted how-note' }, OVERVIEW.models, ' ', h('a', { href: '#/methods' }, 'Methods'), ' has the tools for each file format and all details.'));
