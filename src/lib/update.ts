import { createStore } from './store';

/**
 * A tab left open keeps running the version it loaded. This checks the live site every 30 seconds (and
 * whenever the tab comes back into view or the internet reconnects). When a newer build is live:
 *  - a tab in the background reloads into it right away — nobody is looking, nothing is lost;
 *  - a tab in view shows a "Reload" banner, and reloads by itself once nobody has touched it for 2 minutes.
 * Layout, windows and settings are saved in the browser, so a reload comes back exactly as it was.
 */
export const appUpdate = createStore({ ready: false });

const CHECK_MS = 30_000;
const IDLE_MS = 2 * 60_000;

/** the build this page is running (the hashed entry script, e.g. index-CjCz2z5c.js) */
const running = () => document.querySelector<HTMLScriptElement>('script[type="module"][src*="assets/index-"]')?.getAttribute('src')?.split('/').pop() ?? null;

/** Load the newest version (skipping any cached copy of the page). */
export function reloadNow() {
  const go = () => location.reload();
  // make sure the next page load can't come from a cache: ask the service worker to update first
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .getRegistration()
      .then((r) => r?.update())
      .catch(() => {})
      .finally(go);
  } else go();
}

export function watchForUpdates() {
  if (!import.meta.env.PROD) return;
  const mine = running();
  if (!mine) return;

  let lastInput = Date.now();
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(ev, () => (lastInput = Date.now()), { passive: true, capture: true });

  let busy = false;
  const check = async () => {
    if (busy) return;
    if (appUpdate.get().ready) return maybeReload();
    busy = true;
    try {
      const html = await (await fetch(`./index.html?build=${Date.now()}`, { cache: 'no-store' })).text();
      const live = html.match(/assets\/(index-[\w-]+\.js)/)?.[1];
      if (live && live !== mine) {
        appUpdate.set({ ready: true });
        maybeReload();
      }
    } catch {
      /* offline: next time */
    } finally {
      busy = false;
    }
  };
  /** reload by itself when it can't disturb anyone: tab in the background, or untouched for a while */
  const maybeReload = () => {
    if (document.hidden || Date.now() - lastInput > IDLE_MS) reloadNow();
  };

  setTimeout(check, 8_000);
  setInterval(check, CHECK_MS);
  window.addEventListener('focus', check);
  window.addEventListener('online', check);
  document.addEventListener('visibilitychange', check);
}
