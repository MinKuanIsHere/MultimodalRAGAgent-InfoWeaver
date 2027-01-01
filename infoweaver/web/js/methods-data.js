// 方法的唯一一份資料：平台與 Demo 的 Methods 頁使用，README 的表格由測試核對。
// 修改套件、預設模型、格式或下面的數值時，tests/web/methods.test.mjs 會失敗，直到這裡也更新。

/** 說明中使用的數值，名稱後面是它們在程式中的位置。測試會從程式讀出相同的值。 */
export const VALUES = {
  pdfDpi: 150, pdfLittleText: 100, // offline/pdf.py
  modelSide: 1600, visionAtOnce: 8, // offline/vision.py
  frameRate: 5, frameMax: 120, frameMoving: 8, // offline/frames.py
  audioRate: 16000, audioChunk: 300, audioPassage: 45, // offline/audio.py
  unitLimit: 4000, unitTarget: 1500, // offline/text.py
  candidates: 50, submits: 5, readChars: 12000, // online/tools.py
  rrf: 60, excerpt: 300, // online/ranking.py
  hits: 8, // online/interface.py
  viewSide: 2000, // online/pictures.py
  agentMinutes: 20, // online/agent.py
  toolCalls: 30, uploadMb: 300, // core/config.py
};
const V = VALUES;
const number = (value) => value.toLocaleString('en-US');

/** 架構圖與逐步說明。uses 是使用的工具與模型。 */
export const FLOWS = [
  {
    id: 'offline', title: 'Offline', note: 'Once for each file, when it is imported',
    steps: [
      { name: 'Files', icon: 'files', text: 'Reads files from a data folder or an upload. The original is never changed. A file with the same content is not processed again.', input: 'PDF, Word, images, video, audio, email, calendar, text', output: 'One source per file, with its SHA-256', uses: 'FastAPI' },
      { name: 'Parse', icon: 'text', text: 'A parser for each format takes out the text, and makes pictures of PDF pages and video frames.', input: 'The original file', output: 'Text and tables in reading order, pictures, audio parts', uses: 'pypdfium2, python-docx, ffmpeg, Pillow' },
      { name: 'Describe', icon: 'view', text: 'Models write down what can only be seen or heard: pictures, video frames, scanned pages, pages with graphics, and speech.', input: 'Pictures and audio parts', output: 'Visible text, a description, a transcript with times', uses: 'Vision model, speech model' },
      { name: 'Split', icon: 'units', text: `Makes evidence units of about ${number(V.unitTarget)} characters, never more than ${number(V.unitLimit)}. Each unit keeps its page, time, region or heading, and how its text was made.`, input: 'Text, tables, descriptions, transcripts', output: 'Evidence units with an id and a place', uses: 'Own code' },
      { name: 'Index', icon: 'search', text: 'Stores every unit for keyword search, and its embedding for search by meaning.', input: 'Evidence units', output: 'A keyword index and one vector per unit', uses: 'Embedding model, SQLite FTS5, NumPy' },
    ],
  },
  {
    id: 'online', title: 'Online', note: 'For every question. The agent repeats search, read and view as often as it needs',
    steps: [
      { name: 'Question', icon: 'ask', text: 'Every question starts a new run. It is asked on this platform, or by another agent over MCP.', input: 'A question', output: 'A run with an id and call limits', uses: 'start' },
      { name: 'Search', icon: 'search', text: 'Looks for units by keyword and by meaning, and merges the two rankings.', input: 'Words or a sentence', output: `The best ${V.hits} units by default, as excerpts of up to ${V.excerpt} characters`, uses: 'search, embedding model' },
      { name: 'Read', icon: 'read', text: 'Gets the full text of a unit, and of its neighbours when asked.', input: 'A unit id', output: 'The full text with its place in the file', uses: 'read' },
      { name: 'View', icon: 'view', text: 'Shows the agent the stored picture of a page, image or video frame, or zooms in on a part of it.', input: 'A unit or picture id, and a region', output: 'The picture itself', uses: 'view, Pillow' },
      { name: 'Submit', icon: 'submit', text: 'The agent repeats search, read and view until it can answer. Then it hands in the answer with its citations.', input: 'An answer and unit ids', output: 'Accepted, or rejected with the reasons', uses: 'submit' },
      { name: 'Cited answer', icon: 'files', text: 'Each citation opens the original at the exact place. If the files are not enough, the answer says so.', input: 'An accepted answer', output: 'An answer with sources that can be opened', uses: 'This web page' },
    ],
  },
];

