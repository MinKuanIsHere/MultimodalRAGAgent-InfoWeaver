// Methods 頁、README 與程式一致：套件版本、預設模型、格式、工具或數值改變而說明沒有更新時會失敗。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  CONNECTIONS, FLOWS, FORMATS, JUDGE, LIMITS, MODELS, MODEL_NOTES, OVERVIEW, PACKAGES, TOOLS, TOOL_LIMITS, USES, VALUES,
} from '../../infoweaver/web/js/methods-data.js';
import { mentionsAny, neverNames, textOf } from '../../tools/demo/lib.mjs';
import { layoutProblems } from './browser.mjs';
import { scenario } from './scenario.mjs';

const ROOT = new URL('../../', import.meta.url).pathname;
const text = (path) => readFileSync(join(ROOT, path), 'utf8');
const config = text('infoweaver/core/config.py');
const V = VALUES;
/** 兩種語言的 README：標題、列出清單與版本的寫法，以及必須出現的說明。 */
const READMES = [
  {
    path: 'README.md', readme: text('README.md'), list: ', ', via: (name) => `(from ${name})`, judge: `\`${JUDGE.name}\` (${JUDGE.license})`,
    titles: { service: 'Model service', formats: 'File formats', models: 'Models', tools: 'Five tools', software: 'Software', limits: 'Limits', results: 'Latest test results' },
    timeout: (seconds) => `${seconds} by default`,
    parts: [`k = ${V.rrf}`, `best ${V.candidates} candidates`, `returns ${V.hits} units by default`, `${V.toolCalls} calls for search, read and view together, and ${V.submits} calls for submit`],
    notes: [/OpenAI-compatible API[\s\S]*results below apply only to the models listed here/, /only for evaluation and is not part of the product/],
    limits: /No links between files are stored, and there is no ontology and no knowledge graph[\s\S]*no reranking model/,
  },
  {
    path: 'README.zh-TW.md', readme: text('README.zh-TW.md'), list: '、', via: (name) => `（隨 ${name}）`, judge: `\`${JUDGE.name}\`（${JUDGE.license}）`,
    titles: { service: '模型服務', formats: '檔案格式', models: '模型', tools: '五個工具', software: '軟體', limits: '限制', results: '最新測試結果' },
    timeout: (seconds) => `預設 ${seconds}。`,
    parts: [`k = ${V.rrf}`, `各取 ${V.candidates} 個`, `預設回傳 ${V.hits} 個`, `合計 ${V.toolCalls} 次`, `\`submit\` ${V.submits} 次`, `${V.pdfDpi} DPI`, `最長 ${V.modelSide} px`, `每秒取樣 ${V.frameRate} 格`,
      `最多 ${V.frameMax} 格`, `${V.audioRate / 1000} kHz`, `最長 ${V.audioChunk / 60} 分鐘`, `${V.readChars.toLocaleString('en-US')} 字元`, `最長 ${V.viewSide.toLocaleString('en-US')} px`, `最多執行 ${V.agentMinutes} 分鐘`],
    notes: [/OpenAI-compatible API[\s\S]*測試結果只適用於這裡列出的模型/, /只用於評測，不在產品中/],
    limits: /沒有儲存檔案之間的 link，也沒有 ontology 或 knowledge graph[\s\S]*沒有 rerank 模型/,
  },
];

/** Python 的常數或欄位的預設值：「NAME = 1_000」、「name: int = 5」。 */
function constant(code, name) {
  const found = new RegExp(`^ *${name}(?:: [^=\\n]+)? = "?([^"\\s#]+)"?`, 'm').exec(code);
  assert.ok(found, `程式中找不到 ${name}`);
  return found[1].replaceAll('_', '');
}
/** README 中某個標題下的內容。 */
function section(readme, title) {
  const found = readme.split(new RegExp(`\\n#{2,3} ${title}\\n`))[1]?.split(/\n#{2,3} /)[0];
  assert.ok(found, `README 沒有「${title}」`);
  return found;
}
/** README 中某個標題下的表格：[[儲存格, ...], ...]，不含表頭。 */
function rows(readme, title) {
  return section(readme, title).split('\n').filter((line) => line.startsWith('|')).slice(2).map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim().replaceAll('`', '')));
}

