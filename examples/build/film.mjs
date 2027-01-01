// The ad film (11 seconds) and its sound. The end card deliberately breaks the clearspace rule of the manual.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { C, LOGO, X, flask, logo, openPage, steam } from './brand.mjs';

export const FILM = { width: 1920, height: 1080, fps: 25, seconds: 11 };
/** When things happen, in seconds. The questions and their answers refer to these. */
export const TIMES = { flaskShot: 3, hours: 3.8, colours: 6.2, endCard: 8, finished: 8.8 };

/** The finished end card. The gap under the logo is smaller than the clearspace on purpose. */
const SCALE = 1.1;
const TAGLINE = { text: 'Warm walks start here.', size: 66, gap: 26 };
export const END = {
  x: 150, y: 300, scale: SCALE, width: LOGO.width * SCALE, height: LOGO.height * SCALE,
  clearspace: X * SCALE, gap: TAGLINE.gap,
};

const ease = (t, start, length) => { const p = Math.min(1, Math.max(0, (t - start) / length)); return 1 - (1 - p) ** 3; };
const fade = (t, from, to, length = 0.35) => Math.min(ease(t, from, length), 1 - ease(t, to - length, length));
const words = (x, y, text, size, colour, more = '') => `<text x="${x}" y="${y}" font-family="Outfit" font-size="${size}" fill="${colour}" ${more}>${text}</text>`;

/** A ridge line from sine waves, closed at the bottom of the picture. */
function ridge(base, height, length, phase, colour) {
  let d = `M0 1080 L0 ${base}`;
  for (let x = 0; x <= 1920; x += 40) d += ` L${x} ${(base - height * (Math.sin(x / length + phase) * 0.6 + Math.sin(x / length * 2.3 + phase * 1.7) * 0.25 + 0.4)).toFixed(1)}`;
  return `<path d="${d} L1920 1080 Z" fill="${colour}"/>`;
}

function walker(t) {
  const step = Math.sin(t * 5.2), bob = Math.abs(Math.cos(t * 5.2)) * 5;
  const limb = (x1, y1, angle, length, width, colour) => `<path d="M${x1} ${y1} l${(Math.sin(angle) * length).toFixed(1)} ${(Math.cos(angle) * length).toFixed(1)}" stroke="${colour}" stroke-width="${width}" stroke-linecap="round"/>`;
  return `<g transform="translate(${560 + t * 78} ${812 - t * 7 - bob})">
    ${limb(0, 0, -step * 0.5, 84, 21, '#0A211E')}${limb(0, 0, step * 0.5, 84, 21, '#0F2E29')}
    <rect x="-46" y="-104" width="42" height="80" rx="16" fill="${C.ember}"/><rect x="-58" y="-62" width="15" height="42" rx="6" fill="${C.steel}"/>
    <path d="M-20 4 L-17 -98 Q0 -120 20 -98 L20 4 Z" fill="#0F2E29"/>${limb(6, -92, step * 0.55, 66, 16, '#18443D')}
    <circle cx="8" cy="-136" r="23" fill="#D9A57F"/><path d="M-18 -138 A26 26 0 0 1 34 -142 L36 -134 H-18 Z" fill="${C.emberDark}"/><circle cx="6" cy="-166" r="8" fill="${C.cream}"/></g>`;
}