/**
 * Overview 的流程圖：只有流程與使用的模型，細節在上面的 FLOWS。
 * model 是 MODELS 的 setting，tool 是 TOOLS 的名稱。內建 agent 直接呼叫工具，只有外部 agent 經過 MCP（online/agent.py、online/mcp_server.py）。
 */
export const OVERVIEW = {
  offline: {
    title: 'Offline', note: 'by the platform, once per file',
    steps: [
      [{ name: 'Upload files', icon: 'upload' }],
      [{ name: 'Parse', icon: 'text' }],
      [{ name: 'Describe images', icon: 'view', model: 'vision_model' }, { name: 'Transcribe speech', icon: 'audio', model: 'asr_model' }],
      [{ name: 'Build the index', icon: 'table', model: 'embed_model' }],
    ],
  },
  store: 'Evidence database',
  online: {
    title: 'Online', note: 'for every question', question: 'Your question',
    agents: [
      { names: ['Built-in agent'], access: 'Calls the tools directly', model: 'agent_model' },
      { names: ['Codex', 'Claude Code', 'Hermes'], access: 'Connect over MCP', note: 'Each uses the model set in that agent' },
    ],
    steps: [
      { name: 'Search', tool: 'search', model: 'embed_model' },
      { name: 'Read', tool: 'read' },
      { name: 'View images', tool: 'view' },
      { name: 'Submit an answer with citations', tool: 'submit' },
    ],
    again: 'Search again if the evidence is not enough',
  },
  models: 'The model names are the defaults. Each can be changed with the variable below its name.',
};

/** 兩條流程之間共用的儲存。 */
export const STORE = [
  ['SQLite database', 'Sources, units, keyword index, vectors, runs and every recorded step'],
  ['Picture files', 'PDF pages, images and video frames'],
  ['Original files', 'Unchanged and read-only'],
];

/** 每一種格式的解析方式。suffixes 合起來必須和程式支援的格式相同。 */
export const FORMATS = [
  { name: 'PDF', suffixes: ['.pdf'], uses: ['pypdfium2', 'vision'], text: [
    'Takes the text layer with its headings, bookmarks and form fields.',
    `Makes a picture of every page at ${V.pdfDpi} DPI.`,
    `Scanned pages, and pages with fewer than ${V.pdfLittleText} characters and something else on them, are read by the vision model (OCR).`,
    'Pages with charts, drawings or pictures also get a description of them.'] },
  { name: 'Word', suffixes: ['.docx'], uses: ['python-docx', 'lxml', 'vision'], text: [
    'Takes headings, lists, tables, text boxes, headers, footers and notes.',
    'Embedded pictures are described by the vision model.',
    'A Word file does not store page numbers, so the place is the heading.'] },
  { name: 'Images', suffixes: ['.jpg', '.jpeg', '.png'], uses: ['Pillow', 'vision'], text: [
    `Keeps the picture at full size. The model gets a copy with a long side of at most ${number(V.modelSide)} pixels.`,
    'The vision model writes the visible text and a description.'] },
  { name: 'Video', suffixes: ['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi'], uses: ['ffmpeg', 'NumPy', 'Pillow', 'vision', 'asr'], text: [
    `Looks at ${V.frameRate} small frames per second and keeps a frame when new content has settled on screen.`,
    `Long moving shots give a frame every ${V.frameMoving} seconds. Repeated frames are dropped. A video keeps at most ${V.frameMax} frames.`,
    'Each kept frame is taken again at full size and described by the vision model.',
    'The sound track is transcribed in the same way as audio.'] },
  { name: 'Audio', suffixes: ['.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg', '.opus'], uses: ['ffmpeg', 'NumPy', 'asr'], text: [
    `Converts to mono at ${V.audioRate / 1000} kHz and cuts at quiet moments into parts of at most ${V.audioChunk / 60} minutes. Silent parts are skipped.`,
    `The speech model returns text with times. A unit covers about ${V.audioPassage} seconds and ends with a sentence.`] },
  { name: 'Email', suffixes: ['.eml'], uses: ['Python'], text: [
    'Takes the headers and the body. An HTML body becomes plain text.',
    'Attachments are listed by name. Their contents are not indexed.'] },
  { name: 'Calendar', suffixes: ['.ics'], uses: ['own'], text: [
    'Each event or other entry becomes its own text, with readable dates and the title as heading.'] },
  { name: 'Markdown', suffixes: ['.md'], uses: ['own'], text: [
    'Splits at headings. Tables and code blocks stay together.'] },
  { name: 'Plain text', suffixes: ['.txt'], uses: ['own'], text: [
    'Splits at empty lines. Reads UTF-8 and UTF-16.'] },
];

