import { useEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { tap } from './shared';

const HOLD_MS = 260;
const SLOP = 9;

/**
 * Hold a row, then drag it up or down to change the order (the phone's watchlist).
 *  - a finger has to rest on the row for a moment first, so a swipe still scrolls the list;
 *  - a mouse just drags;
 *  - the row follows the finger, the others make room, and letting go drops it there.
 * The rows are the elements inside `list` that carry `data-key`.
 * Returns a check that is true right after a drag, so the release isn't also taken as a tap on the row.
 */
export function useHoldReorder(list: RefObject<HTMLElement | null>, enabled: boolean, onMove: (key: string, to: number) => void): () => boolean {
  const draggedAt = useRef(0);
  const move = useRef(onMove);
  move.current = onMove;

  useEffect(() => {
    const el = list.current;
    if (!el || !enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let raf = 0;
    let row: HTMLElement | null = null;
    let active = false;
    let startX = 0;
    let startY = 0;
    let lastY = 0;
    let startScroll = 0;
    let rows: HTMLElement[] = [];
    /** each row's middle on screen when the drag began */
    let mids: number[] = [];
    let rowH = 0;
    let from = 0;
    let to = 0;

    const place = () => {
      if (!active || !row) return;
      // it follows the finger, but not past the first or the last coin
      const dy = Math.max(mids[0] - mids[from], Math.min(mids[mids.length - 1] - mids[from], lastY - startY + (el.scrollTop - startScroll)));
      row.style.transform = `translateY(${dy}px)`;
      // its new spot: the one whose resting place it is now closest to
      const mid = mids[from] + dy;
      let t = from;
      for (let i = 0; i < rows.length; i++) if (Math.abs(mid - mids[i]) < Math.abs(mid - mids[t])) t = i;
      to = t;
      rows.forEach((r, i) => {
        if (r === row) return;
        const shift = i >= to && i < from ? rowH : i <= to && i > from ? -rowH : 0;
        r.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };

    /** near the top or bottom edge the list scrolls by itself, faster the closer to the edge */
    const autoScroll = () => {
      if (!active) return;
      const box = el.getBoundingClientRect();
      const edge = 56;
      const v = lastY < box.top + edge ? -Math.ceil((box.top + edge - lastY) / 6) : lastY > box.bottom - edge ? Math.ceil((lastY - (box.bottom - edge)) / 6) : 0;
      if (v) {
        const before = el.scrollTop;
        el.scrollTop += v;
        if (el.scrollTop !== before) place();
      }
      raf = requestAnimationFrame(autoScroll);
    };

    const begin = () => {
      if (!row) return;
      rows = [...el.querySelectorAll<HTMLElement>('[data-key]')];
      from = to = rows.indexOf(row);
      if (from < 0 || rows.length < 2) return;
      const rects = rows.map((r) => r.getBoundingClientRect());
      mids = rects.map((r) => r.top + r.height / 2);
      rowH = rects[from].height;
      startScroll = el.scrollTop;
      active = true;
      el.classList.add('reordering');
      row.classList.add('lifted');
      tap();
      raf = requestAnimationFrame(autoScroll);
    };

    const finish = (commit: boolean) => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      const was = active;
      const r = row;
      active = false;
      row = null;
      if (!was || !r) return;
      draggedAt.current = Date.now();
      const key = r.dataset.key;
      // the new order is on screen before the rows are let go of, so nothing jumps back for a frame
      if (commit && key && to !== from) flushSync(() => move.current(key, to));
      el.classList.remove('reordering');
      r.classList.remove('lifted');
      rows.forEach((x) => (x.style.transform = ''));
      rows = [];
    };

    const rowOf = (target: EventTarget | null) => {
      const r = (target as HTMLElement | null)?.closest?.<HTMLElement>('[data-key]');
      return r && el.contains(r) ? r : null;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return finish(false);
      const r = rowOf(e.target);
      if (!r) return;
      row = r;
      startX = e.touches[0].clientX;
      startY = lastY = e.touches[0].clientY;
      clearTimeout(timer);
      timer = setTimeout(begin, HOLD_MS);
    };
    const onTouchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t || !row) return;
      if (!active) {
        // moved before the hold was over: that is a scroll, not a drag
        if (Math.abs(t.clientY - startY) > SLOP || Math.abs(t.clientX - startX) > SLOP) {
          clearTimeout(timer);
          row = null;
        }
        return;
      }
      e.preventDefault(); // the list must not scroll under the finger
      lastY = t.clientY;
      place();
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (active) e.preventDefault(); // no tap on the row it was dropped on
      finish(true);
    };
    const onTouchCancel = () => finish(false);
    // holding a finger down must not open the browser's own menu
    const onContext = (e: Event) => {
      if (row) e.preventDefault();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      const r = rowOf(e.target);
      if (!r) return;
      row = r;
      startY = lastY = e.clientY;
      const onMoveMouse = (ev: PointerEvent) => {
        if (!row) return;
        lastY = ev.clientY;
        if (!active) {
          if (Math.abs(ev.clientY - startY) < 6) return;
          begin();
        }
        place();
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMoveMouse);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        finish(true);
      };
      window.addEventListener('pointermove', onMoveMouse);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: false });
    el.addEventListener('touchcancel', onTouchCancel);
    el.addEventListener('contextmenu', onContext);
    el.addEventListener('pointerdown', onPointerDown);
    return () => {
      finish(false);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
      el.removeEventListener('contextmenu', onContext);
      el.removeEventListener('pointerdown', onPointerDown);
    };
  }, [list, enabled]);

  return () => Date.now() - draggedAt.current < 400;
}
