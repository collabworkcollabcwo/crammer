// (first, before anything reads its saved settings: a preview copy of the site keeps its own)
import './lib/storageNs';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './fonts.css';
import './styles.css';
import { startTooltips } from './lib/tooltip';
import { watchForUpdates } from './lib/update';

/**
 * Phones get their own app (src/mobile); everything else gets the desktop terminal, unchanged.
 * Add ?mobile or ?desktop to the address to force one.
 */
function isPhone() {
  const q = new URLSearchParams(location.search);
  if (q.has('desktop')) return false;
  if (q.has('mobile')) return true;
  const ua = navigator.userAgent;
  const phoneUa = /iPhone|iPod|Windows Phone/i.test(ua) || (/Android/i.test(ua) && /Mobile/i.test(ua));
  return phoneUa || Math.min(window.innerWidth, window.innerHeight) < 500;
}

/**
 * The typefaces are in before the first frame (or after a second at most, whichever comes first), so text
 * doesn't jump from a fallback font and the charts — which draw their own text — measure the right one.
 */
const fonts = Promise.race([
  Promise.all(['500 12px Inter', '700 12px Inter', '500 12px "JetBrains Mono"', '700 12px "JetBrains Mono"'].map((f) => document.fonts.load(f))).catch(() => {}),
  new Promise((r) => setTimeout(r, 1000)),
]);

const root = createRoot(document.getElementById('root')!);
Promise.all([isPhone() ? import('./mobile/MobileApp.tsx') : import('./App.tsx'), fonts]).then(([{ default: Root }]) =>
  root.render(
    <StrictMode>
      <Root />
    </StrictMode>,
  ),
);
startTooltips();

// installable app: a service worker is what lets phones offer "Install app" (production builds only)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {}));
}

// a tab left open notices when a newer version goes live and offers a reload
watchForUpdates();
