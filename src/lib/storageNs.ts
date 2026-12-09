/*
 * A copy of the site at a second address keeps its own saved setup.
 *
 * The real site is one folder of a GitHub Pages address (….github.io/crammer/). A preview of the next
 * version is another folder of the same address, and to the browser every folder of one address is the
 * same site with ONE storage. Left alone, the two versions would read and write each other's saved
 * layout, and a layout saved by the newer one (a window the older one doesn't know) breaks the older one.
 *
 * So in any folder but the real site's, every saved key gets the folder's name in front of it, and the
 * first visit starts from a copy of the real site's setup. Shared on purpose (see SHARED):
 *  - the Binance request budget: every tab on one internet connection has to count together (binanceGate.ts)
 *  - market data kept between visits (liquidations, coin descriptions, contract addresses): the same
 *    data, written by the same code, in both
 *  - the paper-trading account: only the newer version has one, so it is still there on the day that
 *    version becomes the real site
 *
 * This has to be the FIRST import of main.tsx: modules read their saved settings as they load.
 */

/** the folder the real site is served from */
const LIVE_FOLDER = 'crammer';
const SHARED = ['term.bin.', 'term.liqs.', 'term.about.', 'cram.contracts.', 'term.paper.'];

/** The name a copy at this address keeps its data under; '' for the real site and anywhere that has a storage of its own. */
export function namespaceFor(hostname: string, pathname: string): string {
  // (only GitHub Pages puts several sites under one address; localhost and a domain of one's own don't)
  if (!/\.github\.io$/i.test(hostname)) return '';
  const folder = pathname.split('/')[1] ?? '';
  return folder && folder.toLowerCase() !== LIVE_FOLDER ? folder : '';
}

export const storageNamespace = typeof location === 'undefined' ? '' : namespaceFor(location.hostname, location.pathname);

if (storageNamespace) install(storageNamespace);

function install(ns: string) {
  const pre = `${ns}:`;
  const shared = (k: string) => SHARED.some((s) => k.startsWith(s));
  const own = (k: string) => (shared(k) ? k : pre + k);
  const proto = Storage.prototype;
  const { getItem, setItem, removeItem } = proto;
  let local: Storage;
  try {
    local = window.localStorage;
  } catch {
    return; // storage is blocked: nothing is saved, so nothing can be mixed up
  }

  // first visit: start from the real site's setup (smallest first; whatever doesn't fit is left out)
  try {
    const mark = `${pre}__copied`;
    if (getItem.call(local, mark) == null) {
      const rows: [string, string][] = [];
      for (let i = 0; i < local.length; i++) {
        const k = local.key(i);
        if (!k || !/^(term|cram)\./.test(k) || shared(k)) continue;
        const v = getItem.call(local, k);
        if (v != null) rows.push([k, v]);
      }
      rows.sort((a, b) => a[1].length - b[1].length);
      for (const [k, v] of rows) {
        try {
          if (getItem.call(local, pre + k) == null) setItem.call(local, pre + k, v);
        } catch {
          /* storage full */
        }
      }
      setItem.call(local, mark, String(Date.now()));
    }
  } catch {
    /* start with nothing saved */
  }

  proto.getItem = function (this: Storage, k: string) {
    return getItem.call(this, this === local ? own(String(k)) : k);
  };
  proto.setItem = function (this: Storage, k: string, v: string) {
    setItem.call(this, this === local ? own(String(k)) : k, v);
  };
  proto.removeItem = function (this: Storage, k: string) {
    removeItem.call(this, this === local ? own(String(k)) : k);
  };

  // A change made in another tab arrives under the name it is stored by. This copy's own are passed on
  // under the name the app knows, shared ones as they are; the real site's are none of this copy's business.
  const passed = new WeakSet<Event>();
  window.addEventListener(
    'storage',
    (e) => {
      if (passed.has(e) || e.storageArea !== local || e.key == null || shared(e.key)) return;
      e.stopImmediatePropagation();
      if (!e.key.startsWith(pre)) return;
      const copy = new StorageEvent('storage', { key: e.key.slice(pre.length), oldValue: e.oldValue, newValue: e.newValue, url: e.url, storageArea: local });
      passed.add(copy);
      window.dispatchEvent(copy);
    },
    true,
  );

  // (a preview is not for search engines: they should only know the real site)
  const robots = document.createElement('meta');
  robots.name = 'robots';
  robots.content = 'noindex';
  document.head.appendChild(robots);
}
