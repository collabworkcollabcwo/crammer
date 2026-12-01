import { createStore } from './store';

/**
 * A tab left open keeps running the version it loaded. Every minute (and when the tab comes back into
 * view) this asks the site which build is live; when it differs, the app offers a one-click reload.
 */
export const appUpdate = createStore({ ready: false });

/** the build this page is running (the hashed entry script, e.g. index-CjCz2z5c.js) */
const running = () => document.querySelector<HTMLScriptElement>('script[type="module"][src*="assets/index-"]')?.getAttribute('src')?.split('/').pop() ?? null;

export function watchForUpdates() {
  if (!import.meta.env.PROD) return;
  const mine = running();
  if (!mine) return;
  let busy = false;
  const check = async () => {
    if (busy || appUpdate.get().ready) return;
    busy = true;
    try {
      const html = await (await fetch(`./?build=${Date.now()}`, { cache: 'no-store' })).text();
      const live = html.match(/assets\/(index-[\w-]+\.js)/)?.[1];
      if (live && live !== mine) appUpdate.set({ ready: true });
    } catch {
      /* offline: next time */
    } finally {
      busy = false;
    }
  };
  setTimeout(check, 20_000);
  setInterval(check, 60_000);
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) check();
  });
}
