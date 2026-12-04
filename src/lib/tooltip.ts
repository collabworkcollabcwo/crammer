/**
 * Crammer's own hover tips.
 *
 * Every `title` in the app shows as a styled tip instead of the browser's grey box: it appears quickly,
 * reads in the app's typeface, wraps long explanations, and moving along a row of buttons shows the next
 * one at once. Nothing else has to change — components keep writing plain `title="…"`.
 */

let tip: HTMLDivElement | null = null;
let cur: HTMLElement | null = null;
let timer = 0;
/** when the last tip closed: within a moment of that, the next one doesn't wait */
let closedAt = 0;
let mouse = { x: 0, y: 0 };

const SHOW_MS = 420;
const WARM_MS = 350;

/** take the title off the element (so the browser shows nothing of its own) and keep its text */
function claim(el: Element): string {
  const h = el as HTMLElement;
  const t = h.getAttribute('title');
  if (t != null) {
    h.removeAttribute('title');
    if (t) {
      h.dataset.tip = t;
      // a button with only an icon keeps a name for screen readers
      if (!h.getAttribute('aria-label') && !h.textContent?.trim()) h.setAttribute('aria-label', t.split('\n')[0]);
    } else delete h.dataset.tip;
  }
  return h.dataset.tip ?? '';
}

function hide() {
  clearTimeout(timer);
  if (tip?.classList.contains('on')) closedAt = Date.now();
  tip?.classList.remove('on');
  cur = null;
}

function place(el: HTMLElement) {
  if (!tip) return;
  const r = el.getBoundingClientRect();
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // a small control: centred under it. Something big (a table row, a panel): by the pointer.
  const big = r.width > 260 || r.height > 64;
  let x = big ? mouse.x + 12 : r.left + r.width / 2 - w / 2;
  let y = big ? mouse.y + 18 : r.bottom + 7;
  if (y + h > vh - 6) y = big ? mouse.y - h - 10 : r.top - h - 7;
  x = Math.max(6, Math.min(x, vw - w - 6));
  y = Math.max(6, y);
  tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

function show(el: HTMLElement) {
  const text = claim(el);
  if (!text || !el.isConnected) return;
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'tt';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
  }
  tip.textContent = text;
  place(el);
  tip.classList.add('on');
}

export function startTooltips() {
  // phones and tablets have no hover: titles stay as they are
  if (!window.matchMedia('(hover: hover)').matches) return;

  document.addEventListener(
    'mouseover',
    (e) => {
      const el = (e.target as Element | null)?.closest?.('[title], [data-tip]') as HTMLElement | null;
      if (el === cur) return;
      hide();
      if (!el || !claim(el)) return;
      // not while something is being dragged
      if (document.body.classList.contains('dragging') || document.body.classList.contains('reordering')) return;
      cur = el;
      timer = window.setTimeout(() => cur === el && show(el), Date.now() - closedAt < WARM_MS ? 60 : SHOW_MS);
    },
    true,
  );
  document.addEventListener(
    'mousemove',
    (e) => {
      mouse = { x: e.clientX, y: e.clientY };
      // the element under the tip went away (a row scrolled off, a menu closed)
      if (cur && !cur.isConnected) hide();
    },
    true,
  );
  document.addEventListener('mouseout', (e) => !e.relatedTarget && hide(), true);
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'scroll'] as const) document.addEventListener(ev, hide, { capture: true, passive: true });
  window.addEventListener('blur', hide);

  // React writes `title` again whenever its text changes (a live price in it, a toggled state):
  // take it over straight away, and refresh the tip if it is the one on screen
  new MutationObserver((list) => {
    for (const m of list) {
      const el = m.target as HTMLElement;
      if (!el.hasAttribute('title')) continue;
      const text = claim(el);
      if (el === cur && tip?.classList.contains('on')) {
        if (text) tip.textContent = text;
        else hide();
      }
    }
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['title'], subtree: true });
}
