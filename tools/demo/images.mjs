// 縮小要內嵌的圖片。使用本機的 ffmpeg 轉成 AVIF，同樣大小時文字比 WebP 清楚。
// 結果存在快取資料夾，重新產生時不必再向服務讀取原圖。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 圖片的寬高、格式與是否可能透明，只支援服務產生的 PNG 與 JPEG。 */
export function imageInfo(bytes) {
  if (bytes.readUInt32BE(0) === 0x89504e47) {
    // 色彩類型 4 與 6 有透明度；其他類型以 IDAT 之前的 tRNS 記錄透明的顏色。
    const alpha = [4, 6].includes(bytes[25]) || bytes.subarray(0, Math.max(0, bytes.indexOf('IDAT'))).includes('tRNS');
    return { type: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), alpha };
  }
  if (bytes.readUInt16BE(0) === 0xffd8) {
    for (let i = 2; i < bytes.length - 9;) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const marker = bytes[i + 1];
      if (marker === 0xff || marker === 0x01 || marker >= 0xd0 && marker <= 0xd8) { i += marker === 0xff ? 1 : 2; continue; }
      // SOF0–SOF15，除了 DHT、JPG 與 DAC。
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { type: 'image/jpeg', width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5), alpha: false };
      i += 2 + bytes.readUInt16BE(i + 2);
    }
  }
  throw new Error('無法讀取圖片的寬高');
}

/** ffmpeg 的 AVIF 不能保留透明，直接轉換會改變底色，所以透明的圖片使用 WebP。 */
const encoder = (alpha, crf) => (alpha
  ? ['-c:v', 'libwebp', '-quality', String(100 - crf), '-pix_fmt', 'yuva420p', '-f', 'webp']
  : ['-c:v', 'libaom-av1', '-still-picture', '1', '-cpu-used', '6', '-threads', '2', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-f', 'avif']);

/** 寬與高都不超過 side，不放大。crf 越小越清楚。使用最低的優先順序，不影響同一台機器上的服務。 */
function convert(bytes, { side, crf, alpha }, out) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn('nice', ['-n', '19', 'ffmpeg', '-v', 'error', '-y', '-i', 'pipe:0', '-frames:v', '1', '-vf', `scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease`,
      ...encoder(alpha, crf), out], { stdio: ['pipe', 'ignore', 'pipe'] });
    const errors = [];
    ffmpeg.stderr.on('data', (chunk) => errors.push(chunk));
    ffmpeg.on('error', () => reject(new Error('無法執行 ffmpeg')));
    ffmpeg.stdin.on('error', () => {}); // 讀到第一張圖後就可能關閉輸入
    ffmpeg.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`縮小圖片失敗：${Buffer.concat(errors).toString().slice(0, 200)}`))));
    ffmpeg.stdin.end(bytes);
  });
}

/**
 * 回傳 shrink(key, load, level)：{ type, bytes, width, height }，寬高是原圖的。
 * key 必須代表原圖的內容，相同的 key 直接使用快取；load() 讀取原圖。原圖比較小時使用原圖。
 */
export function createShrinker(folder) {
  mkdirSync(folder, { recursive: true });
  return async (key, load, { side, crf }) => {
    const base = join(folder, `${createHash('sha256').update(key).digest('hex').slice(0, 32)}-${side}-${crf}`);
    const [picture, info] = [`${base}.bin`, `${base}.json`];
    if (!existsSync(info)) {
      const original = await load();
      const part = `${base}.part`;
      const { type, width, height, alpha } = imageInfo(original);
      await convert(original, { side, crf, alpha }, part);
      const smaller = statSync(part).size < original.length;
      if (!smaller) writeFileSync(part, original);
      renameSync(part, picture);
      writeFileSync(info, JSON.stringify({ type: smaller ? (alpha ? 'image/webp' : 'image/avif') : type, width, height })); // 最後才寫入，中斷時會重新處理
    }
    return { ...JSON.parse(readFileSync(info, 'utf8')), bytes: readFileSync(picture) };
  };
}

/** 依序處理，同時最多 limit 個。 */
export async function pool(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await work(items[i], i);
    }
  }));
  return results;
}
