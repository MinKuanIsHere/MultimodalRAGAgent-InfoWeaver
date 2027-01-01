// The logo, a product picture and a floor plan.
import { C, LOGO, flask, logoSvg, openPage } from './brand.mjs';

async function shoot(target, html, size, options = {}) {
  const { page, close } = await openPage(html, size);
  await page.screenshot({ path: target, ...options });
  await close();
}

export const makeLogo = (target) => shoot(target, `<style>body { background: transparent }</style>${logoSvg(LOGO.width * 2)}`,
  { width: LOGO.width * 2, height: LOGO.height * 2 }, { omitBackground: true });

/** Three flasks on a table beside a window. */
export async function makeProduct(target) {
  const group = [[420, C.pine, C.pineDark], [800, C.ember, C.emberDark], [1180, C.slate, C.slateDark]];
  const grain = [1050, 1104, 1172, 1256].map((y, i) => `<path d="M0 ${y} C500 ${y - 10 + i * 4} 1300 ${y + 12} 2000 ${y - 4}" stroke="#6E4826" stroke-opacity=".35" stroke-width="${2 + i}" fill="none"/>`);
  const shadows = group.map(([x]) => `<path d="M${x + 20} 1118 L${x + 215} 1118 L${x + 560} 1052 L${x + 380} 1040 Z" fill="url(#shade)" style="filter:blur(9px)"/>`);
  await shoot(target, `<svg viewBox="0 0 2000 1333" width="2000" height="1333" style="display:block"><defs>
    <linearGradient id="wall" x2="1" y2=".4"><stop offset="0" stop-color="#F8EFDF"/><stop offset=".55" stop-color="#EADBC0"/><stop offset="1" stop-color="#C9B593"/></linearGradient>
    <linearGradient id="table" x2="0" y2="1"><stop offset="0" stop-color="#B98A5A"/><stop offset="1" stop-color="#8A5F38"/></linearGradient>
    <linearGradient id="shade"><stop offset="0" stop-color="#3B2412" stop-opacity=".5"/><stop offset="1" stop-color="#3B2412" stop-opacity="0"/></linearGradient></defs>
    <rect width="2000" height="1333" fill="url(#wall)"/>
    <g fill="#FFF9EC" opacity=".75" style="filter:blur(7px)"><path d="M90 60 L520 150 L520 470 L90 400 Z M560 158 L960 242 L960 542 L560 477 Z M90 440 L520 508 L520 800 L90 755 Z M560 514 L960 578 L960 850 L560 805 Z"/></g>
    <rect y="1010" width="2000" height="323" fill="url(#table)"/>${grain.join('')}${shadows.join('')}
    ${group.map(([x, colour, dark]) => `<g transform="translate(${x} 364)">${flask(colour, dark)}</g>`).join('')}
    <g transform="translate(1610 966)"><ellipse cx="90" cy="156" rx="118" ry="20" fill="#3B2412" opacity=".35" style="filter:blur(7px)"/>
      <path d="M178 46 q58 -4 46 44 q-8 32 -56 30" fill="none" stroke="${C.sand}" stroke-width="17"/>
      <path d="M0 20 H180 L164 132 Q160 156 130 156 H50 Q20 156 16 132 Z" fill="${C.cream}"/>
      <ellipse cx="90" cy="20" rx="90" ry="20" fill="#FFFDF7"/><ellipse cx="90" cy="22" rx="76" ry="14" fill="#8C4A1F"/></g></svg>`,
  { width: 2000, height: 1333 }, { type: 'jpeg', quality: 90 });
}

/** The stall in the hall, seen from above. 1 m is 110 px. */
export async function makeFloorPlan(target) {
  const write = (x, y, content, size = 30, weight = 500, anchor = 'middle', colour = C.ink) =>
    `<text x="${x}" y="${y}" font-family="Outfit" font-size="${size}" font-weight="${weight}" fill="${colour}" text-anchor="${anchor}">${content}</text>`;
  const box = (x, y, w, h, fill, title, note = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${C.pine}" stroke-width="4"/>
    ${write(x + w / 2, y + h / 2 + (note ? -4 : 11), title, 30, 600)}${note ? write(x + w / 2, y + h / 2 + 30, note, 23, 400) : ''}`;
  const size = (x1, y1, x2, y2, content, tx, ty) => `<path d="M${x1} ${y1} L${x2} ${y2}" stroke="${C.ember}" stroke-width="3" marker-start="url(#end)" marker-end="url(#end)"/>${write(tx, ty, content, 27, 600, 'middle', C.emberDark)}`;
  const wall = `fill="none" stroke="${C.ink}"`;
  await shoot(target, `<svg viewBox="0 0 1600 1100" width="1600" height="1100" style="display:block"><defs>
    <marker id="end" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M5 0 V10" stroke="${C.ember}" stroke-width="2"/></marker>
    <pattern id="grid" width="110" height="110" patternUnits="userSpaceOnUse" x="140" y="210"><path d="M110 0 H0 V110" fill="none" stroke="#DCE5E0" stroke-width="2"/></pattern></defs>
    <rect width="1600" height="1100" fill="#fff"/>${write(140, 88, 'Old Boathouse: launch stall', 48, 600, 'start')}${write(140, 136, 'Seen from above. One square is 1 m. Drawn by Tobias, 4 March 2027.', 26, 400, 'start')}
    <rect x="140" y="210" width="1320" height="770" fill="#FAFCFB"/><rect x="140" y="210" width="1320" height="770" fill="url(#grid)"/><rect x="140" y="210" width="1320" height="770" ${wall} stroke-width="14"/>
    <path d="M690 980 H910" stroke="#fff" stroke-width="16"/><path d="M690 980 V870 A110 110 0 0 1 800 980 M910 980 V870 A110 110 0 0 0 800 980" ${wall} stroke-width="4"/>${write(800, 1030, 'Main door', 30, 600)}
    <path d="M140 760 V870" stroke="#fff" stroke-width="16"/><path d="M140 760 H250 A110 110 0 0 1 140 870" ${wall} stroke-width="4"/>
    <g transform="translate(106 815) rotate(-90)">${write(0, 0, 'Side door', 28, 600)}</g>
    ${box(470, 540, 330, 99, C.mist, 'Table 1', 'Pine and Ember')}${box(820, 540, 330, 99, C.mist, 'Table 2', 'price cards, till')}
    ${box(900, 232, 250, 110, '#DFE5E8', 'Slate flasks', 'and kettles')}${box(470, 218, 330, 52, '#F7D9CB', 'Banner, on the wall')}${box(970, 870, 176, 66, '#F3E7CF', 'Screen')}
    <g fill="${C.ember}"><circle cx="1185" cy="962" r="13"/><circle cx="1185" cy="230" r="13"/></g>${write(1208, 952, 'Socket', 26, 500, 'start')}${write(1208, 254, 'Socket', 26, 500, 'start')}
    ${size(470, 680, 1150, 680, '6.2 m', 810, 722)}${size(1330, 217, 1330, 639, '3.8 m', 1386, 440)}${size(147, 590, 470, 590, '2.9 m', 308, 572)}</svg>`,
  { width: 1600, height: 1100 });
}
