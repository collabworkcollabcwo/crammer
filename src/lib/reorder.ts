import { useRef, useState } from 'react';
import { createStore, useStore } from './store';

/** A saved order of ids; ids added to the app later are appended, removed ones dropped (unless `keep` says otherwise). */
export function orderStore(key: string, ids: string[], keep: (id: string) => boolean = () => false) {
  let saved: string[] = [];
  try {
    saved = JSON.parse(localStorage.getItem(key) || '[]');
  } catch {
    /* fall back to the default order */
  }
  const order = saved.filter((id) => ids.includes(id) || keep(id));
  // an id the app gained since the order was saved goes right after its neighbour in the default order
  ids.forEach((id, i) => {
    if (order.includes(id)) return;
    const prev = ids.slice(0, i).reverse().find((x) => order.includes(x));
    order.splice(prev ? order.indexOf(prev) + 1 : 0, 0, id);
  });
  const store = createStore({ order });
  store.subscribe(() => localStorage.setItem(key, JSON.stringify(store.get().order)));
  return store;
}

/**
 * Drag to reorder: press on an item and move it past its neighbours (in reading order, so it also
 * works when the row wraps). Items are found in `box` by their `data-<attr>` attribute. A press that
 * didn't move stays a normal click; a drag doesn't click.
 */
export function useReorder(store: ReturnType<typeof orderStore>, attr: string) {
  const order = useStore(store, (s) => s.order);
  const [dragging, setDragging] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const justDragged = useRef(false);

  const onDown = (id: string) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation(); // an item inside another reorderable row moves only itself
    if ((e.target as HTMLElement).closest('input, select')) return;
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved) {
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 6) return;
        moved = true;
        setDragging(id);
        document.body.classList.add('reordering');
      }
      const cur = store.get().order;
      const from = cur.indexOf(id);
      const els = [...(box.current?.querySelectorAll<HTMLElement>(`:scope > [data-${attr}]`) ?? [])];
      let to = from;
      els.forEach((el) => {
        const i = cur.indexOf(el.dataset[attr]!);
        if (i < 0) return;
        const r = el.getBoundingClientRect();
        const mid = r.left + r.width / 2;
        const after = ev.clientY > r.bottom || (ev.clientY >= r.top && ev.clientX > mid);
        const before = ev.clientY < r.top || (ev.clientY <= r.bottom && ev.clientX < mid);
        if (i > from && after) to = Math.max(to, i);
        if (i < from && before) to = Math.min(to, i);
      });
      if (to === from) return;
      const next = cur.filter((v) => v !== id);
      next.splice(to, 0, id);
      store.set({ order: next });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (!moved) return;
      setDragging(null);
      document.body.classList.remove('reordering');
      justDragged.current = true;
      setTimeout(() => (justDragged.current = false), 0);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  /** put on the item (or its wrapper) as onClickCapture: swallows the click that ends a drag */
  const swallowClick = (e: React.MouseEvent) => {
    if (!justDragged.current) return;
    e.stopPropagation();
    e.preventDefault();
  };

  return { order, dragging, box, onDown, swallowClick };
}