function morning(t) {
  const sun = 640 - t * 34;
  return `<defs><linearGradient id="sky" x2="0" y2="1"><stop offset="0" stop-color="#1D4A4F"/><stop offset=".42" stop-color="#7C9C93"/><stop offset=".66" stop-color="#F0B98A"/><stop offset="1" stop-color="#F7DDBB"/></linearGradient>
    <radialGradient id="glow"><stop offset="0" stop-color="#FFE9C4" stop-opacity=".95"/><stop offset=".25" stop-color="#FFD09A" stop-opacity=".55"/><stop offset="1" stop-color="#FFD09A" stop-opacity="0"/></radialGradient>
    <linearGradient id="haze" x2="0" y2="1"><stop offset="0" stop-color="#FBE6CC" stop-opacity="0"/><stop offset=".5" stop-color="#FBE6CC" stop-opacity=".6"/><stop offset="1" stop-color="#FBE6CC" stop-opacity="0"/></linearGradient></defs>
    <rect width="1920" height="1080" fill="url(#sky)"/><circle cx="1330" cy="${sun}" r="520" fill="url(#glow)"/><circle cx="1330" cy="${sun}" r="84" fill="#FFF1D6"/>
    ${ridge(640, 130, 330, 0.4 + t * 0.01, '#8AA39A')}${ridge(700, 120, 260, 2.1 + t * 0.02, '#5C8379')}<rect y="560" width="1920" height="240" fill="url(#haze)"/>
    ${ridge(790, 100, 290, 4.2 + t * 0.03, '#2F6259')}<rect y="690" width="1920" height="200" fill="url(#haze)" opacity=".7"/>
    <path d="M0 950 C420 905 760 905 1100 872 S1660 818 1920 842 V1080 H0 Z" fill="${C.pine}"/><path d="M0 1030 C520 975 980 1010 1920 930 V1080 H0 Z" fill="${C.pineDark}"/>
    ${walker(t)}<g opacity="${ease(t, 0.4, 0.5)}">${words(130, 210, 'Six in the morning.', 92, C.cream, 'font-weight="600"')}${words(134, 290, 'Two degrees outside.', 50, C.cream, 'font-weight="400"')}</g>`;
}

const stage = (id, light, dark) => `<defs><radialGradient id="${id}" cx=".66" cy=".42" r=".85"><stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></radialGradient>
  <radialGradient id="${id}f"><stop offset="0" stop-color="#3A2A18" stop-opacity=".42"/><stop offset="1" stop-color="#3A2A18" stop-opacity="0"/></radialGradient></defs><rect width="1920" height="1080" fill="url(#${id})"/>`;

function hours(t) {
  const local = t - TIMES.flaskShot, shown = ease(t, TIMES.hours, 0.16);
  const ring = 2 * Math.PI * 62;
  return `${stage('warm', '#FFF6E6', '#EAD3AE')}<rect y="930" width="1920" height="150" fill="#D8BC91"/><ellipse cx="1370" cy="940" rx="330" ry="36" fill="url(#warmf)"/>
    <g transform="translate(1370 ${334 - local * 5})">${steam(t, '#FFFFFF', 2)}</g><g transform="translate(1235 ${178 - local * 5}) scale(1)">${flask(C.ember, C.emberDark, { open: true })}</g>
    <g opacity="${shown}"><g transform="translate(212 420)"><circle r="62" fill="none" stroke="#fff" stroke-width="14"/><circle r="62" fill="none" stroke="${C.ember}" stroke-width="14" stroke-linecap="round" transform="rotate(-90)" stroke-dasharray="${ring * ease(t, TIMES.hours, 1.4)} ${ring}"/>
      <path d="M0 -32 V0 L22 14" stroke="${C.pine}" stroke-width="9" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>
      ${words(142, 622, 'Hot for 12 hours', 118, C.pine, 'font-weight="600" letter-spacing="-2"')}${words(148, 704, 'The Ember Flask, 500 ml', 50, C.slateDark)}</g>`;
}

function colours(t) {
  const names = [['Pine', C.pine, C.pineDark], ['Ember', C.ember, C.emberDark], ['Slate', C.slate, C.slateDark]];
  return `${stage('cool', '#F4F8F5', '#C5D3CB')}<rect y="900" width="1920" height="180" fill="#AFC0B7"/>${names.map(([name, colour, dark], i) => {
    const up = ease(t, TIMES.colours + 0.08 + i * 0.14, 0.5), x = 480 + i * 480;
    return `<g opacity="${up}"><ellipse cx="${x}" cy="908" rx="210" ry="26" fill="#1B2B27" opacity=".22"/><g transform="translate(${x - 98} ${286 + (1 - up) * 90}) scale(.82)">${flask(colour, dark)}</g>${words(x, 1010, name, 56, C.ink, 'text-anchor="middle" font-weight="600"')}</g>`;
  }).join('')}${words(960, 170, 'Three colours. One long walk.', 84, C.pine, 'text-anchor="middle" font-weight="600"')}`;
}

