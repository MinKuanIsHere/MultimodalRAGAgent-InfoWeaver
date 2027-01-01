// 把 content.mjs 的 SVG 轉成 PNG、PDF 和影片，放在 git 忽略的 workspace/。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assets, handover, videoScenes } from './content.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CACHE = join(here, '../../../workspace/web-fixture');

function ffmpeg(args) {
  const result = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`ffmpeg 無法產生 fixture：${result.error?.message ?? result.stderr}`);
}

/** 每一頁都是一張 JPEG 的最小 PDF。 */
function pdfFromJpegs(pages) {
  const objects = [Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'), null];
  const kids = [];
  for (const { jpeg, width, height } of pages) {
    const id = objects.length + 1;
    const draw = `q ${width / 2} 0 0 ${height / 2} 0 0 cm /I Do Q`;
    objects.push(
      Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width / 2} ${height / 2}] /Contents ${id + 1} 0 R /Resources << /XObject << /I ${id + 2} 0 R >> >> >>`),
      Buffer.from(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`),
      Buffer.concat([
        Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`),
        jpeg, Buffer.from('\nendstream'),
      ]),
    );
    kids.push(`${id} 0 R`);
  }
  objects[1] = Buffer.from(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`);

  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets = [];
  let size = parts[0].length;
  objects.forEach((body, i) => {
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    offsets.push(size);
    size += chunk.length;
    parts.push(chunk);
  });
  const count = objects.length + 1;
  const table = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  parts.push(Buffer.from(`xref\n0 ${count}\n0000000000 65535 f \n${table}trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${size}\n%%EOF\n`));
  return Buffer.concat(parts);
}

/** 回傳 fixture 目錄；內容沒變時直接使用上次的結果。 */
export function buildFixture() {
  const key = createHash('sha256')
    .update(readFileSync(join(here, 'content.mjs')))
    .update(readFileSync(fileURLToPath(import.meta.url)))
    .digest('hex').slice(0, 12);
  const target = join(CACHE, key);
  if (existsSync(target)) return target;

  const work = `${target}.${process.pid}`;
  mkdirSync(join(work, 'assets'), { recursive: true });
  mkdirSync(join(work, 'raw'));
  // 每個 ffmpeg process 都要重新掃描字型，所以一次轉換全部圖片。
  const images = assets.map(({ record, svg }) => {
    const base = join(work, 'assets', record.id);
    writeFileSync(`${base}.svg`, svg);
    return { base, isPage: record.kind === 'page' };
  });
  ffmpeg([
    ...images.flatMap(({ base }) => ['-i', `${base}.svg`]),
    ...images.flatMap(({ base, isPage }, i) => [
      '-map', `${i}:v`, '-frames:v', '1', `${base}.png`,
      ...(isPage ? ['-map', `${i}:v`, '-frames:v', '1', '-q:v', '3', '-pix_fmt', 'yuvj420p', `${base}.jpg`] : []),
    ]),
  ]);
  for (const id of ['src1guide', 'src5scans']) {
    const pages = assets.filter((a) => a.record.source_id === id)
      .map(({ record }) => ({ ...record, jpeg: readFileSync(join(work, 'assets', `${record.id}.jpg`)) }));
    writeFileSync(join(work, 'raw', id), pdfFromJpegs(pages));
  }
  writeFileSync(join(work, 'raw/src2panel'), readFileSync(join(work, 'assets/src2panelimg.png')));
  writeFileSync(join(work, 'raw/src4notes'), handover);
  writeFileSync(join(work, 'raw/src6clips'), 'not a video');

  // 每張圖只解碼一次，再由 loop filter 重複成 10 fps。
  const inputs = videoScenes.flatMap((_, i) => ['-framerate', '10', '-i', join(work, 'assets', `src3roundf${i + 1}.png`)]);
  const loops = videoScenes.map((s, i) => `[${i}:v]format=yuv420p,loop=loop=${s.duration * 10 - 1}:size=1,setpts=N/10/TB[s${i}];`).join('');
  const streams = videoScenes.map((_, i) => `[s${i}]`).join('');
  ffmpeg([...inputs, '-filter_complex', `${loops}${streams}concat=n=${videoScenes.length}:v=1[v]`, '-map', '[v]',
    '-c:v', 'libvpx', '-threads', '2', '-b:v', '400k', '-deadline', 'realtime', '-cpu-used', '8', '-g', '10', '-f', 'webm', join(work, 'raw/src3round')]);
  try {
    renameSync(work, target);
  } catch (error) {
    if (!existsSync(target)) throw error; // 存在代表另一個 process 已經先完成
    rmSync(work, { recursive: true });
  }
  return target;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) buildFixture();
