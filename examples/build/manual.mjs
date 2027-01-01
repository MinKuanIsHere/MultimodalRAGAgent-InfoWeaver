// The brand manual: ten landscape A4 pages.
import { C, LOGO, X, flask, logo, logoSvg, openPage, symbol } from './brand.mjs';

const CSS = `
@page { size: 297mm 210mm; margin: 0; }
body { font: 400 14.5px/1.6 Inter; color: ${C.ink}; }
section { width: 297mm; height: 210mm; padding: 60px 72px 64px; position: relative; overflow: hidden; page-break-after: always; background: #fff; }
h1 { font: 600 36px/1.15 Outfit; color: ${C.pine}; margin-bottom: 10px; }
h2 { font: 600 18px/1.3 Outfit; color: ${C.pine}; margin: 22px 0 6px; }
p { max-width: 62ch; } p + p { margin-top: 10px; }
.lead { font-size: 17px; line-height: 1.55; color: #3B4B47; }
footer { position: absolute; left: 72px; right: 72px; bottom: 26px; display: flex; justify-content: space-between; font-size: 11px; color: #75837F; }
table { border-collapse: collapse; width: 100%; font-size: 13.5px; margin-top: 12px; }
th { font: 600 12.5px Outfit; text-align: left; color: ${C.pine}; border-bottom: 2px solid ${C.pine}; padding: 7px 10px 7px 0; }
td { border-bottom: 1px solid #D5DEDA; padding: 8px 10px 8px 0; vertical-align: top; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 44px; } .card { background: ${C.mist}; border-radius: 14px; padding: 26px; }
.rule { border-left: 5px solid ${C.ember}; padding: 4px 0 4px 18px; margin: 16px 0; font: 500 18px/1.45 Outfit; }
ul { padding-left: 20px; } li { margin: 5px 0; max-width: 60ch; }
.caption { font-size: 12px; color: #5D6C67; margin-top: 8px; }`;

const sheet = (number, title, body) => `<section><h1>${title}</h1><div style="zoom:1.13">${body}</div>
  <footer><span>Tillowen brand manual, edition 3</span><span>${number}</span></footer></section>`;

const arrow = (x1, y1, x2, y2) => `<path d="M${x1} ${y1} L${x2} ${y2}" stroke="${C.ember}" stroke-width="4" marker-start="url(#tip)" marker-end="url(#tip)"/>`;
const label = (x, y, text, size = 34) => `<text x="${x}" y="${y}" font-family="Outfit" font-weight="600" font-size="${size}" fill="${C.emberDark}" text-anchor="middle">${text}</text>`;
const TIP = `<defs><marker id="tip" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="${C.ember}"/></marker>
  <pattern id="hatch" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="14" height="14" fill="#FCEDE6"/><path d="M0 0 V14" stroke="${C.ember}" stroke-width="2.5" opacity=".55"/></pattern></defs>`;

/** The clearspace drawing, in logo coordinates, so the zone is exactly X on every side. */
const clearspace = () => {
  const { width: w, height: h } = LOGO;
  return `<svg viewBox="${-X - 30} ${-X - 76} ${w + 2 * X + 60} ${h + 2 * X + 96}" width="100%">${TIP}
    <path fill-rule="evenodd" fill="url(#hatch)" d="M${-X} ${-X} H${w + X} V${h + X} H${-X} Z M0 0 H${w} V${h} H0 Z"/>
    <rect x="${-X}" y="${-X}" width="${w + 2 * X}" height="${h + 2 * X}" fill="none" stroke="${C.ember}" stroke-width="3" stroke-dasharray="12 9"/>
    <rect width="${w}" height="${h}" fill="#fff" stroke="${C.ember}" stroke-width="2"/>
    ${logo()}
    ${arrow(0, -X - 24, X, -X - 24)}${label(X / 2, -X - 40, 'X')}
    <path d="M0 ${-X - 44} V0 M${X} ${-X - 44} V${X}" stroke="${C.ember}" stroke-width="2" stroke-dasharray="6 6"/>
    ${arrow(-X, h / 2, 0, h / 2)}${label(-X / 2, h / 2 - 14, 'X')}${arrow(w, h / 2, w + X, h / 2)}${label(w + X / 2, h / 2 - 14, 'X')}
    ${arrow(w / 2, -X, w / 2, 0)}${label(w / 2 + 28, -X / 2 + 12, 'X')}${arrow(w / 2, h, w / 2, h + X)}${label(w / 2 + 28, h + X / 2 + 12, 'X')}</svg>`;
};

