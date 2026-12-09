import { useEffect } from 'react';
import { createStore, useStore } from '../lib/store';

const ui = createStore<{ toast: { text: string; n: number } | null }>({ toast: null });
let n = 0;

/** A short message over the bottom of the phone screen (an order filled, why something was refused). */
export const mToast = (text: string) => ui.set({ toast: { text, n: ++n } });

export function MToast() {
  const t = useStore(ui, (s) => s.toast);
  useEffect(() => {
    if (!t) return;
    const timer = setTimeout(() => ui.get().toast?.n === t.n && ui.set({ toast: null }), 4500);
    return () => clearTimeout(timer);
  }, [t]);
  return t ? (
    <div key={t.n} className="m-toast" role="status" onClick={() => ui.set({ toast: null })}>
      {t.text}
    </div>
  ) : null;
}
