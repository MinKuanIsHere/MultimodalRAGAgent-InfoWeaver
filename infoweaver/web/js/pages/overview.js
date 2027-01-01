// 讓第一次看到的人了解 InfoWeaver：主要功能、offline 與 online 的流程，以及目前的檔案。
import { NAME, REPO } from '../config.js';
import { h, icon, replace } from '../dom.js';
import { SOURCE_STATUS, count, family, number, when } from '../format.js';
import { howItWorks } from '../how-it-works.js';
import { chip, empty, liveSection } from '../ui.js';

const FEATURES = [
  ['units', 'orange', 'Traceable evidence', 'Every piece of content remembers its page, time or region in the original file.'],
  ['view', 'blue', 'Looks at pictures', 'Pages, images and video frames can be opened and inspected, not only their text.'],
  ['submit', 'green', 'Checked citations', 'An answer can only cite evidence the agent has read or looked at.'],
  ['link', 'blue', 'Links between files', 'Shows which files share a name, a picture or a number, with the reason.'],
  ['model', 'purple', 'Works with your agent', 'Use the built-in agent, or connect Codex or Claude Code over MCP.'],
];

function typeBar(sources) {
  const groups = new Map();
  for (const source of sources) {
    const { label, color } = family(source.media_type);
    const group = groups.get(label) ?? { label, color, amount: 0 };
    group.amount += 1;
    groups.set(label, group);
  }
  const list = [...groups.values()].sort((a, b) => b.amount - a.amount);
  return [
    h('div', { class: 'segbar', 'aria-hidden': 'true' }, list.map((g) => h('i', { class: `bg-${g.color}`, style: { flexGrow: g.amount } }))),
    h('ul', { class: 'legend' }, list.map((g) => h('li', {}, h('i', { class: `sw bg-${g.color}` }), g.label, h('b', {}, number(g.amount))))),
  ];
}

function lastImport({ status, total, failed, created_at: createdAt }) {
  const result = { queued: 'waiting', running: 'in progress', failed: 'stopped' }[status] ?? (failed ? `${number(failed)} failed` : 'all succeeded');
  return `${when(createdAt)} · ${count(total ?? 0, 'file')}, ${result}`;
}

function filesCard({ sources, jobs }) {
  if (!sources.length) return h('div', { class: 'card' }, empty('No files yet', 'Add the first files in Sources.', h('a', { class: 'btn', href: '#/sources' }, 'Go to Sources')));
  const statuses = Object.entries(SOURCE_STATUS)
    .map(([id, info]) => [info, sources.filter((s) => s.status === id).length]).filter(([, amount]) => amount > 0);
  const fact = (label, ...value) => h('div', {}, h('dt', {}, label), h('dd', {}, value));
  return h('div', { class: 'card files-card' },
    h('dl', { class: 'totals' },
      fact('Files', h('b', { class: 'num' }, number(sources.length))),
      fact('Evidence units', h('b', { class: 'num' }, number(sources.reduce((sum, s) => sum + (s.units ?? 0), 0)))),
      fact('Status', h('span', { class: 'chips' }, statuses.map(([info, amount]) => chip(`${info.label} ${number(amount)}`, info.tone)))),
      jobs[0] && fact('Latest import', lastImport(jobs[0]))),
    typeBar(sources),
    h('a', { class: 'btn', href: '#/sources' }, icon('files'), 'Open Sources'));
}

/** parts.about() 是頁面最下方的說明。parts.repo 是離線 Demo 的 repo 連結。 */
export function overviewPage({ main, data, updates, track, parts }) {
  const repo = data.mode === 'live' ? REPO : parts.repo;
  const files = h('div');
  replace(main, h('div', { class: 'page overview' },
    h('header', { class: 'hero' }, h('h1', { tabindex: -1 }, NAME.join(' ')),
      h('p', {}, 'Turns your files into traceable evidence, then answers questions with sources you can open and check.')),
    h('ul', { class: 'features' }, FEATURES.map(([iconName, tone, title, text]) => h('li', { class: 'card' },
      h('span', { class: `big-ic tint-${tone}` }, icon(iconName, false)), h('h2', {}, title), h('p', { class: 'muted' }, text)))),
    howItWorks(),
    h('h2', { class: 'sec gap' }, 'Files'), files,
    repo && h('p', { class: 'repo' }, h('a', { class: 'btn', href: repo.url, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), 'Source code'),
      repo.visibility && h('span', { class: 'tag' }, repo.visibility)),
    parts.about?.()));
  liveSection(files, { updates, track }, filesCard);
}
