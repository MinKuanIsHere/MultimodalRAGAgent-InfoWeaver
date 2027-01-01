// Measures the finished files, not the drawing code: node verify.mjs
// The answers in questions.json rest on these numbers.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { END, FILM, TIMES } from './film.mjs';

const FILES = process.env.OUT ?? fileURLToPath(new URL('../files/', import.meta.url));
const MAX_MB = 15;
let failed = 0;
const check = (name, ok, detail) => { failed += !ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`); };
const near = (a, b, by = 1) => Math.abs(a - b) <= by;

/** One frame of the film as RGB bytes. */
function frame(at) {
  const done = spawnSync('ffmpeg', ['-loglevel', 'error', '-ss', String(at), '-i', join(FILES, 'warm-walks-ad.mp4'), '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 });
  if (done.status !== 0) throw new Error(`${done.stderr}`);
  return done.stdout;
}
const pixel = (data, x, y) => { const i = (y * FILM.width + x) * 3; return [data[i], data[i + 1], data[i + 2]]; };
const distance = (a, b) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));

/** Runs of `true` as [first, last]. */
function bands(length, test) {
  const found = [];
  for (let i = 0; i < length; i++) {
    if (!test(i)) continue;
    if (found.at(-1)?.[1] === i - 1) found.at(-1)[1] = i; else found.push([i, i]);
  }
  return found;
}

const end = frame(10);
const paper = pixel(end, 20, 20);
const inked = (x, y) => distance(pixel(end, x, y), paper) > 60;
const AREA = { right: 1400, bottom: 800 }; // Left of the flask and above the hills.
const rowUsed = (y) => { for (let x = 0; x < AREA.right; x++) if (inked(x, y)) return true; return false; };
const [logo, tagline] = bands(AREA.bottom, rowUsed);
const columns = bands(AREA.right, (x) => { for (let y = logo[0]; y <= logo[1]; y++) if (inked(x, y)) return true; return false; });
const symbolWidth = columns[0][1] - columns[0][0] + 1;
const clearspace = symbolWidth / 2;
const gap = tagline[0] - logo[1] - 1;
let flaskLeft = AREA.right;
while (!Array.from({ length: 600 }, (_, i) => i + 200).some((y) => inked(flaskLeft, y))) flaskLeft++;

check('X on the end card', near(clearspace, END.clearspace), `symbol ${symbolWidth} px wide, so X = ${clearspace} px`);
check('tagline is too close', near(gap, END.gap, 2) && gap < clearspace, `${gap} px under the logo, ${(gap / clearspace).toFixed(2)} X`);
const others = { left: columns[0][0], top: logo[0], right: flaskLeft - columns.at(-1)[1] - 1 };
check('the other sides are free', Object.values(others).every((value) => value >= clearspace), JSON.stringify(others));

const difference = (a, b) => { let most = 0; for (let i = 0; i < a.length; i += 3) most = Math.max(most, Math.abs(a[i] - b[i])); return most; };
check('the end card is still', difference(frame(TIMES.finished + 0.2), frame(10.9)) < 30, `largest change from ${TIMES.finished + 0.2} s to 10.9 s: ${difference(frame(TIMES.finished + 0.2), frame(10.9))} of 255`);

// "Hot for 12 hours" is the only dark green text in this part of the picture.
const text = (at) => { const data = frame(at); let count = 0; for (let y = 530; y < 630; y++) for (let x = 142; x < 1060; x++) count += distance(pixel(data, x, y), [22, 66, 60]) < 50; return count; };
const before = text(TIMES.hours - 0.12), after = text(TIMES.hours + 0.24);
check('the words appear', before === 0 && after > 5000, `dark pixels at ${(TIMES.hours - 0.12).toFixed(2)} s: ${before}, at ${(TIMES.hours + 0.24).toFixed(2)} s: ${after}`);
const body = pixel(frame(TIMES.hours + 0.5), 1355, 760);
check('the flask is orange there', distance(body, [226, 98, 46]) < 25, `RGB ${body}`);

const names = readdirSync(FILES);
const megabytes = names.reduce((sum, name) => sum + statSync(join(FILES, name)).size, 0) / 1e6;
check('total size', megabytes < MAX_MB, `${names.length} files, ${megabytes.toFixed(1)} MB`);
const addresses = names.filter((name) => /\.(eml|ics|md|txt)$/.test(name)).flatMap((name) => readFileSync(join(FILES, name), 'utf8').match(/[\w.-]+@[\w.-]+/g) ?? []);
check('addresses', addresses.length > 0 && addresses.every((address) => address.endsWith('@tillowen.example.com')), [...new Set(addresses.map((address) => address.split('@')[1]))].join(', '));
process.exitCode = failed ? 1 : 0;
