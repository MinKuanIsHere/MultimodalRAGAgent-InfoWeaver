// 方法：架構圖、每一步的輸入與輸出，以及使用的工具與模型。內容都在 methods-data.js。
import { h, icon, replace } from '../dom.js';
import { TOOLS as TOOL_ICONS } from '../format.js';
import {
  ACCESS, CONNECTIONS, DATABASE, FLOWS, FORMATS, JUDGE, LIMITS, LINKING, MODELS, MODEL_NOTES, PACKAGES, PACKAGE_NOTE, SEARCH, SHARED, STORE, TOOLS, TOOL_LIMITS, useName,
} from '../methods-data.js';
import { LINK_TYPES } from '../links.js';
import { button, chip, pageHead } from '../ui.js';

const list = (items) => h('ul', { class: 'bullets' }, items.map((item) => h('li', {}, item)));

/** 寬度不足時，每一列是一張卡片，欄位名稱寫在內容前面。 */
const table = (label, columns, rows) => h('div', { class: 'card table-card' }, h('table', { class: 'table methods-table', 'aria-label': label },
  h('thead', {}, h('tr', {}, columns.map((name) => h('th', { scope: 'col' }, name)))),
  h('tbody', {}, rows.map(([first, ...rest]) => h('tr', {}, h('th', { scope: 'row' }, first),
    rest.map((cell, i) => h('td', { dataset: { label: columns[i + 1] } }, h('div', {}, cell))))))));

const lane = ({ id, title, note, steps }) => h('section', { class: `pipe pipe-${id}`, 'aria-label': `${title} steps` },
  h('header', {}, h('h3', {}, title), h('span', { class: 'muted' }, note)),
  h('ol', {}, steps.map(({ name, icon: iconName, uses }) => h('li', {}, h('div', { class: 'pipe-step' }, icon(iconName, false), h('b', {}, name), h('span', { class: 'fact' }, uses))))));

const diagram = () => {
  const [offline, online] = FLOWS;
  return h('div', { class: 'card pipes diagram' }, lane(offline),
    h('section', { class: 'store', 'aria-label': 'Shared storage' },
      h('p', { class: 'flow-note' }, icon('down'), 'Offline writes'),
      h('ul', {}, STORE.map(([name, text]) => h('li', {}, h('b', {}, name), h('span', { class: 'muted' }, text)))),
      h('p', { class: 'flow-note' }, icon('down'), 'Search, read and view use it')),
    lane(online));
};

const stepTable = ({ title, steps }) => [h('h3', { class: 'sub' }, title),
  table(`${title} steps`, ['Step', 'What it does', 'Input', 'Output', 'Uses'], steps.map(({ name, text, input, output, uses }) => [name, text, input, output, uses]))];

const pairs = (items) => h('dl', { class: 'card pairs' }, items.map(([name, text]) => h('div', {}, h('dt', {}, name), h('dd', {}, text))));

const SECTIONS = [
  ['Architecture', () => diagram()],
  ['Step by step', () => FLOWS.map(stepTable)],
  ['File formats', () => [table('File formats', ['Format', 'Files', 'Tools and models, and what each does', 'Evidence', 'Place'],
    FORMATS.map(({ name, suffixes, uses, evidence, place }) => [name, suffixes.join(' '),
      h('ul', { class: 'format-uses' }, uses.map(([use, purpose]) => h('li', {}, h('b', {}, useName(use)), h('span', {}, purpose)))), evidence, place])),
  h('h3', { class: 'sub' }, 'The same for every format'), pairs(SHARED)]],
  ['Models', () => [h('div', { class: 'card intro' }, list(MODEL_NOTES)),
    table('Models', ['Role', 'Default model', 'Used for', 'API it needs', 'License', 'Variable'],
      MODELS.map(({ role, name, text, api, license, setting }) => [role, h('b', {}, name), text, api, license, h('code', {}, setting.toUpperCase())])),
    h('div', { class: 'card judge' }, h('p', {}, chip('Evaluation only', 'orange'), ' ', h('b', {}, JUDGE.name), h('span', { class: 'muted' }, ` ${JUDGE.license}`)), h('p', {}, JUDGE.text))]],
  ['Database', () => pairs(DATABASE)],
  ['Links between files', () => [h('div', { class: 'card intro' }, list(LINKING)),
    table('Link types', ['Type', 'When two files are linked'], Object.values(LINK_TYPES).map(({ label, text }) => [label, text]))]],
  ['Search', () => pairs(SEARCH)],
  ['Five tools', () => [h('ol', { class: 'card method-tools' }, TOOLS.map(([name, text]) => h('li', {}, h('span', { class: `step-ic tool-${name}` }, icon(TOOL_ICONS[name].icon)),
    h('div', {}, h('code', {}, name), h('p', {}, text))))), h('p', { class: 'muted outro' }, TOOL_LIMITS)]],
  ['Agents and citations', () => pairs(ACCESS)],
  ['Software', () => [table('Software', ['Package', 'Version', 'Used for', 'License'],
    PACKAGES.map(({ name, version, text, license, via }) => [name, [version, via && h('span', { class: 'cell-note' }, `from ${via}`)], text, license])),
  h('p', { class: 'muted outro' }, PACKAGE_NOTE)]],
  ['Limits', () => [h('div', { class: 'card' }, list(LIMITS)), h('h3', { class: 'sub' }, 'How files are connected'), pairs(CONNECTIONS)]],
];

export function methodsPage({ main }) {
  const sections = SECTIONS.map(([title, render]) => {
    const heading = h('h2', { class: 'sec gap', tabindex: -1 }, title);
    return { title, heading, node: h('section', {}, heading, render()) };
  });
  replace(main, h('div', { class: 'page methods' },
    pageHead('Methods', 'How files become evidence, how questions are answered, and everything that is used on the way.'),
    h('nav', { class: 'on-page', 'aria-label': 'On this page' }, sections.map(({ title, heading }) => button(title, () => {
      heading.scrollIntoView({ block: 'start' });
      heading.focus({ preventScroll: true });
    }, { class: 'link' }))),
    sections.map(({ node }) => node)));
}