function endCard(t) {
  const arrive = ease(t, TIMES.endCard + 0.1, 0.55), price = ease(t, TIMES.endCard + 0.25, 0.5);
  return `<rect width="1920" height="1080" fill="${C.cream}"/><path d="M0 952 Q480 862 960 938 T1920 900 V1080 H0 Z" fill="${C.pine}"/><path d="M0 1022 Q560 950 1120 1014 T1920 984 V1080 H0 Z" fill="${C.pineDark}"/>
    <g transform="translate(1516 ${150 + (1 - price) * 60}) scale(.98)" opacity="${price}">${flask(C.ember, C.emberDark)}</g>
    <g id="end-logo" transform="translate(${END.x - (1 - arrive) * 120} ${END.y}) scale(${END.scale})" opacity="${arrive}">${logo()}</g>
    <text id="end-tagline" x="${END.x}" y="${END.y}" font-family="Outfit" font-weight="500" font-size="${TAGLINE.size}" fill="${C.ink}" opacity="${arrive}">${TAGLINE.text}</text>
    <g opacity="${price}">${words(END.x, 770, 'Two Ember Flasks for £38', 60, C.emberDark, 'font-weight="600"')}${words(END.x, 822, 'Until 31 March, while stocks last.', 30, C.slateDark, 'font-family="Inter"')}</g>`;
}

/** The picture at time `t`. */
export function picture(t) {
  const scenes = [[morning, 0, TIMES.flaskShot], [hours, TIMES.flaskShot, TIMES.colours], [colours, TIMES.colours, TIMES.endCard], [endCard, TIMES.endCard, FILM.seconds]];
  const index = scenes.findLastIndex(([, start]) => t >= start);
  const [scene, start] = scenes[index];
  const mix = index ? ease(t, start, 0.24) : ease(t, -0.01, 0.3);
  const before = index && mix < 1 ? scenes[index - 1][0](start - 1 / FILM.fps) : '<rect width="1920" height="1080" fill="#0D2B27"/>';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" width="1920" height="1080">${mix < 1 ? before : ''}<g opacity="${mix}">${scene(t)}</g></svg>`;
}

/** A page that can draw the film. The tagline is moved so that its painted letters start exactly `gap` under the logo. */
export async function openFilm() {
  const film = await openPage(`<canvas id="measure" hidden></canvas><div id="picture"></div>`, FILM);
  const ascent = await film.page.evaluate(async ({ text, size }) => {
    await document.fonts.load(`500 ${size}px Outfit`);
    const context = document.querySelector('#measure').getContext('2d');
    context.font = `500 ${size}px Outfit`;
    return context.measureText(text).actualBoundingBoxAscent;
  }, TAGLINE);
  const baseline = END.y + END.height + TAGLINE.gap + ascent;
  const show = (t) => film.page.evaluate(([svg, y]) => {
    document.querySelector('#picture').innerHTML = svg;
    document.querySelector('#end-tagline')?.setAttribute('y', y);
  }, [picture(t), baseline]);
  return { ...film, show };
}

// --- sound

const RATE = 48000;

