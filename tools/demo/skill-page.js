// Skill 頁：在自己的 agent 使用 InfoWeaver。只在 Demo 出現，內容由 skill.mjs 從 README 與 SKILL.md 整理。
import { h, icon, replace } from '../../infoweaver/web/js/dom.js';
import { TOOLS } from '../../infoweaver/web/js/format.js';
import { button, chip, notice, pageHead } from '../../infoweaver/web/js/ui.js';

/** 沒有剪貼簿權限時（例如 file://），改用選取後複製。 */
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = h('textarea', { class: 'sr-only', 'aria-hidden': 'true', tabindex: -1 });
    field.value = text;
    document.body.append(field);
    field.select();
    try { return document.execCommand('copy'); } catch { return false; } finally { field.remove(); }
  }
}

function command({ label, command: text }) {
  const status = h('span', { class: 'muted', role: 'status' });
  const code = h('code', { tabindex: 0 }, text);
  const control = button('Copy', async () => {
    const done = await copy(text);
    control.focus();
    if (!done) getSelection().selectAllChildren(code);
    replace(status, done ? 'Copied' : 'Press Ctrl+C to copy');
    setTimeout(() => replace(status), 2000);
  }, { 'aria-label': `Copy: ${label}` });
  return h('li', { class: 'command' }, h('div', { class: 'command-head' }, h('b', {}, label), status, control), h('pre', {}, code));
}

export const skillPage = (skill) => ({ main }) => {
  replace(main, h('div', { class: 'page skill' },
    pageHead('Skill', 'Use InfoWeaver from your own agent.'),
    skill.intro.map((text) => h('p', { class: 'skill-text' }, text)),
    notice('orange', h('b', {}, 'The platform must be running. '), 'This demo is a recording, so an agent cannot connect to it.'),
    h('div', { class: 'grid2 gap' }, skill.parts.map(({ name, role, text }) => h('section', { class: 'card' },
      h('h2', { class: 'sec' }, name), h('p', { class: 'muted' }, role), h('p', {}, text)))),
    h('h2', { class: 'sec gap' }, 'Five tools'),
    h('ol', { class: 'card tool-list' }, skill.tools.map(({ name, text }) => h('li', {}, h('span', { class: `step-ic tool-${name}` }, icon(TOOLS[name].icon)),
      h('div', {}, h('code', {}, name), h('p', { class: 'muted' }, text))))),
    h('h2', { class: 'sec gap' }, 'Install and connect'), h('p', { class: 'muted' }, skill.setup),
    skill.agents.map(({ name, version, status, commands, note }) => h('section', { class: 'card agent-setup', 'aria-label': name },
      h('header', {}, h('h3', {}, name, ' ', h('span', { class: 'muted' }, version)), h('span', { class: 'chips' }, status.map(([tone, label]) => chip(label, tone)))),
      h('ol', { class: 'commands' }, commands.map(command)), h('p', { class: 'muted' }, note))),
    h('details', { class: 'card skill-source' }, h('summary', {}, 'Full text of SKILL.md'), h('pre', { class: 'raw-text', tabindex: 0 }, skill.source))));
};
