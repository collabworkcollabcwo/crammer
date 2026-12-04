import { IconArrowBackUp, IconArrowsDiagonal, IconArrowsDiagonalMinimize2, IconChevronDown, IconMinus, IconRotate, IconX } from '@tabler/icons-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useStore } from '../lib/store';
import { openMenu } from '../components/ContextMenu';
import { buildMenu, closeWithUndo } from './menu';
import { focusWindow, getArea, isNatural, KIND_LABEL, minimizeWindow, minSize, resetWindow, updateWindow, windowFlash, type Win } from './workspace';

type Edge = 'e' | 's' | 'se' | 'w' | 'sw';

interface Props {
  win: Win;
  focused: boolean;
  code: string;
  title: ReactNode;
  toolbar?: ReactNode;
  children: ReactNode;
  /** the window moves when dragged from anywhere in it, not only its title bar (a press that doesn't move stays a click) */
  dragAnywhere?: boolean;
  /** ✕ tucks the window into the top bar instead of closing it */
  closeToBar?: boolean;
}

const SNAP = 10;

export function WindowFrame({ win, focused, code, title, toolbar, children, dragAnywhere, closeToBar }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  // its button was pressed while it was already open: glow for a moment
  const flash = useStore(windowFlash, (s) => (s.id === win.id ? s.n : 0));
  useEffect(() => {
    const el = ref.current;
    if (!flash || !el) return;
    el.classList.remove('flash');
    void el.offsetWidth; // restart the animation
    el.classList.add('flash');
    const t = setTimeout(() => el.classList.remove('flash'), 900);
    return () => clearTimeout(t);
  }, [flash]);

  /*
   * A window too narrow for its name, its controls and its buttons in one row gets a second row for the
   * controls (and a third if they still don't fit), so none of them is ever cut off or out of reach.
   */
  const titleRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [twoRows, setTwoRows] = useState(false);
  const measure = () => {
    const title = titleRef.current;
    const name = nameRef.current;
    const bar = barRef.current;
    if (!title || !name || !bar) return;
    const kids = [...bar.children] as HTMLElement[];
    if (!kids.length) return setTwoRows(false);
    const gap = (el: Element) => parseFloat(getComputedStyle(el).columnGap) || 0;
    // how wide the controls are side by side, whichever way they are laid out right now
    const barWidth = kids.reduce((a, k) => a + k.offsetWidth, 0) + gap(bar) * (kids.length - 1);
    const fixed = [...title.children].filter((c) => c !== name && c !== bar).reduce((a, c) => a + (c as HTMLElement).offsetWidth, 0);
    const pad = parseFloat(getComputedStyle(title).paddingLeft) + parseFloat(getComputedStyle(title).paddingRight);
    const need = fixed + name.scrollWidth + barWidth + gap(title) * (title.children.length - 1) + pad;
    // a little slack before going back to one row, so a price gaining a digit can't make it flip back and forth
    setTwoRows((cur) => need > title.clientWidth + (cur ? -14 : 0.5));
  };
  // the window's width, and what the title bar holds (another coin, a view with more buttons)
  const barKey = `${win.kind}|${win.props.coin ?? ''}|${win.props.tab ?? ''}|${win.props.interval ?? ''}`;
  useLayoutEffect(() => {
    measure();
    const title = titleRef.current;
    if (!title) return;
    const ro = new ResizeObserver(measure);
    ro.observe(title);
    // controls that appear, disappear or change their text
    let raf = 0;
    const mo = new MutationObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    if (barRef.current) mo.observe(barRef.current, { childList: true, subtree: true, characterData: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [barKey]);

  /** Drag/resize with live DOM updates; commit to the store on release. */
  const startGesture = (e: React.PointerEvent, mode: 'move' | Edge, fromBody = false) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (fromBody) {
      // text fields keep their own mouse, and so does a scrollbar
      if (target.closest('input, select, textarea, [contenteditable]')) return;
      if (target.scrollHeight > target.clientHeight && e.nativeEvent.offsetX >= target.clientWidth) return;
    } else {
      if (mode === 'move' && target.closest('button, input, select')) return;
      e.preventDefault();
    }
    focusWindow(win.id);
    if (win.max) {
      if (mode !== 'move') return;
    }
    const el = ref.current!;
    const area = getArea();
    const start = { px: e.clientX, py: e.clientY, x: win.x, y: win.y, w: win.w, h: win.h };
    const [mw, mh] = minSize(win.kind);
    let g = { x: win.x, y: win.y, w: win.w, h: win.h };
    let restored = false;
    // dragged up onto the top bar → it goes there, minimized
    const wsTop = el.parentElement!.getBoundingClientRect().top;
    let toDock = false;
    const setDock = (on: boolean) => {
      if (on === toDock) return;
      toDock = on;
      document.body.classList.toggle('dock-target', on);
      el.classList.toggle('to-dock', on);
    };

    // from the title bar it moves at once; from inside the window only once the mouse really moves
    let started = !fromBody;
    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (Math.abs(ev.clientX - start.px) + Math.abs(ev.clientY - start.py) < 6) return;
        started = true;
        document.body.classList.add('dragging');
        window.getSelection()?.removeAllRanges();
      }
      if (mode === 'move') setDock(ev.clientY < wsTop);
      if (mode === 'move' && win.max && !restored) {
        if (Math.abs(ev.clientX - start.px) + Math.abs(ev.clientY - start.py) < 6) return;
        // un-maximize on drag, keeping the cursor over the middle of the title bar
        restored = true;
        const parent = el.parentElement!.getBoundingClientRect();
        start.x = Math.max(0, Math.min(area.w - win.w, ev.clientX - parent.left - win.w / 2));
        start.y = 0;
        start.px = ev.clientX;
        start.py = ev.clientY;
        el.classList.remove('max');
      }
      const dx = ev.clientX - start.px;
      const dy = ev.clientY - start.py;
      if (mode === 'move') {
        let x = Math.max(0, Math.min(area.w - start.w, start.x + dx));
        let y = Math.max(0, Math.min(area.h - 28, start.y + dy));
        if (x < SNAP) x = 0;
        if (y < SNAP) y = 0;
        if (Math.abs(x + start.w - area.w) < SNAP) x = area.w - start.w;
        if (Math.abs(y + start.h - area.h) < SNAP) y = area.h - start.h;
        g = { ...g, x, y, w: start.w, h: start.h };
      } else {
        let { x, w, h } = start;
        if (mode.includes('e')) w = Math.max(mw, Math.min(area.w - start.x, start.w + dx));
        if (mode.includes('s')) h = Math.max(mh, Math.min(area.h - start.y, start.h + dy));
        if (mode.includes('w')) {
          const nx = Math.max(0, Math.min(start.x + start.w - mw, start.x + dx));
          w = start.w + (start.x - nx);
          x = nx;
        }
        if (Math.abs(x + w - area.w) < SNAP) w = area.w - x;
        if (Math.abs(start.y + h - area.h) < SNAP) h = area.h - start.y;
        g = { x, y: start.y, w, h };
      }
      el.style.left = `${g.x}px`;
      el.style.top = `${g.y}px`;
      el.style.width = `${g.w}px`;
      el.style.height = `${g.h}px`;
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.classList.remove('dragging');
      if (!started) return; // just a click
      if (fromBody) {
        // the release mustn't also click the row it ended on
        const stop = (ce: MouseEvent) => {
          ce.stopPropagation();
          ce.preventDefault();
        };
        window.addEventListener('click', stop, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
      }
      if (toDock) {
        setDock(false); // it keeps its old place and size for when it comes back
        minimizeWindow(win.id);
        return;
      }
      if (win.max && !restored) return;
      updateWindow(win.id, { ...g, max: false });
    };
    if (started) document.body.classList.add('dragging');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const style = win.max ? { zIndex: win.z } : { left: win.x, top: win.y, width: win.w, height: win.h, zIndex: win.z };
  // reset works like a switch: on a window that is still as the reset left it, it goes back
  const canGoBack = !!win.stash && isNatural(win);

  return (
    <div ref={ref} data-win={win.id} className={`win ${focused ? 'focused' : ''} ${win.max ? 'max' : ''}`} style={style} onPointerDown={() => focusWindow(win.id)}>
      <div ref={titleRef} className={`win-title ${twoRows ? 'two-rows' : ''}`} onPointerDown={(e) => startGesture(e, 'move')} onDoubleClick={() => updateWindow(win.id, { max: !win.max })}>
        <button
          className="win-code"
          title={`${KIND_LABEL[win.kind]} — click (or right-click the window) to duplicate it, copy it, or change it into another window`}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            openMenu(r.left, r.bottom + 2, buildMenu(undefined, win.id));
          }}
        >
          {code}
          <IconChevronDown size={11} stroke={2.5} />
        </button>
        <span ref={nameRef} className="win-name">
          {title}
        </span>
        <div ref={barRef} className="win-toolbar">
          {toolbar}
        </div>
        <button
          className={`win-btn reset ${canGoBack ? 'on' : ''}`}
          title={canGoBack ? 'Back to how this window was before the reset' : 'Reset this window: default place, size and settings (click again to go back)'}
          onClick={() => resetWindow(win.id)}
        >
          {canGoBack ? <IconArrowBackUp size={14} stroke={1.75} /> : <IconRotate size={14} stroke={1.75} />}
        </button>
        <button className="win-btn" title="Tuck it into the top bar (or drag the title bar up onto it)" onClick={() => minimizeWindow(win.id)}>
          <IconMinus size={14} stroke={1.75} />
        </button>
        <button className="win-btn" title={win.max ? 'Back to its own size (double-click the title bar)' : 'Fill the screen (double-click the title bar)'} onClick={() => updateWindow(win.id, { max: !win.max })}>
          {win.max ? <IconArrowsDiagonalMinimize2 size={14} stroke={1.75} /> : <IconArrowsDiagonal size={14} stroke={1.75} />}
        </button>
        <button
          className="win-btn close"
          title={closeToBar ? 'Tuck it into the top bar (click it there to bring it back)' : 'Close (undo brings it back)'}
          onClick={() => (closeToBar ? minimizeWindow(win.id) : closeWithUndo(win.id))}
        >
          <IconX size={14} stroke={1.75} />
        </button>
      </div>
      <div className={`win-body ${dragAnywhere ? 'drag-anywhere' : ''}`} onPointerDown={dragAnywhere ? (e) => startGesture(e, 'move', true) : undefined}>
        {children}
      </div>
      {!win.max && (
        <>
          <div className="rz rz-e" onPointerDown={(e) => startGesture(e, 'e')} />
          <div className="rz rz-w" onPointerDown={(e) => startGesture(e, 'w')} />
          <div className="rz rz-s" onPointerDown={(e) => startGesture(e, 's')} />
          <div className="rz rz-se" onPointerDown={(e) => startGesture(e, 'se')} />
          <div className="rz rz-sw" onPointerDown={(e) => startGesture(e, 'sw')} />
        </>
      )}
    </div>
  );
}
