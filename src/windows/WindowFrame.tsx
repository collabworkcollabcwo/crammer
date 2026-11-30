import { useRef, type ReactNode } from 'react';
import { closeWindow, focusWindow, getArea, minSize, updateWindow, type Win } from './workspace';

type Edge = 'e' | 's' | 'se' | 'w' | 'sw';

interface Props {
  win: Win;
  focused: boolean;
  code: string;
  title: ReactNode;
  toolbar?: ReactNode;
  children: ReactNode;
}

const SNAP = 10;

export function WindowFrame({ win, focused, code, title, toolbar, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  /** Drag/resize with live DOM updates; commit to the store on release. */
  const startGesture = (e: React.PointerEvent, mode: 'move' | Edge) => {
    if (e.button !== 0) return;
    if (mode === 'move' && (e.target as HTMLElement).closest('button, input, select')) return;
    e.preventDefault();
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

    const onMove = (ev: PointerEvent) => {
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
      if (win.max && !restored) return;
      updateWindow(win.id, { ...g, max: false });
    };
    document.body.classList.add('dragging');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const style = win.max ? { zIndex: win.z } : { left: win.x, top: win.y, width: win.w, height: win.h, zIndex: win.z };

  return (
    <div ref={ref} className={`win ${focused ? 'focused' : ''} ${win.max ? 'max' : ''}`} style={style} onPointerDown={() => focusWindow(win.id)}>
      <div className="win-title" onPointerDown={(e) => startGesture(e, 'move')} onDoubleClick={() => updateWindow(win.id, { max: !win.max })}>
        <span className="win-code">{code}</span>
        <span className="win-name">{title}</span>
        <div className="win-toolbar">{toolbar}</div>
        <button className="win-btn" title={win.max ? 'Restore' : 'Maximize (double-click title)'} onClick={() => updateWindow(win.id, { max: !win.max })}>
          {win.max ? '❐' : '□'}
        </button>
        <button className="win-btn close" title="Close" onClick={() => closeWindow(win.id)}>
          ✕
        </button>
      </div>
      <div className="win-body">{children}</div>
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
