// script/dnd.js · 按住条号拖动换位置（同一场里、跨场都行），落点上方一道 .is-drop 线；Esc 取消；拖到边上自动滚。
// 键盘换位置是 Alt+↑/↓（keys.js、paper.js），这里只管鼠标和触屏。
// 拖着的时候分屏（V.screens）暂停：不吸、不翻，边上自动滚照旧；松手后它重排一次。


export function attachDnd(V, scrollEl) {
  let drag = null;   // { beatId, el, x0, y0, on, target: { sceneId, beforeId, mark, after } }

  function clearMark() {
    if (!drag || !drag.target || !drag.target.mark) return;
    const m = drag.target.mark;
    m.classList.remove('is-drop', 'is-drop-after');
  }

  function pickTarget(x, y) {
    const under = document.elementFromPoint(x, y);
    if (!under || !scrollEl.contains(under)) return null;
    const beat = under.closest('.sc-beat');
    if (beat && beat.dataset.bid) {
      const scene = beat.closest('.sc-scene');
      const r = beat.getBoundingClientRect();
      const before = y < r.top + r.height / 2;
      if (before) return { sceneId: scene.dataset.sid, beforeId: beat.dataset.bid, mark: beat, after: false };
      // 下半截：落在下一条前面；这一场没有下一条 → 落在这一场末尾
      let nx = beat.nextElementSibling;
      while (nx && !nx.classList.contains('sc-beat')) nx = nx.nextElementSibling;
      if (nx) return { sceneId: scene.dataset.sid, beforeId: nx.dataset.bid, mark: nx, after: false };
      return { sceneId: scene.dataset.sid, beforeId: null, mark: beat, after: true };
    }
    const scene = under.closest('.sc-scene');
    if (scene) {
      const first = scene.querySelector('.sc-beat');
      if (under.closest('.sc-scene__head') && first) return { sceneId: scene.dataset.sid, beforeId: first.dataset.bid, mark: first, after: false };
      const beats = scene.querySelectorAll('.sc-beat');
      const last = beats[beats.length - 1];
      if (!last) return { sceneId: scene.dataset.sid, beforeId: null, mark: scene.querySelector('.sc-scene__head'), after: true };
      // 两条之间的「＋ 在这里加一条」缝里
      const ins = under.closest('.sc-insert');
      if (ins) {
        let nx = ins.nextElementSibling;
        while (nx && !nx.classList.contains('sc-beat')) nx = nx.nextElementSibling;
        if (nx) return { sceneId: scene.dataset.sid, beforeId: nx.dataset.bid, mark: nx, after: false };
      }
      return { sceneId: scene.dataset.sid, beforeId: null, mark: last, after: true };
    }
    return null;
  }

  function setTarget(t) {
    if (drag.target && t && drag.target.mark === t.mark && drag.target.after === t.after) { drag.target = t; return; }
    clearMark();
    drag.target = t;
    if (!t || !t.mark) return;
    if (t.after) t.mark.classList.add('is-drop-after');   // 落在一场最后一条的后面：下沿一道线
    else t.mark.classList.add('is-drop');
  }

  let raf = 0;
  let lastY = 0;
  function autoScroll() {
    raf = 0;
    if (!drag || !drag.on) return;
    const r = scrollEl.getBoundingClientRect();
    const edge = 60;
    let dy = 0;
    if (lastY < r.top + edge + 40) dy = -Math.ceil((r.top + edge + 40 - lastY) / 4);
    else if (lastY > r.bottom - edge) dy = Math.ceil((lastY - (r.bottom - edge)) / 4);
    if (dy) {
      scrollEl.scrollTop += dy;
      raf = requestAnimationFrame(autoScroll);
    }
  }

  function onDown(e) {
    if (e.button !== 0) return;
    const no = e.target.closest && e.target.closest('.sc-beat__no[data-drag]');
    if (!no || V.readOnly) return;
    const beat = no.closest('.sc-beat');
    if (!beat) return;
    e.preventDefault();
    drag = { beatId: beat.dataset.bid, el: beat, x0: e.clientX, y0: e.clientY, on: false, target: null, pid: e.pointerId };
    try { no.setPointerCapture(e.pointerId); } catch { /* 没关系 */ }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onCancel);
    document.addEventListener('keydown', onKey, true);
  }

  function onMove(e) {
    if (!drag) return;
    lastY = e.clientY;
    if (!drag.on) {
      if (Math.abs(e.clientX - drag.x0) + Math.abs(e.clientY - drag.y0) < 5) return;
      drag.on = true;
      if (V.screens) V.screens.pause();
      V.paper.exitEdit({ silent: true });
      V.selbar.hide();
      drag.el.classList.add('is-dragging');
      document.body.style.cursor = 'grabbing';
    }
    const t = pickTarget(e.clientX, e.clientY);
    // 落回自己原来的位置 = 不挪
    if (t && (t.beforeId === drag.beatId || (t.mark === drag.el && t.after === false))) setTarget(null);
    else setTarget(t);
    if (!raf) raf = requestAnimationFrame(autoScroll);
  }

  function end() {
    clearMark();
    if (drag && drag.on && V.screens) V.screens.resume();
    if (drag && drag.el) drag.el.classList.remove('is-dragging');
    document.body.style.cursor = '';
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onCancel);
    document.removeEventListener('keydown', onKey, true);
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    drag = null;
  }

  function onUp() {
    if (!drag) return;
    const d = drag;
    const t = d.on ? d.target : null;
    end();
    if (!d.on) {
      // 只是点了一下条号：把焦点放到这一条上
      V.paper.focusBeat(d.beatId);
      return;
    }
    if (t) V.moveBeatBefore(d.beatId, t.sceneId, t.beforeId);
  }
  function onCancel() { end(); }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(); }
  }

  scrollEl.addEventListener('pointerdown', onDown);
  return {
    destroy() {
      end();
      scrollEl.removeEventListener('pointerdown', onDown);
    },
  };
}
