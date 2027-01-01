// 找出殘留的中文介面文字：node tests/web/chinese-text.mjs [Demo 的 HTML ...]
// 平台網頁和 Demo 的原始碼都會檢查。指定產生的 HTML 時，也檢查內嵌紀錄以外的所有文字。
// Demo 實際顯示的文字由 demo-check.mjs 在瀏覽器中檢查。
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NEVER, textOf } from '../../tools/demo/lib.mjs';

const ROOT = new URL('../../', import.meta.url).pathname;
// 註解使用中文；舊紀錄的 summary 是中文，old-format.js 負責換成英文，所以需要保留。
const COMMENTS = /\/\*[\s\S]*?\*\/|(?<![:'"])\/\/[^\n]*/g;
export const CHINESE = /[\p{Script=Han}，。：；「」（）]/u;
const OLD_FORMAT = 'old-format.js';

const linesOf = (name, code) => code.replace(COMMENTS, (comment) => comment.replace(/[^\n]/g, ''))
  .split('\n').flatMap((line, i) => (CHINESE.test(line) ? [`${name}:${i + 1} ${line.trim().slice(0, 160)}`] : []));

export function chineseText() {
  const names = readdirSync(join(ROOT, 'infoweaver/web'), { recursive: true }).filter((name) => /\.(js|css|html)$/.test(name) && !name.endsWith(OLD_FORMAT));
  // 名單是檢查用的名稱，不會出現在畫面上。
  const demo = readdirSync(join(ROOT, 'tools/demo'), { recursive: true }).filter((name) => /\.(js|css)$/.test(name) || name.startsWith('stories/') && !name.endsWith(NEVER));
  return [...names.map((name) => `infoweaver/web/${name}`), ...demo.map((name) => `tools/demo/${name}`)]
    .flatMap((name) => linesOf(name, readFileSync(join(ROOT, name), 'utf8')));
}

/** 產生的 HTML：執行紀錄與檔案原文在 iw-export，問題原文與 SKILL.md 全文在 iw-story，其他部分都不能有中文。 */
export const chineseInDemo = (html) => linesOf('html', textOf(html)
  .replace(/(<script type="application\/json" id="iw-story">)(.*?)(<\/script>)/s, (_, start, json, end) => {
    const extra = JSON.parse(json);
    return start + JSON.stringify({ ...extra, story: { ...extra.story, question: '' }, skill: { ...extra.skill, source: '' } }) + end;
  })
  .replace(/<script type="application\/json" id="iw-export">.*?<\/script>/s, '')
  .replace(/modules\["[^"]*old-format\.js"\] = [\s\S]*?\n\}\)\(\);/, ''));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  const found = [...chineseText(), ...files.flatMap((path) => chineseInDemo(readFileSync(path, 'utf8')).map((line) => `${path} ${line}`))];
  console.log(found.length ? found.join('\n') : `沒有中文介面文字：infoweaver/web/、tools/demo/${files.length ? `、${files.join('、')}` : ''}`);
  process.exitCode = found.length ? 1 : 0;
}
