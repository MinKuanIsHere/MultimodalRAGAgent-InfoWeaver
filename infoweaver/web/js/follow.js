// 內容增加時自動捲到底部。只有使用者自己的操作會改變是否跟隨，內容增加不會。
const NEAR_END = 24;
const SETTLE = 1000; // 結束後，等答案與圖片排好才停止。

/**
 * scroller 是捲動區，content 是會變長的內容。start() 之後才會跟隨，end() 之後不再跟隨。
 * onChange({ active, following })：active 表示內容還會增加，這時才需要「回到最新」。
 */
export function createFollower(scroller, content, onChange) {
  let active = false;
  let following = false;
  let last = scroller.scrollTop;
  let touchY = 0;
  let settling;

  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const distance = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  const toEnd = (behavior) => scroller.scrollTo({ top: scroller.scrollHeight, behavior: calm.matches ? 'instant' : behavior });
  const set = (nowActive, nowFollowing) => {
    if (active === nowActive && following === nowFollowing) return;
    [active, following] = [nowActive, nowFollowing];
    onChange?.({ active, following });
  };
  /** 使用者往上捲：立即結束還在進行的平滑捲動，畫面才不會被拉回去。 */
  const leave = () => {
    if (!following || scroller.scrollTop <= 0) return;
    scroller.scrollTo({ top: scroller.scrollTop, behavior: 'instant' });
    last = scroller.scrollTop;
    set(active, false);
  };

  const onWheel = (event) => { if (event.deltaY < 0) leave(); };
  const onTouchStart = (event) => { touchY = event.touches[0].clientY; };
  const onTouchMove = (event) => {
    const { clientY } = event.touches[0];
    if (clientY > touchY) leave();
    touchY = clientY;
  };
  const onKey = (event) => {
    if (event.target.closest?.('input, textarea, select, .panel')) return;
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) leave();
  };
  /** 展開內容是為了閱讀，這時不能捲走。 */
  const onClick = (event) => { if (event.target.closest('summary, .expand')) leave(); };
  /** 拖曳捲軸和輔助工具沒有上面的事件，所以也看捲動的方向。內容變短時位置會往上，但仍在底部。 */
  const onScroll = () => {
    const top = scroller.scrollTop;
    if (top < last - 1 && distance() > NEAR_END) set(active, false);
    else if (active && top > last && distance() <= NEAR_END) set(true, true);
    last = top;
  };

  const listeners = [
    [scroller, 'wheel', onWheel], [scroller, 'touchstart', onTouchStart], [scroller, 'touchmove', onTouchMove],
    [scroller, 'scroll', onScroll], [content, 'click', onClick], [document, 'keydown', onKey],
  ];
  for (const [target, type, listener] of listeners) target.addEventListener(type, listener, { passive: true });
  // 新的步驟、圖片載入和展開的內容都會改變高度，也包含捲動區本身變矮。
  const observer = new ResizeObserver(() => { if (following) toEnd('smooth'); });
  observer.observe(content);
  observer.observe(scroller);

  return {
    /** 開始跟隨並捲到底部。 */
    start(behavior = 'smooth') {
      clearTimeout(settling);
      set(true, true);
      toEnd(behavior);
    },
    /** 內容不會再增加。 */
    end() {
      set(false, following);
      clearTimeout(settling);
      settling = setTimeout(() => set(active, active && following), SETTLE);
    },
    /** 使用者離開底部在看前面的內容；這時不能改變已經顯示的內容高度。 */
    reading: () => active && !following,
    stop() {
      clearTimeout(settling);
      observer.disconnect();
      for (const [target, type, listener] of listeners) target.removeEventListener(type, listener);
    },
  };
}
