// 右側面板：答案引用、步驟中的證據和 Sources 的檔案都在這裡開啟，不離開目前的頁面。
import { h, icon, replace } from './dom.js';
import { createEvidence } from './evidence.js';
import { bytes, family, fileName, locatorLabel, sourceIdOf } from './format.js';
import { failure, loading, notice, remembered, sourceChip } from './ui.js';
import { createViewer } from './viewer.js';

const FULL_WIDTH = '(max-width: 760px)';
const ROOMY = '(min-width: 1200px)';

/**
 * 回傳 { node, open, openUnit, close, isOpen }。links 是 createLinks() 的結果。
 * background：手機全寬時不能操作的元素。onClose 在使用者關閉時呼叫；
 * onMove({ sourceId, unitId, tab }) 在使用者從 Links 換到另一個檔案，或回到原本的檔案時呼叫。兩者用來更新網址。
 */
export function createPanel(data, links, { background = () => [], onClose, onMove } = {}) {
  const full = matchMedia(FULL_WIDTH);
  const title = h('h2', { id: 'panel-title' });
  const place = h('p', { class: 'place', 'aria-live': 'polite' });
  const body = h('div', { class: 'panel-body' });
  const closeButton = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close source', onclick: () => dismiss() }, icon('close', false));
  const widthButton = h('button', { type: 'button', class: 'btn widen', onclick: () => chooseWidth() }, icon('widen'), h('span'));
  const backLabel = h('span');
  const backButton = h('button', { type: 'button', class: 'link back', hidden: true, onclick: () => back() }, icon('left'), backLabel);
  const node = h('aside', { class: 'panel', 'aria-labelledby': 'panel-title', inert: true },
    h('header', {}, h('div', {}, backButton, title, place), widthButton, closeButton), body);
  let opener = null;
  let wanted = null; // 要顯示的檔案：{ sourceId, unitId, tab }，可能還在讀取
  let shown = null; // { source, evidence, reveal, stop }
  let trail = []; // 從 Links 一路開過來的檔案：{ sourceId, name, unitId, tab }
  let request = 0;

  const isOpen = () => node.classList.contains('on');
  const cover = () => { for (const item of background()) item.inert = isOpen() && full.matches; };
  full.addEventListener('change', cover);

  // 加寬後，原始內容和轉換後的內容左右並排。寬度同時決定內容區讓出的空間，所以設在最外層。
  // 預設是寬的；視窗不夠寬時會蓋住幾乎整個頁面，所以維持窄的。只有使用者按過按鈕才記住選擇。
  // 舊的 infoweaver-panel 在載入時就會寫入，不代表使用者的選擇，所以不沿用。
  const saved = remembered('infoweaver-panel-width');
  const roomy = matchMedia(ROOMY);
  let chosen = saved.read();
  let wide;
  function setWide(value) {
    wide = value;
    document.documentElement.classList.toggle('wide-panel', wide);
    widthButton.lastChild.textContent = wide ? 'Narrow' : 'Widen';
    widthButton.setAttribute('aria-label', wide ? 'Narrow panel' : 'Widen panel to compare side by side');
  }
  const applyWidth = () => setWide(chosen ? chosen === 'wide' : roomy.matches);
  function chooseWidth() {
    chosen = wide ? 'narrow' : 'wide';
    saved.write(chosen);
    applyWidth();
  }
  roomy.addEventListener('change', applyWidth);
  applyWidth();

  function render(source, units, { unitId, tab }) {
    const unit = units.find((u) => u.id === unitId);
    const viewer = createViewer(data, source, units, { onSelect: (picked) => { evidence.select(picked); show(picked); } });
    const show = (picked) => {
      place.textContent = locatorLabel(picked.locator);
      viewer.show(picked);
    };
    const evidence = createEvidence(data, source, units, { onSelect: show, links, onOpen: follow });
    const reveal = ({ unitId: id, tab: view }) => {
      const picked = units.find((u) => u.id === id);
      const same = picked === evidence.selected;
      evidence.reveal({ unit: picked, tab: view });
      if (picked && !(same && view)) show(picked); // 再次開啟同一個單元時，原始內容也回到它的位置
    };

    title.textContent = fileName(source.path);
    place.textContent = '';
    replace(body, h('p', { class: 'facts' }, sourceChip(source.status), h('span', {}, family(source.media_type).label),
      h('span', {}, bytes(source.size)), source.parser && h('span', {}, `Parser: ${source.parser}`)),
    source.error && notice(source.status === 'failed' ? 'red' : 'orange', h('p', {}, source.error),
      source.status === 'failed' && units.length > 0 && h('p', {}, 'The evidence below is from the last successful import.')),
    unitId && !unit && notice('orange', 'This evidence unit no longer exists. The file may have been imported again.'),
    h('div', { class: 'split' }, viewer.node, evidence.node));
    reveal({ unitId, tab });
    if (!unit) viewer.show(units[0]);
    return { source, evidence, reveal, stop: evidence.stop };
  }

  function showTrail() {
    const last = trail.at(-1);
    backButton.hidden = !last;
    backLabel.textContent = last ? `Back to ${last.name}` : '';
  }

  /** 顯示 wanted 的檔案。focus 在換掉的內容裡時，之後移到 target()。 */
  async function load(target) {
    const { sourceId } = wanted;
    const mine = ++request;
    const inside = body.contains(document.activeElement) || document.activeElement === backButton;
    shown?.stop();
    shown = null;
    showTrail();
    title.textContent = 'Source';
    place.textContent = '';
    replace(body, loading());
    if (inside) closeButton.focus({ preventScroll: true });
    try {
      const [source, units] = await Promise.all([data.getSource(sourceId), data.listUnits(sourceId)]);
      if (mine !== request) return;
      shown = render(source, units, wanted);
      if (target && document.activeElement === closeButton) target()?.focus({ preventScroll: true });
    } catch (error) {
      if (mine === request) replace(body, failure(error, () => load(target)));
    }
  }

  /** 從 Links 開啟另一個檔案，並記住原本的檔案。 */
  function follow(sourceId, unitId) {
    trail.push({ sourceId: shown.source.id, name: fileName(shown.source.path), unitId: shown.evidence.selected?.id, tab: 'links' });
    wanted = { sourceId, unitId };
    load(() => backButton);
    onMove?.(wanted);
  }
  function back() {
    const { sourceId, unitId, tab } = trail.pop();
    wanted = { sourceId, unitId, tab };
    load(() => body.querySelector('[data-view="links"]'));
    onMove?.(wanted);
  }

  /** 開啟一個檔案；有 unitId 時選取該單元，tab 是 links 時顯示 Links 分頁。關閉後 focus 回到 from。 */
  function open(sourceId, unitId, { from = document.activeElement, tab } = {}) {
    if (!node.contains(from)) opener = from;
    const first = !isOpen();
    node.inert = false;
    node.classList.add('on');
    cover();
    if (first) closeButton.focus({ preventScroll: true });
    if (wanted?.sourceId === sourceId) {
      if (!shown) Object.assign(wanted, unitId && { unitId }, tab && { tab });
      else if (unitId || tab) shown.reveal({ unitId, tab });
      return;
    }
    // 瀏覽器的上一頁也會回到原本的檔案；從別處開啟時，之前的路徑不再適用。
    const last = trail.at(-1);
    if (last?.sourceId === sourceId) {
      trail.pop();
      wanted = { sourceId, unitId: unitId ?? last.unitId, tab: tab ?? (unitId ? undefined : last.tab) };
    } else {
      trail = [];
      wanted = { sourceId, unitId, tab };
    }
    load();
  }

  function close() {
    if (!isOpen()) return;
    request += 1;
    const inside = node.contains(document.activeElement);
    node.classList.remove('on');
    node.inert = true;
    cover();
    // 停止還在播放的影片，並在滑出後才清除內容。
    for (const media of body.querySelectorAll('video, audio')) media.pause();
    shown?.stop();
    shown = null;
    wanted = null;
    trail = [];
    if (inside && opener?.isConnected) opener.focus({ preventScroll: true });
    else if (inside) document.querySelector('main')?.focus({ preventScroll: true });
    opener = null;
  }
  function dismiss() {
    close();
    onClose?.();
  }
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && isOpen()) dismiss(); });

  return { node, open, close, isOpen, openUnit: (unitId, from) => open(sourceIdOf(unitId), unitId, { from }) };
}
