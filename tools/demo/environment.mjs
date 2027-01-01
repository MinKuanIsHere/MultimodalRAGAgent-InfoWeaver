// 示範環境：獨立的服務，已經匯入一些檔案，但還沒有要現場上傳的檔案。
// 用法：node environment.mjs start|reset|stop，通常由 make -C tools/demo env-start 等指令執行。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MARKER = '.infoweaver-demo-environment';
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const listing = (path) => (existsSync(path) ? readdirSync(path, { recursive: true }).sort() : []);

/**
 * folder 內有 data（預先匯入的檔案）、state（執行中的狀態）、ready（上傳前的狀態）與 upload（要上傳的檔案）。
 * service 有 up({ data, state }) 與 down()；files 是 { library, upload }，路徑相對於 source。
 * library 是 "*" 時，使用 source 內 upload 以外的所有檔案，並保留相對路徑；列出檔案時只保留檔名。
 * maxCalls 是匯入時模型呼叫的上限，達到時停止服務。
 */
export function createEnvironment({ folder, uploadFolder = join(folder, 'upload'), source, files: wanted, port, baseUrl, service, log = console.log, interval = 5000, maxCalls = Infinity }) {
  // 8080 是使用者自己的服務，不能被這裡的指令停止或還原。
  if (String(port) === '8080') throw new Error('示範環境不能使用 8080');
  const [data, state, ready] = ['data', 'state', 'ready'].map((name) => join(folder, name));
  const everything = wanted.library === '*';
  const others = () => readdirSync(source, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => relative(source, join(entry.parentPath, entry.name))).filter((path) => !wanted.upload.includes(path)).sort();
  const files = everything ? { ...wanted, library: others() } : wanted;
  const placed = (path) => (everything ? path : basename(path));
  const library = files.library.map(placed);
  const uploads = files.upload.map((path) => basename(path));
  if (new Set([...library, ...uploads]).size !== library.length + uploads.length) throw new Error('檔案清單有重複的檔名');

  const api = async (path, body) => {
    const send = () => fetch(`${baseUrl}/api/${path}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    // 服務重新啟動後，fetch 可能重用已經中斷的連線。讀取可以安全地再試一次；POST 不重試，避免重複匯入。
    const response = await (body ? send() : send().catch(send));
    if (!response.ok) throw new Error(`/api/${path} 回傳 ${response.status}`);
    return response.json();
  };

  /** 只刪除與還原自己建立的資料夾。 */
  function claim() {
    if (existsSync(folder) && readdirSync(folder).length && !existsSync(join(folder, MARKER))) throw new Error(`${folder} 不是示範環境的資料夾，裡面已經有其他檔案`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, MARKER), '');
  }

  function copyFiles() {
    const missing = [...files.library, ...files.upload].filter((path) => !existsSync(join(source, path)));
    if (missing.length) throw new Error(`${source} 沒有這些檔案：${missing.join('、')}`);
    for (const [target, paths, name] of [[data, files.library, placed], [uploadFolder, files.upload, basename]]) {
      mkdirSync(target, { recursive: true });
      for (const path of paths) {
        mkdirSync(dirname(join(target, name(path))), { recursive: true });
        copyFileSync(join(source, path), join(target, name(path)));
      }
    }
    const known = new Set(library.map((name) => sha256(join(data, name))));
    const repeated = uploads.filter((name) => known.has(sha256(join(uploadFolder, name))));
    if (repeated.length) throw new Error(`要上傳的檔案和已經匯入的檔案內容相同：${repeated.join('、')}`);
  }

  function stop(reason) {
    service.down();
    throw new Error(`${reason}，已停止服務`);
  }

  async function importLibrary() {
    if (!library.length) return;
    if (!(await api('health')).models) throw new Error('服務沒有設定模型服務（LLM_BASE_URL），不能匯入');
    let job = await api('ingest', { path: '' });
    log(`匯入 ${library.length} 個檔案，會呼叫模型`);
    while (['queued', 'running'].includes(job.status)) {
      await sleep(interval);
      const next = await api(`jobs/${job.id}`);
      if (next.done !== job.done || next.failed !== job.failed) {
        const finished = (await api('sources')).filter((s) => ['indexed', 'partial', 'failed'].includes(s.status));
        // 舊版的服務不會記錄每個檔案的數字，之後也無法補上，所以在第一個檔案完成時就要發現。
        if (finished.some((s) => typeof s.import?.model_calls !== 'number')) stop('服務沒有記錄每個檔案的匯入資訊（source.import）');
        const calls = finished.reduce((sum, s) => sum + s.import.model_calls, 0);
        log(`完成 ${next.done} / ${library.length}，失敗 ${next.failed}，模型呼叫 ${calls} 次`);
        if (calls >= maxCalls) stop(`模型呼叫已達到上限 ${maxCalls} 次`);
      }
      job = next;
    }
    if (job.status !== 'finished' || job.failed) throw new Error(`匯入沒有全部成功：${job.status}，失敗 ${job.failed} 個。修正後再執行一次 start`);
  }

  /** 確認現在是上傳前的狀態：只有預先匯入的檔案、沒有問答，模型快取也和當時相同。 */
  async function check() {
    const [sources, runs] = await Promise.all([api('sources'), api('runs')]);
    const problems = [
      [sources.map((s) => s.path).sort().join() !== [...library].sort().join(), `服務中的檔案和清單不同：${sources.map((s) => s.path).join('、')}`],
      [sources.some((s) => !['indexed', 'partial'].includes(s.status)), '有檔案沒有匯入成功'],
      [runs.length > 0, `還有 ${runs.length} 次問答`],
      ...['model-cache', 'uploads'].map((name) => [listing(join(state, name)).join() !== listing(join(ready, name)).join(), `${name} 和上傳前不同`]),
      [uploads.some((name) => !existsSync(join(uploadFolder, name))), `${uploadFolder} 缺少要上傳的檔案`],
    ].filter(([found]) => found).map(([, text]) => text);
    if (problems.length) throw new Error(`環境不正確：${problems.join('；')}`);
    for (const { path, error } of sources.filter((s) => s.status === 'partial')) log(`只有部分內容：${path}：${error}`);
    log(`可以開始：${baseUrl}，已匯入 ${library.length} 個檔案，沒有問答紀錄`);
    log(`要上傳的 ${uploads.length} 個檔案在 ${uploadFolder}`);
  }

  async function reset() {
    if (!existsSync(join(folder, MARKER)) || !existsSync(ready)) throw new Error('還沒有準備好的環境，請先執行 start');
    service.down(); // 服務停止後才能更換資料庫
    rmSync(state, { recursive: true, force: true });
    cpSync(ready, state, { recursive: true, preserveTimestamps: true });
    service.up({ data, state });
    await check();
  }

  /** 第一次會複製檔案、匯入並保存狀態；之後只是啟動，不會清除使用者已經上傳的內容。 */
  async function start() {
    claim();
    if (existsSync(ready)) {
      service.up({ data, state });
      log(`服務已啟動：${baseUrl}。要回到上傳前的狀態請執行 reset`);
      return;
    }
    copyFiles();
    service.up({ data, state });
    await importLibrary();
    service.down();
    const saving = `${ready}.saving`; // 複製完成後才改名，中斷時不會留下不完整的狀態
    rmSync(saving, { recursive: true, force: true });
    cpSync(state, saving, { recursive: true, preserveTimestamps: true });
    renameSync(saving, ready);
    service.up({ data, state });
    await check();
  }

  return { start, reset, stop: () => service.down() };
}

/** 使用專案的 Makefile，金鑰由它傳給 container。 */
export function makeService(port) {
  const run = (...args) => {
    const { status } = spawnSync('make', ['--no-print-directory', '-C', ROOT, ...args, `PORT=${port}`], { stdio: 'inherit' });
    if (status !== 0) throw new Error(`make ${args[0]} 失敗`);
  };
  return { up: ({ data, state }) => run('up', `DATA_DIR=${data}`, `STATE_DIR=${state}`), down: () => run('down') };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { ENV_PORT = '8081', ENV_DIR, ENV_FILES, UPLOAD_DIR, SOURCE_DIR, MAX_CALLS } = process.env;
    if (!ENV_FILES || !SOURCE_DIR) throw new Error('請設定 ENV_FILES 與 SOURCE_DIR，或由 make 執行');
    const environment = createEnvironment({
      folder: resolve(ENV_DIR || join(ROOT, 'workspace/demo-environment')),
      uploadFolder: UPLOAD_DIR ? resolve(UPLOAD_DIR) : undefined,
      source: SOURCE_DIR, files: JSON.parse(readFileSync(ENV_FILES, 'utf8')),
      maxCalls: MAX_CALLS ? Number(MAX_CALLS) : undefined, port: ENV_PORT, baseUrl: `http://127.0.0.1:${ENV_PORT}`, service: makeService(ENV_PORT),
    });
    const action = process.argv[2];
    if (!['start', 'reset', 'stop'].includes(action)) throw new Error('用法：node environment.mjs start|reset|stop');
    await environment[action]();
  } catch (error) {
    console.error(`失敗：${error.message}`);
    process.exitCode = 1;
  }
}