const swatch = (name, hex, dark = true) => `<div style="background:${hex};color:${dark ? '#fff' : C.ink};border-radius:14px;height:132px;padding:16px;display:flex;flex-direction:column;justify-content:flex-end"><b style="font:600 17px Outfit">${name}</b><span style="font-size:12.5px">${hex}</span></div>`;

const mark = (good) => `<svg viewBox="0 0 40 40" width="26" style="position:absolute;right:12px;top:12px"><circle cx="20" cy="20" r="19" fill="${good ? '#2E7D5B' : '#B3261E'}"/>
  <path d="${good ? 'M11 21 L18 28 L30 13' : 'M13 13 L27 27 M27 13 L13 27'}" stroke="#fff" stroke-width="4.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const tile = (art, text, good = false, background = C.mist) => `<div><div style="position:relative;background:${background};border-radius:14px;height:148px;display:grid;place-items:center;overflow:hidden">${art}${mark(good)}</div><div class="caption">${text}</div></div>`;

const icon = (inner) => `<svg viewBox="0 0 80 80" width="74" fill="none" stroke="${C.pine}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
const ICONS = [
  [icon('<circle cx="40" cy="40" r="31"/><path d="M40 21 V41 L53 49"/>'), 'Hours hot', 'Front of the box, next to the number of hours'],
  [icon('<path d="M14 34 H66 L60 62 H20 Z"/><path d="M26 24 q6 -6 0 -12 M40 24 q6 -6 0 -12 M54 24 q6 -6 0 -12"/>'), 'Hand wash', 'Base label of every flask'],
  [icon('<rect x="14" y="12" width="52" height="56" rx="7"/><path d="M26 27 q7 6 14 0 t14 0 M26 41 q7 6 14 0 t14 0 M26 55 q7 6 14 0 t14 0"/><path d="M10 10 L70 70" stroke="#E2622E"/>'), 'No microwave', 'Base label of every flask'],
  [icon('<path d="M22 30 A22 22 0 0 1 60 32 M60 18 V32 H46 M58 50 A22 22 0 0 1 20 48 M20 62 V48 H34"/>'), 'Spare parts', 'Side of the box and the website'],
];

const miniCard = `<svg viewBox="0 0 960 540" width="100%" style="display:block;border-radius:10px"><rect width="960" height="540" fill="${C.cream}"/>
  <path d="M0 470 Q240 410 480 462 T960 440 V540 H0 Z" fill="${C.pine}"/><g transform="translate(90 110) scale(.5)">${logo()}</g>
  <rect x="${90 - X / 2}" y="${110 - X / 2}" width="${LOGO.width / 2 + X}" height="${100 + X}" fill="none" stroke="${C.ember}" stroke-width="2.5" stroke-dasharray="9 7"/>
  <text x="90" y="330" font-family="Outfit" font-weight="500" font-size="36" fill="${C.ink}">Tagline goes below the line</text>
  <g transform="translate(762 96) scale(.44)">${flask(C.slate, C.slateDark)}</g></svg>`;