/** 格式使用的名稱如何顯示；沒有列出的就是套件名稱。 */
export const USES = { vision: 'Vision model', asr: 'Speech model', own: 'Own parser', Python: 'Python standard library' };

/** setting 是 config.py 的欄位，也是大寫的環境變數。api 是模型服務必須支援的呼叫。license 是公開權重的授權。 */
export const MODELS = [
  { role: 'Agent (LLM)', setting: 'agent_model', name: 'Kimi-K3', license: 'Kimi K3 License', api: 'Chat completions with tool calling and image input', text: 'The built-in agent: decides what to search, read and view, then writes the answer.' },
  { role: 'Vision (VLM)', setting: 'vision_model', name: 'gemma-4-26B-A4B-it', license: 'Apache-2.0', api: 'Chat completions with image input and a JSON schema', text: `OCR and descriptions of pages, pictures and video frames. At most ${V.visionAtOnce} calls at the same time.` },
  { role: 'Embedding', setting: 'embed_model', name: 'bge-m3', license: 'MIT', api: 'Embeddings', text: 'Vectors for evidence units and for search queries.' },
  { role: 'Speech (ASR)', setting: 'asr_model', name: 'Whisper-Large-V3-Turbo', license: 'MIT', api: 'Audio transcriptions with segment times', text: 'Transcripts with times for audio and video.' },
];
export const MODEL_NOTES = [
  'The models run on the model service you configure. It can be any OpenAI-compatible API that supports the calls listed here. Page pictures, video frames, audio, text and questions are sent to it.',
  'The names below are defaults. Each can be changed with its environment variable. To change the embedding model, start with a new STATE_DIR and import the files again.',
  'Other models can give different results. Our evaluation results apply only to the models listed here.',
];

/** 只用於評測，不在產品中。 */
export const JUDGE = { name: 'gpt-oss-120b', license: 'Apache-2.0', text: 'Used only in our evaluation, to compare finished answers with reference answers. It is not part of the product. The agent never sees its results or the reference answers.' };

export const SEARCH = [
  ['Keywords', 'SQLite FTS5 with the trigram tokenizer, ranked by BM25. Words that are too short for trigrams, such as two-character Chinese words, are found by scanning the text.'],
  ['Meaning', 'The query becomes a vector and is compared with every stored vector by cosine similarity, in NumPy. The search is exact, with no approximate index.'],
  ['Merging', `Reciprocal Rank Fusion with k = ${V.rrf}, over the best ${V.candidates} candidates of each ranking. Only the ranks count, so the two kinds of score do not have to be comparable.`],
  ['If embedding fails', 'Search continues with keywords only, and the agent is told.'],
];

export const TOOLS = [
  ['start', 'Begins a run for one question. Returns its id and the call limits. The built-in agent does not need it, because the platform starts the run.'],
  ['search', 'Finds units by keyword and by meaning. Returns excerpts, not evidence that can be cited.'],
  ['read', `Returns the full text of a unit, and its neighbours within ${number(V.readChars)} characters.`],
  ['view', `Returns the picture, or one region of it, with a long side of at most ${number(V.viewSide)} pixels.`],
  ['submit', 'Ends the run with the answer. Every citation is checked first.'],
];
export const TOOL_LIMITS = `A run has ${V.toolCalls} calls for search, read and view together, and ${V.submits} calls for submit. The built-in agent stops after ${V.agentMinutes} minutes.`;

