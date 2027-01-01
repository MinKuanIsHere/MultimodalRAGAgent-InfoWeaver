// Screenshots of every file, to look at the result: node previews.mjs <folder>
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage } from './brand.mjs';
import { TIMES } from './film.mjs';

const FILES = process.env.OUT ?? fileURLToPath(new URL('../files/', import.meta.url));
const out = process.argv[2];
if (!out) throw new Error('Give a folder for the screenshots.');
mkdirSync(out, { recursive: true });
const file = (name) => join(FILES, name);

for (const at of [1.8, 4.6, 7.4, TIMES.endCard + 0.24, TIMES.finished, 10.8]) {
  const done = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(at), '-i', file('warm-walks-ad.mp4'), '-frames:v', '1', join(out, `warm-walks-ad-${at.toFixed(1)}s.png`)]);
  if (done.status !== 0) throw new Error(`${done.stderr}`);
}
for (const name of ['message-from-tobias.mp3', 'warm-walks-ad.mp4']) {
  spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', file(name), '-filter_complex', 'showwavespic=s=1600x300:colors=0x16423C', '-frames:v', '1', join(out, `${name}-sound.png`)]);
}

// The Word file, drawn by docx-preview in the browser.
const script = (path) => readFileSync(new URL(`./node_modules/${path}`, import.meta.url), 'utf8');
const word = await openPage('<div id="word"></div>', { width: 900, height: 1200 });
await word.page.addScriptTag({ content: script('jszip/dist/jszip.min.js') });
await word.page.addScriptTag({ content: script('docx-preview/dist/docx-preview.min.js') });
await word.page.evaluate(async (data) => {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  await window.docx.renderAsync(bytes, document.querySelector('#word'));
}, readFileSync(file('campaign-plan.docx')).toString('base64'));
await word.page.screenshot({ path: join(out, 'campaign-plan.png'), fullPage: true });
await word.close();

const escape = (content) => content.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
for (const name of ['launch-moves-indoors.eml', 'launch-day.ics', 'meeting-notes.md', 'packing-list.txt']) {
  const text = await openPage(`<pre style="font:15px/1.5 monospace;padding:30px;white-space:pre-wrap">${escape(readFileSync(file(name), 'utf8'))}</pre>`, { width: 980, height: 400 });
  await text.page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
  await text.close();
}
console.log(`Screenshots are in ${out}. The pages of the manual and the pictures can be opened directly.`);
