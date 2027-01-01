// The fictional brand: colours, type, logo and product drawings. Everything is drawn here as SVG.
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

export const C = {
  pine: '#16423C', pineDark: '#0D2B27', ember: '#E2622E', emberDark: '#A83F17', slate: '#5B6B73', slateDark: '#37444A',
  mist: '#E6EDE8', cream: '#FAF6EE', sand: '#EBDFC9', ink: '#15211F', steel: '#C9D0D1', steelDark: '#7F8B8E',
};

const font = (name, file) => {
  const data = readFileSync(new URL(`./node_modules/@fontsource-variable/${name}/files/${file}`, import.meta.url)).toString('base64');
  return `url(data:font/woff2;base64,${data}) format('woff2')`;
};
export const FONTS = `
@font-face { font-family: Outfit; font-weight: 100 900; src: ${font('outfit', 'outfit-latin-wght-normal.woff2')}; }
@font-face { font-family: Inter; font-weight: 100 900; src: ${font('inter', 'inter-latin-wght-normal.woff2')}; }
@font-face { font-family: Fraunces; font-weight: 100 900; src: ${font('fraunces', 'fraunces-latin-wght-normal.woff2')}; }`;

/** Opens a page with the fonts loaded. Chromium comes from `npx playwright-core install chromium`, or CHROMIUM. */
export async function openPage(html, { width, height }) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>${FONTS} * { box-sizing: border-box; margin: 0; }</style>${html}`);
  await page.evaluate(() => document.fonts.ready);
  return { page, close: () => browser.close() };
}

/** Logo coordinates: the symbol is 200 wide and high, and the wordmark ends at `LOGO.width`. */
export const LOGO = { symbol: 200, width: 928, height: 200, wordLeft: 238, baseline: 148 };
/** The clearspace rule of the manual: X is half the width of the symbol. */
export const X = LOGO.symbol / 2;

export const symbol = (disc = C.pine, sign = C.cream, steam = C.ember) => `
  <circle cx="100" cy="100" r="100" fill="${disc}"/>
  <path d="M100 55 C88 47 112 39 100 30" fill="none" stroke="${steam}" stroke-width="8" stroke-linecap="round"/>
  <rect x="50" y="66" width="100" height="28" rx="11" fill="${sign}"/>
  <path d="M77 103 H123 V147 A18 18 0 0 1 105 165 H95 A18 18 0 0 1 77 147 Z" fill="${sign}"/>`;

/** The full logo as an SVG group with its top left corner at 0,0. `textLength` fixes the width on every system. */
export const logo = (word = C.pine, disc = C.pine, sign = C.cream, steam = C.ember) => `
  ${symbol(disc, sign, steam)}
  <text x="${LOGO.wordLeft}" y="${LOGO.baseline}" textLength="${LOGO.width - LOGO.wordLeft}" lengthAdjust="spacingAndGlyphs"
    font-family="Outfit" font-weight="600" font-size="196" fill="${word}">tillowen</text>`;

export const logoSvg = (width, colours = [], style = '') =>
  `<svg viewBox="0 0 ${LOGO.width} ${LOGO.height}" width="${width}" style="display:block;${style}">${logo(...colours)}</svg>`;

let serial = 0;
/** A flask, 240 wide and 760 high, with its top left corner at 0,0. */
export function flask(colour, dark, { open = false } = {}) {
  const id = `flask${serial++}`;
  const metal = `url(#${id}m)`;
  return `<defs>
    <linearGradient id="${id}b"><stop offset="0" stop-color="${dark}"/><stop offset=".2" stop-color="${colour}"/>
      <stop offset=".34" stop-color="#fff" stop-opacity=".95"/><stop offset=".34" stop-color="${colour}"/>
      <stop offset=".72" stop-color="${colour}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
    <linearGradient id="${id}s"><stop offset="0" stop-color="${dark}"/><stop offset=".26" stop-color="${colour}"/>
      <stop offset=".7" stop-color="${colour}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
    <linearGradient id="${id}h"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".5"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <linearGradient id="${id}m"><stop offset="0" stop-color="#6E797C"/><stop offset=".22" stop-color="#DDE3E3"/>
      <stop offset=".42" stop-color="#F6F8F7"/><stop offset=".62" stop-color="#B3BCBE"/><stop offset="1" stop-color="#5F6A6D"/></linearGradient></defs>
  ${open ? '' : `<path d="M54 24 Q54 0 78 0 H162 Q186 0 186 24 V150 H54 Z" fill="${metal}"/>
  <path d="M54 118 H186 V126 H54 Z" fill="#000" opacity=".12"/>`}
  <rect x="62" y="146" width="116" height="34" fill="${metal}"/><path d="M62 158 H178 M62 169 H178" stroke="#000" stroke-opacity=".16" stroke-width="3"/>
  <path d="M62 180 H178 C214 190 240 214 240 262 V700 Q240 742 200 742 H40 Q0 742 0 700 V262 C0 214 26 190 62 180 Z" fill="url(#${id}s)"/>
  <rect x="44" y="232" width="34" height="480" rx="17" fill="url(#${id}h)"/>
  <rect x="196" y="260" width="10" height="440" rx="5" fill="#fff" opacity=".1"/>
  <path d="M14 722 H226 Q220 760 196 760 H44 Q20 760 14 722 Z" fill="${metal}"/>
  <g transform="translate(78 392) scale(.42)">${symbol(C.cream, colour, colour)}</g>`;
}

/** Soft steam rising from 0,0. `t` is the time in seconds. */
export const steam = (t, colour = '#fff', strength = 1) => [0, 1, 2].map((i) => {
  const rise = (t * 0.28 + i / 3) % 1;
  const sway = Math.sin(t * 1.3 + i * 2.1) * 16;
  const y = -rise * 190;
  return `<path d="M${(i - 1) * 26} ${y} c${-30 + sway} -46 ${34 + sway} -78 ${sway} -128" fill="none" stroke="${colour}"
    stroke-width="${16 + rise * 16}" stroke-linecap="round" opacity="${(Math.sin(rise * Math.PI) * 0.42 * strength).toFixed(3)}"
    style="filter:blur(9px)"/>`;
}).join('');
