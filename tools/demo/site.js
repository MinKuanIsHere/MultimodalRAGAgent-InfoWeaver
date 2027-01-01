// Demo 網站：平台的外框與頁面，資料換成紀錄的重播。
import { startApp } from '../../infoweaver/web/js/app.js';
import { h } from '../../infoweaver/web/js/dom.js';
import { about, correctRefusal, createBanner, createComposer, importArea, questionList } from './parts.js';
import { UPLOAD, createReplayData } from './replay-data.js';
import { skillPage } from './skill-page.js';
import { stepTitle } from './step-title.js';

// 每次都從相同的畫面開始，所以不使用上次記住的面板寬度與側欄。
for (const key of ['infoweaver-panel', 'infoweaver-sidebar']) try { localStorage.removeItem(key); } catch { /* 不允許儲存時沒有內容 */ }
if (location.hash) history.replaceState(null, '', location.pathname);

const load = (id) => JSON.parse(document.getElementById(id).textContent);
const bundle = load('iw-export');
const { story, meta, skill } = load('iw-story');
const watchers = new Set();
const notify = () => { for (const watcher of [...watchers]) watcher(); };
let app = null;
let refresh = null;

const data = createReplayData(bundle, {
  onChange() {
    notify();
    // 同一時間可能有很多事件，合併成一次更新。
    refresh ??= setTimeout(() => { refresh = null; app?.updates.poll(); });
  },
});

/** 各部分共用的狀態與動作。 */
const demo = {
  bundle,
  data,
  question: data.questions[0], // Ask 頁面選擇的問題
  viewing: null, // 正在看的問答
  watch(watcher) { watchers.add(watcher); return () => watchers.delete(watcher); },
  choose(run) {
    demo.question = run;
    notify();
  },
  /** 從頭開始重播。 */
  start(session, options) {
    session.start(options);
    if (session.key === UPLOAD) {
      app.uploads.reset();
      app.uploads.setLimits({ max_bytes: Infinity, suffixes: bundle.uploads.map(({ name }) => name.slice(name.lastIndexOf('.')).toLowerCase()) });
      app.uploads.add(bundle.uploads.map(({ name, size }) => ({ file: { name, size } })));
    } else if (demo.viewing === session.key) app.redraw(); // 完整的紀錄換成重播中的畫面
  },
  ask(run) {
    demo.start(data.session(run.id));
    app.navigate(`#/runs/${run.id}`);
  },
};

const banner = createBanner({ label: story.label, onReset: reset, onStart: demo.start, first: data.questions[0] });

async function reset() {
  data.reset();
  demo.question = data.questions[0];
  await app.restart();
  notify();
}

/** 控制列對應目前的頁面；離開的重播會暫停。 */
function onRoute({ name, id }) {
  demo.viewing = name === 'ask' ? id : null;
  const key = name === 'sources' ? UPLOAD : demo.viewing;
  data.show(key);
  banner.show(data.session(key));
  notify();
}

const TAGS = { playing: ['running', 'Playing'], paused: ['stalled', 'Paused'] };
const tag = ({ replay }) => replay && h('span', { class: `tag ${TAGS[replay][0]}` }, TAGS[replay][1]);

app = startApp(document.getElementById('app'), data, {
  pages: { skill: { title: 'Skill', render: skillPage(skill) } },
  sidebar: { ask: { label: 'Ask', iconName: 'ask' }, links: [{ name: 'skill', label: 'Skill', iconName: 'model', href: '#/skill' }], tag },
  banner: banner.node,
  composer: () => createComposer(demo),
  tick: 200,
  onRoute,
  parts: {
    about: () => about({ bundle, story, meta }),
    importArea: (page) => importArea(demo, page),
    askIntro: () => questionList(demo),
    ownReplay: true,
    repo: story.repo && { url: story.repo },
    runView: { stepTitle, refusalNote: correctRefusal(bundle.checks), ...(!meta.thinking && { idle: 'Waiting for the model' }) },
  },
});
document.documentElement.dataset.ready = String(Math.round(performance.now()));
