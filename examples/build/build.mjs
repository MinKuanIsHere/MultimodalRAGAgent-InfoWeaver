// Makes the example files: node build.mjs [names...]. Without names it makes all of them.
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CALENDAR, EMAIL, MEMO, NOTES, PACKING, makePlan } from './documents.mjs';
import { makeFilm, makeMemo } from './film.mjs';
import { makeManual } from './manual.mjs';
import { makeFloorPlan, makeLogo, makeProduct } from './pictures.mjs';

const OUT = process.env.OUT ?? fileURLToPath(new URL('../files/', import.meta.url));
const path = (name) => join(OUT, name);
const write = (content) => (target) => writeFileSync(target, content);

const FILES = {
  'tillowen-logo.png': makeLogo, // First, because the plan contains it.
  'campaign-plan.docx': (target) => makePlan(target, path('tillowen-logo.png')),
  'launch-moves-indoors.eml': write(EMAIL),
  'launch-day.ics': write(CALENDAR),
  'meeting-notes.md': write(NOTES),
  'packing-list.txt': write(PACKING),
  'message-from-tobias.mp3': (target) => makeMemo(target, MEMO),
  'flask-colours.jpg': makeProduct,
  'stall-floor-plan.png': makeFloorPlan,
  'brand-manual.pdf': makeManual,
  'warm-walks-ad.mp4': makeFilm,
};

const names = process.argv.slice(2);
const unknown = names.filter((name) => !FILES[name]);
if (unknown.length) throw new Error(`Unknown files: ${unknown.join(', ')}`);
mkdirSync(OUT, { recursive: true });
for (const [name, make] of Object.entries(FILES)) {
  if (names.length && !names.includes(name)) continue;
  await make(path(name));
  console.log(`${name}: ${Math.ceil(statSync(path(name)).size / 1024)} KB`);
}