/** Speech from CMU Flite through ffmpeg, as mono samples. */
export function speak(text, voice = 'slt', filters = '') {
  const folder = mkdtempSync(join(tmpdir(), 'speech-'));
  try {
    writeFileSync(join(folder, 'text.txt'), text);
    const done = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `flite=textfile=${join(folder, 'text.txt')}:voice=${voice}`,
      '-af', `highpass=f=90,${filters}aresample=${RATE}`, '-ac', '1', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
    if (done.status !== 0) throw new Error(`Speech failed: ${done.stderr}`);
    return new Float32Array(done.stdout.buffer.slice(done.stdout.byteOffset, done.stdout.byteOffset + done.stdout.length));
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** A quiet pad with plucked notes, written note by note. */
function music(seconds) {
  const out = new Float32Array(RATE * seconds);
  const tone = (midi) => 440 * 2 ** ((midi - 69) / 12);
  const note = (at, midi, length, level, attack, harmonics) => {
    const start = Math.floor(at * RATE), count = Math.min(Math.floor(length * RATE), out.length - start);
    for (let i = 0; i < count; i++) {
      const s = i / RATE, shape = Math.min(1, s / attack) * Math.exp(-s * 2.4 / length) * Math.min(1, (length - s) / 0.08);
      for (let h = 0; h < harmonics.length; h++) out[start + i] += level * harmonics[h] * shape * Math.sin(2 * Math.PI * tone(midi) * (h + 1) * s);
    }
  };
  const chords = [[48, 55, 64, 71], [45, 52, 60, 67], [41, 48, 57, 64], [43, 50, 59, 67], [48, 55, 64, 72]];
  chords.forEach((chord, bar) => {
    const at = bar * 2.2;
    chord.forEach((midi) => note(at, midi, 3.2, 0.05, 0.5, [1, 0.35, 0.12]));
    [0, 2, 1, 3].forEach((n, i) => { if (bar < 4) note(at + i * 0.55, chord[n] + 12, 1.1, 0.075, 0.006, [1, 0.4, 0.22, 0.1]); });
  });
  return out;
}

const wav = (samples) => {
  const head = Buffer.alloc(44), body = Buffer.alloc(samples.length * 2);
  head.write('RIFF', 0); head.writeUInt32LE(36 + body.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(body.length, 40);
  samples.forEach((s, i) => body.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32000), i * 2));
  return Buffer.concat([head, body]);
};

const LINES = [[0.5, 'Six in the morning. Two degrees.'], [3.25, 'Your tea is still hot. Twelve hours.'], [6.3, 'Three colours.'], [8.5, 'Warm walks start here.']];

export function soundtrack() {
  const mix = music(FILM.seconds);
  for (const [at, text] of LINES) {
    const voice = speak(text), start = Math.floor(at * RATE);
    console.log(`  voice ${at} to ${(at + voice.length / RATE).toFixed(2)} s: ${text}`);
    for (let i = 0; i < voice.length && start + i < mix.length; i++) mix[start + i] = mix[start + i] * 0.45 + voice[i] * 0.95;
  }
  const end = mix.length;
  for (let i = 0; i < RATE; i++) mix[end - 1 - i] *= i / RATE;
  return wav(mix);
}

export async function makeFilm(target) {
  const folder = mkdtempSync(join(tmpdir(), 'film-'));
  writeFileSync(join(folder, 'sound.wav'), soundtrack());
  const encoder = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FILM.fps), '-c:v', 'mjpeg', '-i', '-', '-i', join(folder, 'sound.wav'),
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-c:a', 'aac', '-b:a', '128k', '-t', String(FILM.seconds), '-movflags', '+faststart', target], { stdio: ['pipe', 'inherit', 'inherit'] });
  const ended = new Promise((done, fail) => encoder.on('close', (code) => (code ? fail(new Error(`ffmpeg ended with ${code}`)) : done())));
  const film = await openFilm();
  for (let i = 0; i < FILM.fps * FILM.seconds; i++) {
    await film.show(i / FILM.fps);
    const image = await film.page.screenshot({ type: 'jpeg', quality: 96 });
    if (!encoder.stdin.write(image)) await new Promise((next) => encoder.stdin.once('drain', next));
  }
  encoder.stdin.end();
  await ended;
  await film.close();
  rmSync(folder, { recursive: true });
}

/** A voice message, spoken by another voice. */
export function makeMemo(target, text) {
  const samples = speak(text, 'rms');
  const done = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', 'pipe:0', '-b:a', '96k', '-metadata', 'title=Voice message', target], { input: wav(samples) });
  if (done.status !== 0) throw new Error(`MP3 failed: ${done.stderr}`);
}