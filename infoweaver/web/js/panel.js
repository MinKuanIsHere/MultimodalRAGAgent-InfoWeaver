// 右側面板：答案引用、步驟中的證據和 Sources 的檔案都在這裡開啟，不離開目前的頁面。
import { h, icon, replace } from './dom.js';
import { createEvidence } from './evidence.js';
import { bytes, family, fileName, locatorLabel, sourceIdOf } from './format.js';
import { failure, loading, notice, remembered, sourceChip } from './ui.js';
import { createViewer } from './viewer.js';

const FULL_WIDTH = '(max-width: 760px)';

/**
 * 回傳 { node, open, openUnit, close, isOpen }。
 * background：手機全寬時不能操作的元素。onClose 在使用者關閉時呼叫，用來更新網址。
 */
export function createPanel(data, { background = () => [], onClose } = {}) {
  const full = matchMedia(FULL_WIDTH);
  const title = h('h2', { id: 'panel-title' });
  const place = h('p', { class: 'place', 'aria-live': 'polite' });
  const body = h('div', { class: 'panel-body' });
  const closeButton = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close source', onclick: () => dismiss() }, icon('close', false));
  const widthButton = h('button', { type: 'button', class: 'btn widen', onclick: () => setWide(!wide) }, icon('widen'), h('span'));
  const node = h('aside', { class: 'panel', 'aria-labelledby': 'panel-title', inert: true },
    h('header', {}, h('div', {}, title, place), widthButton, closeButton), body);
  let opener = null;
  let shown = null; // { sourceId, select, stop }
  let request = 0;

  const isOpen = () => node.classList.contains('on');
  const cover = () => { for (const item of background()) item.inert = isOpen() && full.matches; };
  full.addEventListener('change', cover);

  // 加寬後，原始內容和轉換後的內容左右並排。寬度同時決定內容區讓出的空間，所以設在最外層。
  const saved = remembered('infoweaver-panel');
  let wide = saved.read() === 'wide';
  function setWide(value) {
    wide = value;
    document.documentElement.classList.toggle('wide-panel', wide);
    widthButton.lastChild.textContent = wide ? 'Narrow' : 'Widen';
    widthButton.setAttribute('aria-label', wide ? 'Narrow panel' : 'Widen panel to compare side by side');
    saved.write(wide ? 'wide' : 'normal');
  }
  setWide(wide);

  function render(source, units, unitId) {
    const wanted = units.find((u) => u.id === unitId);
    const viewer = createViewer(data, source, units, { onSelect: (unit) => select(unit) });
    const show = (unit) => {
      place.textContent = locatorLabel(unit.locator);
      viewer.show(unit);
    };
    const evidence = createEvidence(data, source, units, { onSelect: show });
    const select = (unit) => { evidence.select(unit); show(unit); };

    title.textContent = fileName(source.path);
    place.textContent = '';
    replace(body, h('p', { class: 'facts' }, sourceChip(source.status), h('span', {}, family(source.media_type).label),
      h('span', {}, bytes(source.size)), source.parser && h('span', {}, `Parser: ${source.parser}`)),
    source.error && notice(source.status === 'failed' ? 'red' : 'orange', h('p', {}, source.error),
      source.status === 'failed' && units.length > 0 && h('p', {}, 'The evidence below is from the last successful import.')),
    unitId && !wanted && notice('orange', 'This evidence unit no longer exists. The file may have been imported again.'),
    h('div', { class: 'split' }, viewer.node, evidence.node));
    if (wanted) select(wanted);
    else viewer.show(units[0]);
    return { sourceId: source.id, stop: evidence.stop, select: (id) => { const unit = units.find((u) => u.id === id); if (unit) select(unit); } };
  }

  /** 開啟一個檔案；有 unitId 時選取該單元。關閉後 focus 回到 from。 */
  async function open(sourceId, unitId, from = document.activeElement) {
    if (!node.contains(from)) opener = from;
    const first = !isOpen();
    node.inert = false;
    node.classList.add('on');
    cover();
    if (first) closeButton.focus({ preventScroll: true });
    if (shown?.sourceId === sourceId) {
      if (unitId) shown.select(unitId);
      return;
    }
    const mine = ++request;
    shown?.stop();
    shown = null;
    title.textContent = 'Source';
    place.textContent = '';
    replace(body, loading());
    try {
      const [source, units] = await Promise.all([data.getSource(sourceId), data.listUnits(sourceId)]);
      if (mine === request) shown = render(source, units, unitId);
    } catch (error) {
      if (mine === request) replace(body, failure(error, () => open(sourceId, unitId, from)));
    }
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
    if (inside && opener?.isConnected) opener.focus({ preventScroll: true });
    else if (inside) document.querySelector('main')?.focus({ preventScroll: true });
    opener = null;
  }
  function dismiss() {
    close();
    onClose?.();
  }
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && isOpen()) dismiss(); });

  return { node, open, close, isOpen, openUnit: (unitId, from) => open(sourceIdOf(unitId), unitId, from) };
}