test('說明中的每個數值都和程式相同', () => {
  const offline = (name) => text(`infoweaver/offline/${name}.py`);
  const online = (name) => text(`infoweaver/online/${name}.py`);
  const [pdf, vision, frames, audio] = ['pdf', 'vision', 'frames', 'audio'].map(offline);
  const [tools, ranking, agent] = ['tools', 'ranking', 'agent'].map(online);
  const expected = {
    pdfDpi: constant(pdf, 'DPI'), pdfLittleText: constant(pdf, 'LITTLE_TEXT'),
    modelSide: constant(vision, 'MODEL_SIDE'), visionAtOnce: constant(vision, 'CONCURRENCY'),
    frameRate: constant(frames, 'RATE'), frameMax: /return min\((\d+), /.exec(frames)[1], frameMoving: constant(frames, 'MOVING_EVERY'),
    audioRate: constant(audio, 'RATE'), audioChunk: constant(audio, 'CHUNK'), audioPassage: constant(audio, 'PASSAGE'),
    unitLimit: constant(offline('text'), 'LIMIT'), unitTarget: constant(offline('text'), 'TARGET'),
    candidates: constant(tools, 'POOL'), submits: constant(tools, 'MAX_SUBMITS'), readChars: constant(tools, 'READ_CHARS'),
    rrf: constant(ranking, 'RRF_K'), excerpt: constant(ranking, 'EXCERPT'),
    hits: /limit: Annotated\[int, [^\n]*\] = (\d+)/.exec(online('interface'))[1],
    viewSide: constant(online('pictures'), 'MAX_SIDE'),
    agentMinutes: Number(constant(agent, 'RUN_TIMEOUT')) / 60,
    toolCalls: constant(config, 'max_tool_calls'), uploadMb: constant(config, 'max_upload_mb'),
  };
  assert.deepEqual(VALUES, Object.fromEntries(Object.entries(expected).map(([key, value]) => [key, Number(value)])));
});

test('預設模型和 config.py 相同，每個用途都有列出；judge 不在產品中', () => {
  for (const { setting, name } of MODELS) assert.equal(name, /"([^"]+)"/.exec(new RegExp(`^ *${setting}: str = .*$`, 'm').exec(config)[0])[1], setting);
  const settings = [...config.matchAll(/^ +(\w+_model): str/gm)].map(([, name]) => name);
  assert.deepEqual(settings.sort(), MODELS.map((m) => m.setting).sort());
  // 變數名稱與預設值也和 settings.example 相同；README 的表格列出模型服務的每一個設定。
  const example = Object.fromEntries([...text('settings.example').matchAll(/^([A-Z_]+)=(.*)$/gm)].map(([, name, value]) => [name, value]));
  for (const { setting, name } of MODELS) assert.equal(example[setting.toUpperCase()], name);
  assert.equal(Number(example.MODEL_TIMEOUT), Number(/timeout: float = field\(default=(\d+)/.exec(config)[1]));
  for (const { readme, titles, timeout } of READMES) {
    const listed = rows(readme, titles.service).map(([name]) => name);
    assert.deepEqual(listed, ['LLM_BASE_URL', 'LLM_API_KEY', ...MODELS.map((m) => m.setting.toUpperCase()), 'MODEL_TIMEOUT']);
    assert.deepEqual(listed.filter((name) => !(name in example)), []);
    assert.ok(section(readme, titles.service).includes(timeout(example.MODEL_TIMEOUT)));
  }
  const product = readdirSync(join(ROOT, 'infoweaver'), { recursive: true }).filter((name) => name.endsWith('.py')).map((name) => [name, text(`infoweaver/${name}`)]);
  for (const [name, code] of product) {
    assert.equal(code.includes(JUDGE.name), false, `${name} 使用了 judge 模型`);
    for (const [call] of code.matchAll(/models\.chat\([\s\S]*?\n/g)) assert.match(call, /model=/, `${name}：${call}`);
  }
  assert.ok(text('eval/README.md').includes(JUDGE.name));
  assert.match(JUDGE.text, /only in our evaluation[\s\S]*not part of the product/);
});

test('每個模型需要的 API 和程式的呼叫相同；說明不綁定特定的服務，並註明成績適用的模型', () => {
  const client = text('infoweaver/core/llm.py');
  const agent = text('infoweaver/online/agent.py');
  // 用途 → 名稱、說明中的呼叫，以及程式中的證據。
  const calls = {
    agent_model: ['Chat completions with tool calling and image input', [client, /"\/chat\/completions"/], [agent, /model=self\._core\.settings\.agent_model,[\s\S]*?tools=/], [agent, /"image_url"/]],
    vision_model: ['Chat completions with image input and a JSON schema', [client, /"image_url"[\s\S]*?settings\.vision_model/], [text('infoweaver/offline/vision.py'), /"type": "json_schema"[\s\S]*response_format=_FORMAT/]],
    embed_model: ['Embeddings', [client, /settings\.embed_model[\s\S]*?"\/embeddings"/]],
    asr_model: ['Audio transcriptions with segment times', [client, /settings\.asr_model[\s\S]*?"segments"[\s\S]*?"\/audio\/transcriptions"[\s\S]*?"verbose_json"/]],
  };
  assert.deepEqual(MODELS.map((m) => [m.setting, m.api]), Object.entries(calls).map(([setting, [api]]) => [setting, api]));
  for (const [setting, [, ...evidence]] of Object.entries(calls)) for (const [code, pattern] of evidence) assert.match(code, pattern, setting);
  assert.equal(client.match(/self\._call\("/g).length, 3, '有新的 API 呼叫，需要列入說明');

  assert.match(MODEL_NOTES.join(' '), /model service you configure[\s\S]*any OpenAI-compatible API[\s\S]*defaults[\s\S]*environment variable[\s\S]*apply only to the models listed here/);
  for (const { readme, notes } of READMES) for (const note of notes) assert.match(readme, note);
  const pages = ['infoweaver/web', 'tools/demo'].flatMap((folder) => readdirSync(join(ROOT, folder), { recursive: true }).filter((name) => /\.(js|mjs|html|css|md|json)$/.test(name)).map((name) => `${folder}/${name}`));
  // 產生的公開版包含 base64 的圖片，只檢查文字。
  const { everywhere } = neverNames();
  for (const path of [...pages, ...READMES.map((r) => r.path)]) assert.equal(mentionsAny(path.endsWith('.html') ? textOf(text(path)) : text(path), everywhere), false, path);
});

test('Overview 的流程圖使用相同的模型與工具；只有外部 agent 經過 MCP', () => {
  const steps = [...OVERVIEW.offline.steps.flat(), ...OVERVIEW.online.steps, ...OVERVIEW.online.agents];
  const used = steps.flatMap((s) => s.model ?? []);
  assert.deepEqual([...new Set(used)].sort(), MODELS.map((m) => m.setting).sort());
  assert.deepEqual(['start', ...OVERVIEW.online.steps.map((s) => s.tool)], TOOLS.map(([name]) => name));
  // 內建 agent 直接呼叫工具，沒有使用 MCP 的連線。
  const agent = text('infoweaver/online/agent.py');
  assert.match(agent, /self\._tools\.dispatch\(/);
  assert.doesNotMatch(agent, /\bmcp\b/i);
  assert.match(text('infoweaver/online/mcp_server.py'), /tools\.dispatch\(/);
  const [builtin, others] = OVERVIEW.online.agents;
  assert.deepEqual([builtin.access, builtin.model, others.access, others.model], ['Calls the tools directly', 'agent_model', 'Connect over MCP', undefined]);
});

test('格式和程式支援的副檔名相同，使用的工具都有說明', () => {
  const parsers = /self\._parsers[\s\S]*?self\.suffixes/.exec(text('infoweaver/offline/ingest.py'))[0];
  const supported = [...parsers.matchAll(/"(\.\w+)"/g)].map(([, suffix]) => suffix);
  assert.deepEqual(FORMATS.flatMap((f) => f.suffixes).sort(), supported.sort());
  const names = new Set([...PACKAGES.map((p) => p.name), ...Object.keys(USES)]);
  for (const { name, uses } of FORMATS) assert.deepEqual(uses.filter((use) => !names.has(use)), [], name);
});

test('套件的名稱與版本和 pyproject.toml、Dockerfile 相同，程式使用的套件都有列出', () => {
  const project = text('pyproject.toml');
  const pinned = [...project.split('[dependency-groups]')[0].matchAll(/"([\w-]+)==([\d.]+)"/g)].map(([, name, version]) => `${name} ${version}`);
  const listed = PACKAGES.filter((p) => p.pinned && p.name !== 'Python').map((p) => `${p.name.toLowerCase()} ${p.version}`);
  assert.deepEqual(listed.sort(), pinned.sort());
  const python = PACKAGES.find((p) => p.name === 'Python').version;
  assert.ok(text('Dockerfile').includes(`FROM python:${python}-slim@`) && project.includes(`requires-python = ">=${python},`));
  // 由 apt 安裝的程式。
  const installed = /apt-get install -y --no-install-recommends ([^\\\n]+)/.exec(text('Dockerfile'))[1].trim().split(/\s+/);
  assert.deepEqual(installed, PACKAGES.filter((p) => p.via === 'Debian').map((p) => p.name));
  for (const { name, license, via, pinned: fixed } of PACKAGES) assert.ok(license && Boolean(via) !== Boolean(fixed), name);

  const imports = { PIL: 'Pillow', docx: 'python-docx', sqlite3: 'SQLite' };
  const known = new Set(PACKAGES.map((p) => p.name.toLowerCase()));
  // 標準函式庫的名稱直接列出，測試不需要 Python。
  const standard = new Set(('asyncio base64 collections concurrent contextlib copy ctypes dataclasses datetime email hashlib html io itertools json logging mimetypes '
    + 'multiprocessing os pathlib posixpath random re secrets struct subprocess sys tempfile threading time types typing unicodedata zlib').split(' '));
  for (const file of readdirSync(join(ROOT, 'infoweaver'), { recursive: true }).filter((name) => name.endsWith('.py'))) {
    for (const [, module] of text(`infoweaver/${file}`).matchAll(/^ *(?:from|import) ([A-Za-z]\w*)(?=[\w.]* import |[\w.]*(?: as \w+)?$)/gm)) {
      const name = imports[module] ?? module;
      assert.ok(standard.has(module) || known.has(name.toLowerCase()), `${file} 使用了沒有列出的 ${module}`);
    }
  }
});

test('工具、搜尋與資料庫的說明和程式相同，沒有的功能只出現在限制', () => {
  const tools = /DESCRIPTIONS = \{([\s\S]*?)\n\}/.exec(text('infoweaver/online/tools.py'))[1];
  assert.deepEqual(TOOLS.map(([name]) => name), [...tools.matchAll(/^ {4}"(\w+)":/gm)].map(([, name]) => name));
  assert.match(TOOL_LIMITS, new RegExp(`${VALUES.toolCalls} calls for search, read and view together, and ${VALUES.submits} calls for submit`));
  const database = text('infoweaver/core/db.py') + text('infoweaver/core/store.py');
  assert.match(database, /fts5\(text, tokenize = 'trigram'\)[\s\S]*bm25\(/);
  const code = readdirSync(join(ROOT, 'infoweaver'), { recursive: true }).filter((name) => name.endsWith('.py')).map((name) => text(`infoweaver/${name}`)).join('\n');
  // 程式開始有這些功能時，限制必須更新。
  assert.doesNotMatch(code, /rerank|ontology|knowledge.?graph|networkx/i);
  assert.match(LIMITS.join(' '), /No reranking model/);
  assert.match(CONNECTIONS.flat().join(' '), /no links between files, no ontology and no knowledge graph[\s\S]*heading, page or time[\s\S]*searches several times and combines/);
  for (const { readme, titles, limits } of READMES) assert.match(section(readme, titles.limits), limits);
  assert.doesNotMatch(JSON.stringify([FLOWS, FORMATS, MODELS, TOOLS, PACKAGES]), /rerank|link|ontology|graph\b/i);
});

for (const { path, readme, titles, list, via, judge, parts } of READMES) {
  test(`${path} 的架構圖與表格和 Methods 頁相同`, () => {
    const graph = /```mermaid\n([\s\S]*?)```/.exec(readme)[1];
    for (const { title, steps } of FLOWS) {
      const names = steps.map(({ name }) => (name === 'Cited answer' ? 'CitedAnswer["Cited answer"]' : name));
      assert.ok(graph.includes(names.join(' --> ')), `${title} 的步驟不同`);
    }
    const uses = (names) => names.map((use) => USES[use] ?? use).join(list);
    const version = (p) => (p.via ? `${p.version}${list === ', ' ? ' ' : ''}${via(p.via)}` : p.version);
    assert.deepEqual(rows(readme, titles.formats).map(([name, suffixes, , used]) => [name, suffixes, used]), FORMATS.map((f) => [f.name, f.suffixes.join(' '), uses(f.uses)]));
    assert.deepEqual(rows(readme, titles.models).map(([role, name, , ...rest]) => [role, name, ...rest]), MODELS.map((m) => [m.role, m.name, m.api, m.setting.toUpperCase(), m.license]));
    assert.deepEqual(rows(readme, titles.tools).map(([name]) => name), TOOLS.map(([name]) => name));
    assert.deepEqual(rows(readme, titles.software).map((cells) => cells.slice(0, 3)), PACKAGES.map((p) => [p.name, version(p), p.license]));
    for (const part of [judge, ...parts]) assert.ok(readme.includes(part), `${path} 沒有「${part}」`);
  });
}

test('英文 README 的表格文字和 Methods 頁逐字相同；兩種語言的測試結果、指令與連結相同', () => {
  const [{ readme, titles }, other] = READMES;
  assert.deepEqual(rows(readme, titles.formats).map((cells) => cells[2]), FORMATS.map((f) => f.text.join(' ')));
  assert.deepEqual(rows(readme, titles.models).map((cells) => cells[2]), MODELS.map((m) => m.text));
  assert.deepEqual(rows(readme, titles.tools).map((cells) => cells[1]), TOOLS.map(([, said]) => said));
  assert.deepEqual(rows(readme, titles.software).map((cells) => cells[3]), PACKAGES.map((p) => p.text));
  const scores = (r) => rows(r.readme, r.titles.results).map(([, ...cells]) => cells.map((cell) => cell.match(/\d+/g).map(Number)));
  assert.deepEqual(scores(READMES[0]), scores(other));
  const commands = (r) => [...r.readme.matchAll(/```bash\n([\s\S]*?)```/g)].map(([, code]) => code.split('\n').map((line) => line.replace(/\s+# .*$/, '')).join('\n'));
  assert.deepEqual(commands(READMES[0]), commands(other));
  const links = (r) => [...r.readme.matchAll(/\]\(([^)#]+)\)/g)].map(([, link]) => link).filter((link) => !/^README/.test(link)).sort();
  assert.deepEqual(links(READMES[0]), links(other));
});

describe('Methods 頁', { concurrency: 4 }, () => {
  for (const [width, height] of [[1920, 1080], [1440, 844], [1024, 844], [390, 844]]) {
    test(`${width}px 顯示全部內容，沒有溢出、裁切或重疊，不呼叫新的 API`, () => scenario({}, async ({ page, go }) => {
      const calls = new Set();
      page.on('request', (request) => { const { pathname } = new URL(request.url()); if (pathname.startsWith('/api/')) calls.add(pathname); });
      await go('methods');
      await page.getByRole('heading', { name: 'Methods', exact: true }).waitFor();
      const shown = await page.locator('.methods').evaluate((node) => node.textContent);
      for (const part of [...FLOWS.flatMap((f) => f.steps.flatMap((s) => [s.name, s.text, s.input, s.output])), ...FORMATS.flatMap((f) => [f.name, f.suffixes.join(' '), ...f.text]),
        ...MODELS.flatMap((m) => [m.role, m.name, m.license, m.api, m.text]), ...MODEL_NOTES, ...PACKAGES.flatMap((p) => [p.name, p.version, p.license, p.text]), ...TOOLS.flat(), ...LIMITS, ...CONNECTIONS.flat(), 'How files are connected', JUDGE.text]) assert.ok(shown.includes(part), part);
      assert.match(await page.locator('.judge').innerText(), /Evaluation only/);
      await page.getByRole('navigation', { name: 'On this page' }).getByRole('button', { name: 'Software' }).click();
      assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Software');
      assert.deepEqual(await page.evaluate(layoutProblems), []);
      assert.deepEqual([...calls].sort(), ['/api/health', '/api/jobs', '/api/runs', '/api/sources']);
    }, { context: { viewport: { width, height }, reducedMotion: 'reduce' } }));
  }

  test('名稱顯示在標題、側欄與 Overview；側欄有 Methods', () => scenario({}, async ({ page, go }) => {
    const name = 'Multimodal RAG Agent (InfoWeaver)';
    await go('overview');
    await page.getByRole('heading', { level: 1, name, exact: true }).waitFor();
    assert.equal(await page.title(), `Overview · ${name}`);
    assert.equal(await page.locator('.brand').textContent(), name);
    assert.ok(await page.locator('.brand').evaluate((node) => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight + 1), '側欄的名稱沒有完整顯示');
    await page.locator('.side').getByRole('link', { name: 'Methods' }).click();
    await page.getByRole('heading', { name: 'Methods', exact: true }).waitFor();
    assert.equal(await page.title(), `Methods · ${name}`);
  }));
});