export const ACCESS = [
  ['Built-in agent', 'A plain loop in Python: the model asks for a tool, the platform runs it and returns the result, until an answer is accepted. It uses no agent framework.'],
  ['MCP', 'The same five tools at /mcp, over HTTP. The server is called infoweaver. It keeps no state of its own, and pictures are returned as pictures.'],
  ['Skill', 'A SKILL.md file that tells an external agent how to answer: search, read, look, then submit. It holds no files or evidence, so the platform must be running.'],
  ['Citation check', 'Every cited id, in the list or inside the answer, must be a unit that read or view returned in this run. Otherwise the answer is rejected with the reason, and the agent can correct it. The check proves that the agent opened the source, not that the source supports the sentence.'],
];

/** pinned：版本固定在 pyproject.toml 或 Dockerfile；其他版本是在容器中看到的。via 是帶入它的套件。 */
export const PACKAGES = [
  { name: 'Python', version: '3.12', license: 'PSF-2.0', text: 'Runs the service. Also reads email and HTML.', pinned: true },
  { name: 'FastAPI', version: '0.170.4', license: 'MIT', text: 'HTTP API, uploads and live events.', pinned: true },
  { name: 'Starlette', version: '1.11.2', license: 'BSD-3-Clause', text: 'The web layer below FastAPI.', via: 'FastAPI' },
  { name: 'Uvicorn', version: '0.58.0', license: 'BSD-3-Clause', text: 'Web server.', pinned: true },
  { name: 'HTTPX', version: '0.29.0', license: 'BSD-3-Clause', text: 'Calls the model service.', pinned: true },
  { name: 'Pydantic', version: '2.14.4', license: 'MIT', text: 'Checks tool arguments and API data.', pinned: true },
  { name: 'NumPy', version: '2.6.0', license: 'BSD-3-Clause and others', text: 'Vector search, and choosing video frames and audio cuts.', pinned: true },
  { name: 'pypdfium2', version: '5.16.1', license: 'BSD-3-Clause, Apache-2.0', text: 'Text and page pictures of PDF files, with PDFium.', pinned: true },
  { name: 'Pillow', version: '13.0.0', license: 'MIT-CMU', text: 'Opens, turns, crops and resizes pictures.', pinned: true },
  { name: 'python-docx', version: '1.2.0', license: 'MIT', text: 'Reads Word files.', pinned: true },
  { name: 'lxml', version: '6.2.1', license: 'BSD-3-Clause', text: 'Reads the notes of Word files.', via: 'python-docx' },
  { name: 'mcp', version: '2.4.1', license: 'MIT', text: 'The MCP server.', pinned: true },
  { name: 'SQLite', version: '3.46.1', license: 'Public domain', text: 'Database and keyword index (FTS5).', via: 'Python' },
  { name: 'ffmpeg', version: '7.1.6', license: 'GPL (Debian build)', text: 'Decodes video and audio. Runs as a separate program.', via: 'Debian' },
];
export const PACKAGE_NOTE = 'Versions marked “from” are not fixed by this project. They came with the package named there when this page was written. This web page uses no library.';

export const LIMITS = [
  'No reranking model. The order comes only from the two merged rankings.',
  'Descriptions, OCR and transcripts are written by models and can be wrong. The original picture stays available, so the agent can look for itself.',
  'A video is known by its kept frames and its speech. Something that shows only briefly can be missed.',
  'Attachments of an email are not opened.',
  'Other file types, such as spreadsheets and slides, are not supported.',
  `An uploaded file can be at most ${V.uploadMb} MB by default.`,
];

/** 也是限制：說明沒有什麼，以及目前如何處理。 */
export const CONNECTIONS = [
  ['Between files', 'Nothing is stored. There are no links between files, no ontology and no knowledge graph.'],
  ['Inside one file', 'Each unit keeps its heading, page or time where the format has one, and its order in the file. That is how the agent can read the units before and after it.'],
  ['For one answer', 'The agent searches several times and combines what it finds in different files. It can miss a connection that it does not search for, and it starts again for every question.'],
];
