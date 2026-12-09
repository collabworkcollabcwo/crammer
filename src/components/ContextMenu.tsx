import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createStore, useStore } from '../lib/store';

/** One row of a right-click menu; `heading` rows are section titles. */
export interface MenuItem {
  label?: string;
  heading?: string;
  /** keyboard shortcut shown on the right */
  hint?: string;
  onClick?: () => void;
  disabled?: boolean;
  checked?: boolean;
  danger?: boolean;
}

type ToastAction = { label: string; onClick: () => void };
const ui = createStore<{ menu: { x: number; y: number; items: MenuItem[] } | null; toast: { text: string; n: number; action?: ToastAction; ms?: number } | null }>({ menu: null, toast: null });

export const openMenu = (x: number, y: number, items: MenuItem[]) => ui.set({ menu: { x, y, items } });
export const closeMenu = () => ui.get().menu && ui.set({ menu: null });

let toastN = 0;
/** A short message at the bottom of the screen ("Copied…", "Undone"). `ms`: how long it stays, when a moment is too short. */
export const toast = (text: string, action?: ToastAction, ms?: number) => ui.set({ toast: { text, n: ++toastN, action, ms } });

export function ContextMenu() {
  const menu = useStore(ui, (s) => s.menu);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  // keep the whole menu on screen
  useLayoutEffect(() => {
    if (!menu || !ref.current) return setPos(null);
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.max(4, Math.min(menu.x, window.innerWidth - r.width - 4)), y: Math.max(4, Math.min(menu.y, window.innerHeight - r.height - 4)) });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && closeMenu();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeMenu();
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('resize', closeMenu);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('resize', closeMenu);
    };
  }, [menu]);

  if (!menu) return null;
  return (
    <div className="ctx" ref={ref} style={{ left: pos?.x ?? menu.x, top: pos?.y ?? menu.y, visibility: pos ? 'visible' : 'hidden' }} onContextMenu={(e) => e.preventDefault()}>
      {menu.items.map((it, i) =>
        it.heading ? (
          <div key={i} className="ctx-head">
            {it.heading}
          </div>
        ) : (
          <button
            key={i}
            className={`ctx-item ${it.danger ? 'danger' : ''}`}
            disabled={it.disabled}
            onClick={() => {
              closeMenu();
              it.onClick?.();
            }}
          >
            <span className="ctx-check">{it.checked ? '✓' : ''}</span>
            <span className="ctx-label">{it.label}</span>
            {it.hint && <span className="ctx-hint">{it.hint}</span>}
          </button>
        ),
      )}
    </div>
  );
}

export function Toast() {
  const t = useStore(ui, (s) => s.toast);
  useEffect(() => {
    if (!t) return;
    // with a button (e.g. Undo after closing a window) it stays long enough to reach it
    const timer = setTimeout(() => ui.get().toast?.n === t.n && ui.set({ toast: null }), t.ms ?? (t.action ? 8000 : 1800));
    return () => clearTimeout(timer);
  }, [t]);
  return t ? (
    <div key={t.n} className={`toast ${t.action ? 'has-action' : ''}`}>
      {t.text}
      {t.action && (
        <button
          onClick={() => {
            ui.set({ toast: null });
            t.action!.onClick();
          }}
        >
          {t.action.label}
        </button>
      )}
    </div>
  ) : null;
}