const pages = () => [
  `<section style="background:${C.pine};padding:0"><svg viewBox="0 0 1123 794" width="100%" height="100%" preserveAspectRatio="xMidYMid slice">
    <circle cx="850" cy="330" r="215" fill="${C.ember}"/><circle cx="850" cy="330" r="290" fill="${C.ember}" opacity=".13"/>
    <path d="M0 560 Q210 440 430 540 T840 500 T1123 540 V794 H0 Z" fill="#1F574F"/><path d="M0 640 Q260 540 540 625 T1123 596 V794 H0 Z" fill="#12362F"/>
    <path d="M0 720 Q330 640 650 712 T1123 690 V794 H0 Z" fill="${C.pineDark}"/><g transform="translate(792 196) scale(.6)">${flask(C.cream, '#CDBFA2')}</g>
    <g transform="translate(72 84) scale(.4)">${logo(C.cream, C.cream, C.pine, C.ember)}</g>
    <text x="70" y="330" font-family="Fraunces" font-weight="500" font-size="76" fill="${C.cream}">Brand manual</text>
    <text x="74" y="378" font-family="Inter" font-size="21" fill="${C.sand}">Edition 3, for partners, printers and film makers</text>
    <text x="74" y="748" font-family="Inter" font-size="13" fill="${C.sand}">Tillowen is a fictional brand, made as sample data for software.</text></svg></section>`,

  sheet(2, 'In this manual', `<div class="two"><div><p class="lead">Tillowen makes insulated flasks for people who walk before the day starts. We look calm, warm and practical. This manual shows how to keep it that way.</p>
    <h2>How to use it</h2><p>Start with the logo on pages 3 to 5. Most mistakes happen there. If a layout is not covered, choose the option with more empty space.</p>
    <h2>What we sell</h2><p>The Ember Flask keeps tea hot for 12 hours and holds 500 ml. It comes in three colours: Pine, Ember and Slate. The name of the flask does not change with its colour.</p></div>
    <div class="card"><table style="margin:0"><tr><th>Page</th><th>Topic</th></tr>${[[3, 'The logo and its parts'], [4, 'Clearspace'], [5, 'Smallest sizes'], [6, 'Colour'], [7, 'Type'], [8, 'Mistakes to avoid'], [9, 'Film and social posts'], [10, 'Product icons and final check']].map(([n, t]) => `<tr><td style="width:60px">${n}</td><td>${t}</td></tr>`).join('')}</table></div></div>
    <svg viewBox="0 0 980 138" width="100%" style="display:block;margin-top:18px;border-radius:14px"><rect width="980" height="138" fill="${C.cream}"/><path d="M0 108 Q250 84 500 106 T980 98 V138 H0 Z" fill="${C.pine}"/>
      ${[[300, C.pine, C.pineDark, 'Pine'], [480, C.ember, C.emberDark, 'Ember'], [660, C.slate, C.slateDark, 'Slate']].map(([x, c, d, name]) => `<g transform="translate(${x} 10) scale(.155)">${flask(c, d)}</g><text x="${x + 52}" y="54" font-family="Outfit" font-weight="600" font-size="17" fill="${C.ink}">${name}</text>`).join('')}</svg>`),

  sheet(3, 'The logo and its parts', `<div class="card" style="padding:38px 60px 26px;margin:14px 0 22px"><svg viewBox="-10 -10 ${LOGO.width + 20} 292" width="88%" style="display:block;margin:auto">${logo()}
      <path d="M0 222 V236 H200 V222 M${LOGO.wordLeft} 222 V236 H${LOGO.width} V222" fill="none" stroke="${C.ember}" stroke-width="3"/>${label(100, 272, 'Symbol', 28)}${label((LOGO.wordLeft + LOGO.width) / 2, 272, 'Wordmark', 28)}</svg></div>
    <div class="two"><div><p>The <b>symbol</b> is a flask in a circle, with a line of steam. The <b>wordmark</b> is our name in lower case. Together they are the <b>logo</b>. Their sizes and the distance between them never change.</p><p>Use the full logo first. Use the symbol alone only where our name is already present, such as a profile picture.</p></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">${[[C.pine, [C.cream, C.cream, C.pine, C.ember], 'Reversed, on Pine'], [C.cream, [C.ink, C.ink, C.cream, C.cream], 'One colour, on Cream']].map(([b, c, t]) => `<div><div style="background:${b};border-radius:14px;height:112px;display:grid;place-items:center;border:1px solid #E2DCCD">${logoSvg(170, c)}</div><div class="caption">${t}</div></div>`).join('')}</div></div>`),

  sheet(4, 'Clearspace', `<div style="display:grid;grid-template-columns:1.45fr 1fr;gap:40px;align-items:start;margin-top:8px"><div>${clearspace()}<p class="caption">The hatched zone stays empty. X is half the width of the symbol.</p>
    <p style="margin-top:14px">More space is always welcome. The rule is the same in print, on screens and in film. There is no smaller value for small formats.</p></div>
    <div><p class="lead">The logo needs room to be seen.</p><div class="rule">Keep at least X empty on all four sides of the logo. X is half the width of the symbol.</div>
    <p>Measure from the outer edge of the whole logo, which is the box around the symbol and the wordmark.</p>
    <h2>What must stay outside</h2><ul><li>Taglines, prices and all other text</li><li>Products, people and other logos</li><li>The edge of the page or screen</li></ul></div></div>
    <table><tr><th>Example</th><th>Width of the logo</th><th>Width of the symbol</th><th>X, the smallest clearspace</th></tr>${[['Business card', 30, 'mm'], ['Website header', 232, 'px'], ['Stall banner', 900, 'mm']].map(([name, width, unit]) => `<tr><td>${name}</td><td>${width} ${unit}</td><td>${(width * LOGO.symbol / LOGO.width).toFixed(1)} ${unit}</td><td>${(width * X / LOGO.width).toFixed(1)} ${unit}</td></tr>`).join('')}</table>`),

  sheet(5, 'Smallest sizes', `<p class="lead">Below these widths the steam line fills in and the name is hard to read.</p>
    <table><tr><th>Use</th><th>Full logo, width</th><th>Symbol alone, width</th><th>Position</th></tr>
    <tr><td>Print</td><td>30 mm</td><td>7 mm</td><td>Top left or bottom left</td></tr><tr><td>Website and apps</td><td>120 px</td><td>28 px</td><td>Top left</td></tr>
    <tr><td>Film, 1920 × 1080</td><td>600 px</td><td>160 px</td><td>Left half of the end card</td></tr><tr><td>Base of the flask, engraved</td><td>Not used</td><td>12 mm</td><td>Centre</td></tr>
    <tr><td>Market stall banner</td><td>900 mm</td><td>Not used</td><td>Centre</td></tr></table>
    <div style="display:flex;gap:44px;align-items:end;margin-top:46px">${[[320, 'Comfortable'], [200, 'Good'], [120, 'Smallest on a website, 120 px']].map(([w, t]) => `<div>${logoSvg(w)}<div class="caption">${t}</div></div>`).join('')}<div><svg viewBox="0 0 200 200" width="28">${symbol()}</svg><div class="caption">Symbol, 28 px</div></div></div>`),

  sheet(6, 'Colour', `<div style="display:grid;grid-template-columns:repeat(6,1fr);gap:14px;margin-top:14px">${swatch('Pine', C.pine)}${swatch('Ember', C.ember)}${swatch('Slate', C.slate)}${swatch('Cream', C.cream, false).replace('border-radius', 'border:1px solid #E2DCCD;border-radius')}${swatch('Mist', C.mist, false)}${swatch('Ink', C.ink)}</div>
    <table style="margin-top:22px"><tr><th>Colour</th><th>RGB</th><th>CMYK</th><th>Share of a layout</th><th>Use it for</th></tr>
    <tr><td>Pine</td><td>22, 66, 60</td><td>85, 45, 60, 50</td><td>30%</td><td>Logo, headings, large areas</td></tr><tr><td>Ember</td><td>226, 98, 46</td><td>5, 73, 90, 0</td><td>At most 10%</td><td>The steam line and one highlight</td></tr>
    <tr><td>Slate</td><td>91, 107, 115</td><td>65, 45, 42, 20</td><td>At most 10%</td><td>Product colour and quiet details</td></tr><tr><td>Cream</td><td>250, 246, 238</td><td>2, 3, 8, 0</td><td>40%</td><td>Backgrounds</td></tr>
    <tr><td>Mist</td><td>230, 237, 232</td><td>10, 3, 9, 0</td><td>10%</td><td>Panels and tables</td></tr><tr><td>Ink</td><td>21, 33, 31</td><td>80, 62, 66, 72</td><td>Text only</td><td>Body text</td></tr></table>
    <p style="margin-top:16px">Never set body text in Ember on Cream. The contrast is too low for small sizes.</p>`),

  sheet(7, 'Type', `<div class="two" style="margin-top:10px"><div class="card"><div style="font:600 74px/1 Outfit;color:${C.pine}">Aa</div><div style="font:600 21px Outfit;margin:12px 0 4px">Outfit</div><p>Headings, taglines and prices. SemiBold for headings, Medium for taglines.</p><p style="font:500 24px/1.35 Outfit;margin-top:14px">Six in the morning.<br>Two degrees outside.</p></div>
    <div class="card"><div style="font:400 74px/1 Inter;color:${C.pine}">Aa</div><div style="font:600 21px Inter;margin:12px 0 4px">Inter</div><p>Body text, tables and labels. Regular for text, SemiBold for names.</p><p style="margin-top:14px;font-size:15px">Rinse the flask with warm water before you use it for the first time. Leave the lid open to dry.</p></div></div>
    <table><tr><th>Element</th><th>Typeface</th><th>Size in print</th><th>Size in film</th></tr><tr><td>Heading</td><td>Outfit SemiBold</td><td>24 to 36 pt</td><td>90 px or more</td></tr><tr><td>Tagline</td><td>Outfit Medium</td><td>14 to 18 pt</td><td>56 to 72 px</td></tr><tr><td>Body text</td><td>Inter Regular</td><td>9 to 10.5 pt</td><td>Not used</td></tr><tr><td>Conditions</td><td>Inter Regular</td><td>7 pt</td><td>28 px or more</td></tr></table>
    <p style="margin-top:14px">Both typefaces are free to use under the SIL Open Font License.</p>`),

  sheet(8, 'Mistakes to avoid', `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:20px 24px;margin-top:16px">
    ${tile(logoSvg(180, [], 'transform:scaleX(1.25) scaleY(.72)'), 'Do not stretch or squeeze the logo.')}${tile(logoSvg(210, [], 'transform:rotate(-12deg)'), 'Do not rotate it.')}${tile(logoSvg(210, [C.ember, C.slate, C.cream, '#F0C419']), 'Do not change its colours.')}
    ${tile(logoSvg(210, [], 'filter:drop-shadow(7px 9px 3px rgba(0,0,0,.55))'), 'Do not add shadows or glows.')}${tile(logoSvg(210, [C.pineDark, C.pineDark, C.pine, C.ember]), 'Do not place the dark logo on a dark colour.', false, C.pine)}${tile(logoSvg(210), 'Right: original shape and colours on a calm background.', true, C.cream)}</div>
    <p style="margin-top:20px">If the logo does not work in a layout, change the layout. Do not change the logo.</p>`),

  sheet(9, 'Film and social posts', `<div style="display:grid;grid-template-columns:1.1fr 1fr;gap:40px;margin-top:8px"><div>${miniCard}<p class="caption">A correct end card. The dashed line is the clearspace from page 4. It is not part of the design.</p></div>
    <div><h2 style="margin-top:0">End cards</h2><ul><li>Every film closes with an end card that stays still for at least 2 seconds.</li><li>The clearspace rule on page 4 applies to the end card, including its tagline and price.</li><li>Check the finished end card, when nothing moves any more. Frames in which elements are still arriving are not checked.</li></ul>
    <h2>Sound</h2><p>Use one voice, unhurried. Music stays below the voice and ends with the picture.</p></div></div>
    <table><tr><th>Format</th><th>Size</th><th>Longest film</th><th>Captions</th></tr><tr><td>Website and television</td><td>1920 × 1080</td><td>30 seconds</td><td>On request</td></tr><tr><td>Social post, portrait</td><td>1080 × 1350</td><td>15 seconds</td><td>Always</td></tr><tr><td>Market stall screen</td><td>1920 × 1080</td><td>60 seconds, repeated</td><td>Always, because there is no sound</td></tr></table>`),

  sheet(10, 'Product icons and final check', `<div class="two" style="margin-top:8px"><div><h2 style="margin-top:0">Icons on boxes and labels</h2>${ICONS.map(([art, name, where]) => `<div style="display:flex;gap:20px;align-items:center;margin-top:14px">${art}<div><b style="font:600 16px Outfit">${name}</b><br>${where}</div></div>`).join('')}</div>
    <div class="card"><h2 style="margin-top:0">Before you send it to us</h2><ul><li>The logo is one of the three versions on page 3.</li><li>The space around it is at least X.</li><li>It is not smaller than the sizes on page 5.</li><li>Ember covers at most 10% of the layout.</li><li>Names, prices and dates match the campaign plan.</li></ul>
    <h2>Questions</h2><p>Write to brand@tillowen.example.com. Please attach the layout as a PDF or the film as an MP4. We answer within two working days.</p></div></div>`),
];

export async function makeManual(target) {
  const { page, close } = await openPage(`<title>Tillowen brand manual</title><style>${CSS}</style>${pages().join('')}`, { width: 1123, height: 794 });
  await page.pdf({ path: target, printBackground: true, preferCSSPageSize: true });
  await close();
}
