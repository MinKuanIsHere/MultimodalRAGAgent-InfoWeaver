// 在示範環境錄製一次真實的上傳與問答，結果寫入 <ENV_DIR>/recording.json，供產生 Demo 使用。
// 會呼叫模型。只能執行一次：已經有上傳或問答時停止。
// 用法：先執行 env-start，再執行 make -C tools/demo env-record
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createApi } from './lib.mjs';

/** files 依序上傳；和網頁相同，前一個檔案傳完就傳下一個，匯入由服務排隊。 */
export async function record({ baseUrl, out, folder, files, question, maxCalls, log = console.log, interval = 2000 }) {
  if (existsSync(out)) throw new Error(`已經有錄製的結果：${out}`);
  const api = createApi(baseUrl);
  const [sources, runs, jobs] = await Promise.all(['sources', 'runs', 'jobs'].map(api.get));
  const names = files.map((path) => basename(path));
  if (runs.length || sources.some((s) => names.includes(basename(s.path)))) throw new Error('這個環境已經有上傳的檔案或問答，請先還原');
  const callsOf = async (list) => (await Promise.all(list.map((id) => api.jobEvents(id)))).flat().filter((e) => e.type === 'model.called').length;
  const before = await callsOf(jobs.map((j) => j.id));
  log(`先前的匯入已呼叫模型 ${before} 次`);

  const send = async (path, options) => {
    const response = await fetch(`${baseUrl}/api/${path}`, options);
    if (!response.ok) throw new Error(`/api/${path} 回傳 ${response.status}：${await response.text()}`);
    return response.json();
  };
  const settle = async (path, name) => {
    for (let last = null; ;) {
      const item = await api.get(path);
      if (!['queued', 'running'].includes(item.status)) return item;
      if (item.status !== last) log(`${name}：${item.status}`);
      last = item.status;
      await sleep(interval);
    }
  };

  const uploads = [];
  for (const name of names) {
    const body = readFileSync(join(folder, name));
    const started = Date.now();
    const job = await send(`uploads/${encodeURIComponent(name)}`, { method: 'PUT', body });
    uploads.push({ name, size: body.length, ms: Date.now() - started, job: job.id });
  }
  const save = (run) => writeFileSync(out, `${JSON.stringify({ uploads, run }, null, 2)}\n`);
  save(null); // 之後失敗時也留下紀錄，不會默默重跑
  for (const { name, job } of uploads) {
    const { status, failed } = await settle(`jobs/${job}`, name);
    if (status !== 'finished' || failed) throw new Error(`${name} 沒有匯入成功：${status}`);
  }
  const used = before + await callsOf(uploads.map((u) => u.job));
  log(`匯入完成，共呼叫模型 ${used} 次`);
  if (used >= maxCalls) throw new Error(`已經達到模型呼叫的上限 ${maxCalls} 次，沒有提問`);

  const { id } = await send('runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }) });
  save(id);
  const run = await settle(`runs/${id}`, '問答');
  const { events } = await api.get(`runs/${id}/export`);
  log(`問答 ${id}：${run.status}，${run.citations.length} 個引用。全部共呼叫模型 ${used + events.filter((e) => e.type === 'model.called').length} 次`);
  log(run.answer);
  return { uploads, run: id };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { ENV_PORT, ENV_DIR, ENV_FILES, STORY, MAX_CALLS = '150' } = process.env;
    if (!ENV_PORT || !ENV_DIR || !ENV_FILES || !STORY) throw new Error('請設定 ENV_PORT、ENV_DIR、ENV_FILES 與 STORY');
    const root = resolve(ENV_DIR.replace(/^~(?=\/)/, homedir()));
    const { upload } = JSON.parse(readFileSync(ENV_FILES, 'utf8'));
    const { question } = JSON.parse(readFileSync(STORY, 'utf8'));
    await record({
      baseUrl: `http://127.0.0.1:${ENV_PORT}`, out: join(root, 'recording.json'), folder: join(root, 'upload'),
      files: upload, question, maxCalls: Number(MAX_CALLS),
    });
  } catch (error) {
    console.error(`失敗：${error.message}`);
    process.exitCode = 1;
  }
}
