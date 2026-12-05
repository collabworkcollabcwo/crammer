/**
 * The Android app shows the site inside a web view, and a web view multiplies every text size by the
 * phone's "Font size" setting (Chrome and the installed web app don't). These screens are laid out for
 * exact text sizes, so with a bigger system font the text outgrows its boxes: prices lose their last
 * digits, the star slides under the price, badges land on top of the chart's legend.
 *
 * So the phone app keeps its own text sizes: it measures how much text is being enlarged and divides
 * every text size in the stylesheets by that, which puts each one back at the size it was drawn for.
 * Where text isn't enlarged (the factor is 1) nothing is touched.
 *
 * The web view doesn't always enlarge from the first moment (after Android rebuilds the screen it can
 * start a few seconds in), so the measuring stick stays in the page and is read again whenever its
 * size changes.
 *
 * Two limits:
 *  - Android won't draw text smaller than 8px times its factor, so at the very largest settings (x1.5
 *    and up) small labels still come out bigger than drawn. Only the app itself can switch the
 *    enlarging off (WebSettings.setTextZoom(100)).
 *  - Older web views can't give back a `font:` line that has a var() in it, so the stylesheets write
 *    those as two lines: `font: 800 15px monospace; font-family: var(--mono);`. Keep it that way.
 */

/** how much the browser enlarges text right now: 1 normally, 1.3 in a web view on a phone set to large text */
let zoom = 1;

/** A text size set from code (not from a stylesheet): what to ask for so it comes out at `px`. */
export const unzoom = (px: number) => px / zoom;

/** a text size as it was written, for the rules that have one in real units */
interface Written {
  prop: 'font-size' | 'font';
  value: string;
  /** the factor it is divided by at the moment */
  by: number;
}
const written = new WeakMap<CSSRule, Written | null>();

/** A text size made smaller by the factor; null when it needs nothing (it follows its parent: em, %, a keyword). */
function smaller(size: string, by: number): string | null {
  if (/em\b|%/i.test(size) || !/\d(px|pt|vw|vh|vmin|vmax)\b/i.test(size)) return null;
  const px = /^([\d.]+)px$/i.exec(size);
  return px ? `${+(+px[1] / by).toFixed(3)}px` : `calc((${size}) / ${by})`;
}

/** Where a character first appears outside any brackets; -1 if it doesn't. */
function outside(text: string, find: (ch: string) => boolean, from = 0): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && find(ch)) return i;
  }
  return -1;
}

/**
 * "800 clamp(20px, 7.4vw, 38px) / 1.1 var(--mono)": with a var() in it the browser keeps the whole line
 * as text. The size is the first word that is a length (the weight before it has no unit); a line height
 * may follow it after a slash, and the font names after that are left alone.
 */
function smallerFont(all: string, by: number): string | null {
  const space = (ch: string) => ch === ' ' || ch === '\n' || ch === '\t';
  let at = 0;
  while (at < all.length) {
    while (at < all.length && space(all[at])) at++;
    let end = outside(all, space, at);
    if (end < 0) end = all.length;
    const word = all.slice(at, end);
    if (/^(?:[\d.]+(?:px|pt|vw|vh|vmin|vmax)|(?:clamp|calc|min|max)\()/i.test(word)) {
      const slash = outside(word, (ch) => ch === '/');
      const size = slash < 0 ? word : word.slice(0, slash);
      const next = smaller(size, by);
      return next ? all.slice(0, at) + next + all.slice(at + size.length) : null;
    }
    at = end;
  }
  return null;
}

const resized = (w: Written, by: number) => (by === 1 ? w.value : w.prop === 'font' ? smallerFont(w.value, by) : smaller(w.value, by));

/** Set every text size under this stylesheet (or group of rules) for the current factor. */
function fit(owner: { cssRules: CSSRuleList }) {
  let rules: CSSRuleList;
  try {
    rules = owner.cssRules;
  } catch {
    return; // a stylesheet from another site can't be read
  }
  for (const rule of rules) {
    // @media, @container and nested rules hold rules of their own
    if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules?.length) fit(rule as CSSGroupingRule);
    const st = (rule as CSSStyleRule).style as CSSStyleDeclaration | undefined;
    if (!st) continue;
    let w = written.get(rule);
    if (w === undefined) {
      // first time here: note the size as written, if it is one that gets enlarged
      const size = st.getPropertyValue('font-size').trim();
      const all = size ? '' : st.getPropertyValue('font');
      w = size ? { prop: 'font-size', value: size, by: 1 } : all ? { prop: 'font', value: all, by: 1 } : null;
      if (w && resized(w, 2) === null) w = null;
      written.set(rule, w);
    }
    if (!w || w.by === zoom) continue;
    const next = resized(w, zoom);
    if (next === null) continue;
    st.setProperty(w.prop, next, st.getPropertyPriority(w.prop));
    w.by = zoom;
  }
}

/** `touched` stays false until text has been enlarged once, so in a normal browser no stylesheet is ever walked */
let touched = false;
function fitAll() {
  if (zoom === 1 && !touched) return;
  touched = true;
  for (const sheet of document.styleSheets) fit(sheet);
}

const TEXT = 'mmmmmmmmmmlli';
let stick: HTMLElement | null = null;
/** how wide TEXT really is at 100px: text drawn on a canvas is never enlarged */
let real = 0;

function measure(): number {
  if (!stick || !real) return 1;
  const f = stick.getBoundingClientRect().width / real;
  // a few percent is rounding, not a setting
  return f > 1.04 || f < 0.96 ? Math.min(3, Math.max(0.5, f)) : 1;
}

function check() {
  const now = measure();
  if (now === zoom) return;
  zoom = now;
  if (import.meta.env.DEV) console.info(`[text zoom] the browser enlarges text x${zoom.toFixed(3)}`);
  fitAll();
}

let started = false;
/** Keep every text size at what it was drawn for. Call once, before the phone app is first shown. */
export function keepTextSizes() {
  if (started || typeof document === 'undefined' || !document.body) return;
  started = true;
  try {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return;
    ctx.font = 'normal 100px monospace';
    real = ctx.measureText(TEXT).width;
    stick = document.createElement('span');
    stick.textContent = TEXT;
    stick.setAttribute('aria-hidden', 'true');
    stick.style.cssText = 'position:fixed;left:-9999px;top:0;visibility:hidden;pointer-events:none;white-space:nowrap;letter-spacing:0;font:normal 100px/1 monospace';
    document.body.appendChild(stick);
  } catch {
    return;
  }
  check();
  // the setting changed, or the web view started enlarging late
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(check).observe(stick);
  // a stylesheet that is in the page but hasn't finished loading
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) if (!link.sheet) link.addEventListener('load', fitAll, { once: true });
  // stylesheets that arrive later (a part of the app loaded on demand)
  new MutationObserver((changes) => {
    for (const c of changes)
      for (const n of c.addedNodes) {
        if (n instanceof HTMLLinkElement && n.rel === 'stylesheet') n.addEventListener('load', fitAll, { once: true });
        if (n instanceof HTMLStyleElement || n instanceof HTMLLinkElement) fitAll();
      }
  }).observe(document.head, { childList: true });
}
