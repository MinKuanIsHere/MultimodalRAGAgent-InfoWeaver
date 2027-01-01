// 示範環境：用虛構的檔案與假的服務確認準備、還原與保護，不使用容器或模型。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { createEnvironment } from '../../tools/demo/environment.mjs';

const FILES = { library: ['a/guide.txt', 'b/photo.png'], upload: ['c/new.pdf'] };

/** 把狀態存在 state/db.json 的假服務；匯入會在 model-cache 留下檔案。 */
async function setup(run, { models = true, broken = false, record = { model_calls: 3 }, dropped = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'iw-env-'));
  const source = join(root, 'source');
  for (const path of [...FILES.library, ...FILES.upload]) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), path);
  }
  let mounted = null;
  const calls = [];
  const database = () => join(mounted.state, 'db.json');
  const read = () => JSON.parse(readFileSync(database(), 'utf8'));
  /** 匯入或上傳一個檔案。 */
  const add = (path) => {
    const db = read();
    db.sources.push({ path, status: 'indexed', import: record });
    writeFileSync(database(), JSON.stringify(db));
    mkdirSync(join(mounted.state, 'model-cache'), { recursive: true });
    writeFileSync(join(mounted.state, 'model-cache', path.replaceAll('/', '_')), '');
  };
  const service = {
    up: (folders) => {
      calls.push('up');
      mounted = folders;
      mkdirSync(folders.state, { recursive: true });
      if (!existsSync(database())) writeFileSync(database(), JSON.stringify({ sources: [], runs: [] }));
    },
    down: () => { calls.push('down'); mounted = null; },
  };
  const server = createServer((req, res) => {
    const path = req.url.replace('/api/', '');
    if (dropped.length && dropped[0] === path) { // 重新啟動後的第一次連線中斷
      dropped.shift();
      req.socket.destroy();
      return;
    }
    if (path === 'ingest') {
      calls.push('ingest');
      readdirSync(mounted.data, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
        .map((entry) => relative(mounted.data, join(entry.parentPath, entry.name))).forEach(add);
    }
    const job = { id: 'j1', status: 'finished', done: 2, failed: broken ? 1 : 0 };
    res.end(JSON.stringify({ health: { status: 'ok', models }, ingest: { ...job, status: 'queued', done: 0 }, 'jobs/j1': job, ...read() }[path]));
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  const folder = join(root, 'environment');
  const create = (options) => createEnvironment({
    folder, source, files: FILES, port: 8081, baseUrl: `http://127.0.0.1:${server.address().port}`, service, log: () => {}, interval: 1, ...options,
  });
  try {
    await run({ create, folder, source, calls, add, read });
  } finally {
    server.close();
    rmSync(root, { recursive: true });
  }
}

test('第一次啟動會匯入並保存；再次啟動不匯入，也保留已經上傳的內容', () => setup(async ({ create, folder, calls, add, read }) => {
  await create().start();
  assert.deepEqual(calls, ['up', 'ingest', 'down', 'up']);
  assert.deepEqual(read().sources.map((s) => s.path), ['guide.txt', 'photo.png']);
  assert.deepEqual(readdirSync(join(folder, 'upload')), ['new.pdf']);
  assert.deepEqual(readdirSync(join(folder, 'data')).sort(), ['guide.txt', 'photo.png'], '要上傳的檔案不在資料目錄');
  add('uploads/new.pdf');
  await create().start();
  assert.deepEqual(calls.slice(4), ['up']);
  assert.equal(read().sources.length, 3);
}));

test('讀取時連線中斷會再試一次；匯入的要求不會重送', async () => {
  await setup(async ({ create, calls }) => {
    await create().start();
    assert.equal(calls.filter((c) => c === 'ingest').length, 1);
  }, { dropped: ['health', 'runs'] });
  await setup(async ({ create, calls }) => {
    await assert.rejects(create().start(), /fetch failed/);
    assert.equal(calls.includes('ingest'), false);
  }, { dropped: ['ingest'] });
});

test('還原後沒有上傳的檔案與它的模型快取，可以重複執行', () => setup(async ({ create, folder, calls, add, read }) => {
  const environment = create();
  await environment.start();
  for (let i = 0; i < 2; i += 1) {
    add('uploads/new.pdf');
    calls.length = 0;
    await environment.reset();
    assert.deepEqual(calls, ['down', 'up'], '停止後才還原，而且不匯入');
    assert.equal(read().sources.length, 2);
    assert.deepEqual(readdirSync(join(folder, 'state/model-cache')).sort(), ['guide.txt', 'photo.png']);
  }
}));

test('整個資料夾：保留相對路徑，不包含要上傳的檔案', () => setup(async ({ create, folder, read }) => {
  await create({ files: { ...FILES, library: '*' } }).start();
  assert.deepEqual(read().sources.map((s) => s.path).sort(), ['a/guide.txt', 'b/photo.png']);
  assert.equal(readFileSync(join(folder, 'data/b/photo.png'), 'utf8'), 'b/photo.png');
  assert.deepEqual(readdirSync(join(folder, 'upload')), ['new.pdf']);
}));

test('服務沒有記錄匯入資訊，或模型呼叫達到上限時，停止服務而且不保存', async () => {
  const stopped = (options, pattern, environment = {}) => setup(async ({ create, folder, calls }) => {
    await assert.rejects(create(environment).start(), pattern);
    assert.equal(calls.at(-1), 'down');
    assert.equal(existsSync(join(folder, 'ready')), false);
  }, options);
  await stopped({ record: undefined }, /上限 6 次/, { maxCalls: 6 });
  await stopped({ record: null }, /source\.import/);
});

test('不使用 8080，不覆寫或刪除不是自己建立的資料夾', () => setup(async ({ create, folder, calls }) => {
  assert.throws(() => create({ port: 8080 }), /不能使用 8080/);
  await assert.rejects(create().reset(), /請先執行 start/);
  mkdirSync(join(folder, 'state'), { recursive: true });
  writeFileSync(join(folder, 'state/keep.txt'), 'x');
  await assert.rejects(create().start(), /不是示範環境的資料夾/);
  await assert.rejects(create().reset(), /請先執行 start/);
  assert.equal(readFileSync(join(folder, 'state/keep.txt'), 'utf8'), 'x');
  assert.deepEqual(calls, []);
}));

test('缺少檔案、內容重複、沒有設定模型服務或匯入失敗時停止，不保存狀態', async () => {
  await setup(async ({ create, folder, source }) => {
    await assert.rejects(create({ files: { ...FILES, upload: ['c/missing.pdf'] } }).start(), /沒有這些檔案：c\/missing.pdf/);
    writeFileSync(join(source, 'c/new.pdf'), 'a/guide.txt');
    await assert.rejects(create().start(), /內容相同：new.pdf/);
    assert.equal(existsSync(join(folder, 'ready')), false);
  });
  await setup(async ({ create, calls }) => {
    await assert.rejects(create().start(), /沒有設定模型服務（LLM_BASE_URL）/);
    assert.equal(calls.includes('ingest'), false);
  }, { models: false });
  await setup(async ({ create, folder }) => {
    await assert.rejects(create().start(), /失敗 1 個/);
    assert.equal(existsSync(join(folder, 'ready')), false);
  }, { broken: true });
});
