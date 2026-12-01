import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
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

const root = createRoot(document.getElementById('root')!);
(isPhone() ? import('./mobile/MobileApp.tsx') : import('./App.tsx')).then(({ default: Root }) =>
  root.render(
    <StrictMode>
      <Root />
    </StrictMode>,
  ),
);

// installable app: a service worker is what lets phones offer "Install app" (production builds only)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {}));
}

// a tab left open notices when a newer version goes live and offers a reload
watchForUpdates();
