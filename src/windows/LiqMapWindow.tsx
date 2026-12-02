import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CoinSearch } from '../components/CoinSearch';
import { fmtPrice, fmtUsd } from '../lib/format';
import { useNow, useSize } from '../lib/hooks';
import { BUCKETS, buildLiqMap, cachedLiqMap, LIQ_RANGES, magnets, type LiqMap, type LiqRange } from '../lib/liqmap';
import { market, useTicker, type Liq } from '../lib/market';
import { useStore } from '../lib/store';
import { MONO } from '../lib/theme';
import { meta, type Coin } from '../lib/symbols';
import { WindowFrame } from './WindowFrame';
import { setWinProps, type Win } from './workspace';

const AXIS_W = 66;
const PROF_W = 172;
const TIME_H = 22;
const BG = '#05070b';
const UP = '#e9eef5';
const DOWN = '#ff3b5c';
const LIVE = '#2f7bff';
const SHORT_C = '#3ddc97';
const LONG_C = '#ff5c7a';
const REFRESH_MS = 5 * 60_000;

/** deep navy → blue → teal → green → yellow, faint at the low end so the background breathes through */
const STOPS: [number, number, number, number, number][] = [
  [0.0, 6, 14, 34, 0],
  [0.06, 12, 28, 70, 38],
  [0.15, 18, 48, 118, 105],
  [0.28, 24, 84, 165, 180],
  [0.45, 24, 134, 186, 228],
  [0.6, 30, 178, 162, 248],
  [0.75, 96, 208, 98, 255],
  [0.88, 206, 230, 72, 255],
  [1.0, 255, 238, 96, 255],
];
const LUT = (() => {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let j = 0;
    while (j < STOPS.length - 2 && t > STOPS[j + 1][0]) j++;
    const [t0, r0, g0, b0, a0] = STOPS[j];
    const [t1, r1, g1, b1, a1] = STOPS[j + 1];
    const f = (t - t0) / (t1 - t0 || 1);
    lut.set([r0 + (r1 - r0) * f, g0 + (g1 - g0) * f, b0 + (b1 - b0) * f, a0 + (a1 - a0) * f], i * 4);
  }
  return lut;
})();
const heat = (v: number, norm: number) => Math.round(Math.pow(Math.min(1, v / norm), 0.95) * 255);

const axisPx = (coin: Coin, p: number) => (p >= 1000 ? `$${Math.round(p).toLocaleString('en-US')}` : `$${fmtPrice(coin, p)}`);
const when = (ms: number) => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

function niceStep(span: number, n: number) {
  const raw = span / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p;
}

/** hours between time labels */
const TIME_STEP_H: Record<LiqRange, number> = { '24H': 3, '3D': 12, '7D': 24, '30D': 72 };

type Hover = { x: number; y: number; col: number; k: number; inProfile: boolean } | null;

/** real liquidations of this coin big enough to show (small ones would only be noise) */
function realLiqs(liqs: Liq[], m: LiqMap): Liq[] {
  const min = Math.max(5_000, meta(m.coin).bigLiq / 25);
  const t0 = m.candles[0].time;
  const t1 = m.candles[m.candles.length - 1].time + m.stepMs;
  return liqs.filter((l) => l.coin === m.coin && l.usd >= min && l.ts >= t0 && l.ts <= t1);
}
const liqRadius = (usd: number) => Math.min(8, 1.8 + Math.sqrt(usd / 50_000));
/** what's on screen: candles c0..c1 (fractional) and prices p0..p1 */
type View = { c0: number; c1: number; p0: number; p1: number };

/** Keep a view inside the data — the map always fills the window — between ~12 candles and all of them. */
function clampView(v: View, m: LiqMap): View {
  const cols = m.candles.length;
  const span = m.hi - m.lo;
  const w = Math.min(cols, Math.max(Math.min(12, cols), v.c1 - v.c0));
  const c0 = Math.max(0, Math.min(cols - w, v.c0));
  const h = Math.min(span, Math.max(span * 0.03, v.p1 - v.p0));
  const p0 = Math.max(m.lo, Math.min(m.hi - h, v.p0));
  return { c0, c1: c0 + w, p0, p1: p0 + h };
}

/** How it opens: the recent 70% of the time and 72% of the prices around the last price — so there is
 *  room to drag in every direction straight away (scroll out to see all of it). */
function defaultView(m: LiqMap): View {
  const cols = m.candles.length;
  const span = m.hi - m.lo;
  const w = cols * 0.7;
  const h = span * 0.72;
  const mid = m.candles[cols - 1].close;
  return clampView({ c0: cols - w, c1: cols, p0: mid - h / 2, p1: mid + h / 2 }, m);
}

export function LiqMapWindow({ win, focused }: { win: Win; focused: boolean }) {
  const coin = (win.props.coin ?? 'BTC') as Coin;
  const range = (LIQ_RANGES.includes(win.props.tab as LiqRange) ? win.props.tab : '3D') as LiqRange;
  const [map, setMap] = useState<LiqMap | null>(() => cachedLiqMap(coin, range));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hover, setHover] = useState<Hover>(null);
  const [dragging, setDragging] = useState(false);
  const allLiqs = useStore(market, (s) => s.liqs);
  const shownLiqs = useMemo(() => (map ? realLiqs(allLiqs, map) : []), [allLiqs, map]);
  const [searching, setSearching] = useState<CSSProperties | null>(null);
  const [kick, setKick] = useState(0);
  const searchBtn = useRef<HTMLButtonElement>(null);
  const live = useTicker(coin)?.last;
  const now = useNow(30_000);
  const [box, size] = useSize<HTMLDivElement>();
  const heatRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);

  // load now, then every 5 minutes (the map doesn't need to be live; the price on it is)
  useEffect(() => {
    let alive = true;
    const load = () => {
      setLoading(true);
      buildLiqMap(coin, range)
        .then((m) => {
          if (!alive) return;
          setMap(m);
          setError(null);
        })
        .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => alive && setLoading(false));
    };
    setMap(cachedLiqMap(coin, range));
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [coin, range, kick]);

  const showProfile = size.w >= 600;
  const plotW = Math.max(10, size.w - AXIS_W - (showProfile ? PROF_W : 0));
  const plotH = Math.max(10, size.h - TIME_H);
  const price = live ?? map?.candles[map.candles.length - 1]?.close;
  const mag = useMemo(() => (map && price ? magnets(map, price) : null), [map, price]);

  /* ---------- the view: which candles (c0..c1) and prices (p0..p1) are on screen ---------- */
  const [view, setView] = useState<View | null>(null);
  useEffect(() => setView(null), [coin, range]);
  const V: View | null = map ? (view ? clampView(view, map) : defaultView(map)) : null;
  const zoomed = !!view;

  // the heat as one small image (a pixel per candle and price level), made when the data changes
  const offRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (!map) return void (offRef.current = null);
    const cols = map.candles.length;
    const img = new ImageData(cols, BUCKETS);
    for (let c = 0; c < cols; c++) {
      for (let k = 0; k < BUCKETS; k++) {
        const v = map.cells[c * BUCKETS + k];
        if (v <= 0) continue;
        const i = heat(v, map.norm) * 4;
        const o = ((BUCKETS - 1 - k) * cols + c) * 4;
        img.data[o] = LUT[i];
        img.data[o + 1] = LUT[i + 1];
        img.data[o + 2] = LUT[i + 2];
        img.data[o + 3] = LUT[i + 3];
      }
    }
    const off = document.createElement('canvas');
    off.width = cols;
    off.height = BUCKETS;
    off.getContext('2d')!.putImageData(img, 0, 0);
    offRef.current = off;
  }, [map]);

  /* ---------- the heat on screen: redrawn when the data, the size or the view changes ---------- */
  useEffect(() => {
    const cv = heatRef.current;
    if (!cv || !size.w) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(plotW * dpr);
    cv.height = Math.round(plotH * dpr);
    cv.style.width = `${plotW}px`;
    cv.style.height = `${plotH}px`;
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, plotW, plotH);
    const off = offRef.current;
    if (!map || !V || !off) return;
    const span = map.hi - map.lo;
    const cols = map.candles.length;
    // the part of the image in view (rows count from the top = the highest price), cut to the image —
    // past its edges (dragged into empty space) there is nothing to draw
    const ty0 = ((map.hi - V.p1) / span) * BUCKETS;
    const ty1 = ((map.hi - V.p0) / span) * BUCKETS;
    const sx0 = Math.max(0, V.c0);
    const sx1 = Math.min(cols, V.c1);
    const sy0 = Math.max(0, ty0);
    const sy1 = Math.min(BUCKETS, ty1);
    if (sx1 > sx0 && sy1 > sy0) {
      const dx0 = ((sx0 - V.c0) / (V.c1 - V.c0)) * plotW;
      const dx1 = ((sx1 - V.c0) / (V.c1 - V.c0)) * plotW;
      const dy0 = ((sy0 - ty0) / (ty1 - ty0)) * plotH;
      const dy1 = ((sy1 - ty0) / (ty1 - ty0)) * plotH;
      // crisp: every price level a clean line, like an order book
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, sx0, sy0, sx1 - sx0, sy1 - sy0, dx0, dy0, dx1 - dx0, dy1 - dy0);
    }
    // a soft vignette at the top and bottom edges
    const g = ctx.createLinearGradient(0, 0, 0, plotH);
    g.addColorStop(0, 'rgba(5,7,11,0.55)');
    g.addColorStop(0.06, 'rgba(5,7,11,0)');
    g.addColorStop(0.94, 'rgba(5,7,11,0)');
    g.addColorStop(1, 'rgba(5,7,11,0.55)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, plotW, plotH);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, size.w, size.h, plotW, plotH, V?.c0, V?.c1, V?.p0, V?.p1]);

  /* ---------- candles, price, axes, profile, crosshair ---------- */
  useEffect(() => {
    const cv = overRef.current;
    if (!cv || !size.w) return;
    const W = size.w;
    const H = size.h;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    cv.style.width = `${W}px`;
    cv.style.height = `${H}px`;
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!map || !V) return;

    const cols = map.candles.length;
    const vc = V.c1 - V.c0;
    const vp = V.p1 - V.p0;
    const colW = plotW / vc;
    const span = map.hi - map.lo;
    const yOf = (p: number) => (1 - (p - V.p0) / vp) * plotH;
    const xOf = (c: number) => (c + 0.5 - V.c0) * colW;
    // heat | profile | price numbers: the levels run straight from the map into the profile
    const profX = plotW;
    const axisX = plotW + (showProfile ? PROF_W : 0);

    // price grid + labels
    ctx.font = `10px ${MONO}`;
    ctx.textBaseline = 'middle';
    const step = niceStep(vp, Math.max(3, Math.round(plotH / 70)));
    for (let p = Math.ceil(V.p0 / step) * step; p < V.p1; p += step) {
      const y = Math.round(yOf(p)) + 0.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.035)';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(axisX, y);
      ctx.stroke();
      ctx.fillStyle = 'rgba(160,170,186,0.75)';
      ctx.fillText(axisPx(coin, p), axisX + 8, y);
    }
    // time labels, on round hours / midnights of the user's own clock (closer together when zoomed in)
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'center';
    const t0 = map.candles[0].time;
    const from = t0 + Math.floor(V.c0) * map.stepMs;
    const to = t0 + Math.ceil(V.c1) * map.stepMs;
    const hoursShown = (to - from) / 3_600_000;
    const everyH = [1, 2, 3, 6, 12, 24, 48, 72, 96].find((h) => (hoursShown / h) * 64 <= plotW) ?? TIME_STEP_H[map.range];
    const d = new Date(from);
    d.setMinutes(0, 0, 0);
    if (everyH >= 24) d.setHours(0);
    else d.setHours(Math.ceil(d.getHours() / everyH) * everyH);
    let lastX = -999;
    for (; d.getTime() <= to; everyH >= 24 ? d.setDate(d.getDate() + everyH / 24) : d.setHours(d.getHours() + everyH)) {
      const x = xOf((d.getTime() - t0) / map.stepMs - 0.5);
      if (x < 24 || x > plotW - 24 || x - lastX < 56) continue;
      lastX = x;
      const midnight = d.getHours() === 0;
      const label = midnight ? d.toLocaleDateString([], { month: 'short', day: 'numeric' }) : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      ctx.fillStyle = midnight ? 'rgba(200,208,220,0.8)' : 'rgba(160,170,186,0.65)';
      ctx.fillText(label, x, plotH + 15);
      ctx.strokeStyle = 'rgba(255,255,255,0.03)';
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, plotH);
      ctx.stroke();
    }
    ctx.textAlign = 'left';

    // candles in view (the last one follows the live price)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, plotW, plotH);
    ctx.clip();
    const bodyW = Math.max(1, Math.min(9, colW * 0.62));
    for (let c = Math.max(0, Math.floor(V.c0)); c < Math.min(cols, Math.ceil(V.c1)); c++) {
      let { open, high, low, close } = map.candles[c];
      if (c === cols - 1 && live) {
        close = live;
        high = Math.max(high, live);
        low = Math.min(low, live);
      }
      const up = close >= open;
      const x = xOf(c);
      ctx.strokeStyle = ctx.fillStyle = up ? UP : DOWN;
      ctx.globalAlpha = 0.92;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, yOf(high));
      ctx.lineTo(Math.round(x) + 0.5, yOf(low));
      ctx.stroke();
      const yo = yOf(open);
      const yc = yOf(close);
      ctx.fillRect(x - bodyW / 2, Math.min(yo, yc), bodyW, Math.max(1, Math.abs(yc - yo)));
    }
    ctx.globalAlpha = 1;
    // real liquidations that happened (Binance · Bybit · OKX): red = longs wiped out, green = shorts
    for (const l of shownLiqs) {
      const x = xOf((l.ts - map.candles[0].time) / map.stepMs - 0.5);
      const y = yOf(l.price);
      if (x < -10 || x > plotW + 10 || y < -10 || y > plotH + 10) continue;
      ctx.beginPath();
      ctx.arc(x, y, liqRadius(l.usd), 0, Math.PI * 2);
      ctx.fillStyle = l.side === 'long' ? 'rgba(255,92,122,0.85)' : 'rgba(61,220,151,0.85)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    // the price now: a short marker from the latest candle to the tag, not a line through the whole map
    if (price) {
      const y = Math.round(yOf(price)) + 0.5;
      ctx.strokeStyle = 'rgba(47,123,255,0.9)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.max(0, xOf(cols - 1) + bodyW), y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
    if (price && price >= V.p0 && price <= V.p1 && showProfile) {
      // ...and on through the profile to the tag
      const y = Math.round(yOf(price)) + 0.5;
      ctx.strokeStyle = 'rgba(47,123,255,0.9)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(profX, y);
      ctx.lineTo(axisX + 3, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (price && price >= V.p0 && price <= V.p1) pill(ctx, axisPx(coin, price), axisX + 3, Math.round(yOf(price)) + 0.5, LIVE, '#fff');

    // profile: liquidity waiting at each price right now, and how it adds up away from the price
    if (showProfile) {
      const last = (cols - 1) * BUCKETS;
      const priceOf = (k: number) => map.lo + ((k + 0.5) / BUCKETS) * span;
      const kLo = Math.max(0, Math.floor(((V.p0 - map.lo) / span) * BUCKETS));
      const kHi = Math.min(BUCKETS - 1, Math.ceil(((V.p1 - map.lo) / span) * BUCKETS));
      let max = 0;
      for (let k = kLo; k <= kHi; k++) max = Math.max(max, map.cells[last + k]);
      const bh = (plotH / vp) * (span / BUCKETS);
      const room = PROF_W - 10;
      ctx.save();
      ctx.beginPath();
      ctx.rect(profX, 0, PROF_W, plotH);
      ctx.clip();
      ctx.fillStyle = 'rgba(255,255,255,0.025)';
      ctx.fillRect(profX, 0, PROF_W, plotH);
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fillRect(profX, 0, 1, plotH);
      const ref = price ?? map.candles[cols - 1].close;
      for (let k = kLo; k <= kHi; k++) {
        const v = map.cells[last + k];
        if (v <= 0 || !max) continue;
        const len = (v / max) * room;
        if (len < 0.6) continue;
        // green: shorts that would be liquidated above the price; red: longs below — brighter = bigger
        const a = (0.3 + 0.7 * Math.pow(v / max, 0.7)).toFixed(3);
        ctx.fillStyle = priceOf(k) > ref ? `rgba(61,220,151,${a})` : `rgba(255,92,122,${a})`;
        ctx.fillRect(profX + 2, yOf(priceOf(k)) - bh / 2, len, Math.max(1, bh - 0.4));
      }

      // the biggest clusters in view — the 3 biggest above the price and the 3 biggest below — each tied
      // to its exact band: its bar drawn bright, a pill with its price and amount, and the band traced on the map
      type Peak = { k: number; usd: number; y: number; up: boolean; len: number };
      const peaks: Peak[] = [];
      for (let k = kLo; k <= kHi; k++) {
        const v = map.cells[last + k];
        if (!max || v < max * 0.15) continue;
        let top = true;
        for (let j = Math.max(0, k - 4); j <= Math.min(BUCKETS - 1, k + 4) && top; j++) if (j !== k && map.cells[last + j] > v) top = false;
        if (!top) continue;
        let usd = 0;
        for (let j = Math.max(0, k - 3); j <= Math.min(BUCKETS - 1, k + 3); j++) usd += map.cells[last + j];
        peaks.push({ k, usd, y: yOf(priceOf(k)), up: priceOf(k) > ref, len: (v / max) * room });
      }
      const pick = (up: boolean) => {
        const out: Peak[] = [];
        for (const pk of peaks.filter((x) => x.up === up).sort((x, y) => y.usd - x.usd)) {
          if (out.length >= 3) break;
          if (pk.y < 26 || pk.y > plotH - 20) continue; // clear of the totals at the top and bottom
          if (out.some((o) => Math.abs(o.y - pk.y) < 18)) continue;
          out.push(pk);
        }
        return out;
      };
      const chosen = [...pick(true), ...pick(false)];
      for (const pk of chosen) {
        const col = pk.up ? SHORT_C : LONG_C;
        ctx.fillStyle = col;
        ctx.fillRect(profX + 2, pk.y - Math.max(1.5, bh) / 2, Math.max(2, pk.len), Math.max(1.5, bh));
        const pTxt = axisPx(coin, priceOf(pk.k));
        const uTxt = fmtUsd(pk.usd);
        ctx.font = `600 10px ${MONO}`;
        const pw = ctx.measureText(pTxt).width;
        ctx.font = `700 10px ${MONO}`;
        const uw = ctx.measureText(uTxt).width;
        const w = pw + uw + 18;
        const xr = profX + PROF_W - 3;
        const xl = xr - w;
        // a dotted lead from the end of the bar to its pill
        const end = profX + 2 + Math.max(2, pk.len) + 2;
        if (end < xl - 3) {
          ctx.strokeStyle = col;
          ctx.globalAlpha = 0.55;
          ctx.setLineDash([1, 2]);
          ctx.beginPath();
          ctx.moveTo(end, Math.round(pk.y) + 0.5);
          ctx.lineTo(xl, Math.round(pk.y) + 0.5);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = 'rgba(10,13,19,0.94)';
        ctx.strokeStyle = pk.up ? 'rgba(61,220,151,0.55)' : 'rgba(255,92,122,0.55)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(xl, pk.y - 8, w, 16, 4);
        ctx.fill();
        ctx.stroke();
        ctx.textBaseline = 'middle';
        ctx.font = `600 10px ${MONO}`;
        ctx.fillStyle = '#c9d1dc';
        ctx.fillText(pTxt, xl + 6, pk.y + 0.5);
        ctx.font = `700 10px ${MONO}`;
        ctx.fillStyle = col;
        ctx.fillText(uTxt, xl + pw + 12, pk.y + 0.5);
      }
      ctx.restore();

      // trace each labelled band on the map, from where it began to the right edge
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, plotW, plotH);
      ctx.clip();
      for (const pk of chosen) {
        let c = cols - 1;
        while (c > 0 && map.cells[(c - 1) * BUCKETS + pk.k] > 0) c--;
        const x0 = Math.max(0, xOf(c) - colW / 2);
        const y = Math.round(pk.y) + 0.5;
        const col = pk.up ? SHORT_C : LONG_C;
        // a dark edge under a bright line, so it reads on top of any heat colour
        ctx.strokeStyle = 'rgba(0,0,0,0.75)';
        ctx.lineWidth = 3.4;
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([6, 3]);
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();
        ctx.setLineDash([]);
        // where the band begins
        ctx.beginPath();
        ctx.arc(x0 + 3, y, 3.2, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.8)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
      ctx.restore();

      if (price && mag) {
        ctx.font = `600 10px ${MONO}`;
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = SHORT_C;
        ctx.fillText(`▲ Shorts above  ${fmtUsd(mag.above)}`, profX + 6, 14);
        ctx.fillStyle = LONG_C;
        ctx.fillText(`▼ Longs below  ${fmtUsd(mag.below)}`, profX + 6, plotH - 7);
      }
    }

    // crosshair
    if (hover && !dragging) {
      const y = Math.round(hover.y) + 0.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(axisX, y);
      if (!hover.inProfile) {
        const x = Math.round(xOf(hover.col)) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, plotH);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      const p = V.p0 + (1 - hover.y / plotH) * vp;
      pill(ctx, axisPx(coin, p), axisX + 3, y, '#2a313c', '#e9eef5');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, size.w, size.h, plotW, plotH, live, price, hover, dragging, showProfile, mag, coin, shownLiqs, V?.c0, V?.c1, V?.p0, V?.p1]);

  /* ---------- zoom (scroll) and move (drag); double-click resets ---------- */
  const vRef = useRef(V);
  vRef.current = V;
  useEffect(() => {
    const el = box.current;
    if (!el || !map) return;
    const onWheel = (e: WheelEvent) => {
      const v = vRef.current;
      if (!v) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      // the wheel (and a trackpad pinch) zooms — it never moves the map up or down; dragging moves it.
      // Only a sideways scroll (trackpad swipe, shift + wheel) slides through time.
      const pinch = e.ctrlKey;
      if (!pinch && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const dc = (e.deltaX / plotW) * (v.c1 - v.c0);
        return setView(clampView({ ...v, c0: v.c0 + dc, c1: v.c1 + dc }, map));
      }
      const f = Math.exp(Math.max(-0.5, Math.min(0.5, e.deltaY * (pinch ? 0.01 : 0.0018))));
      const onAxis = x >= plotW; // the price numbers / profile: prices only
      const onTime = y >= plotH; // the dates: time only
      const fx = Math.min(1, Math.max(0, x / plotW));
      const fy = Math.min(1, Math.max(0, y / plotH));
      let { c0, c1, p0, p1 } = v;
      if (!onAxis) {
        const at = c0 + fx * (c1 - c0);
        c0 = at - (at - c0) * f;
        c1 = at + (c1 - at) * f;
      }
      if (!onTime) {
        const at = p1 - fy * (p1 - p0);
        p0 = at - (at - p0) * f;
        p1 = at + (p1 - at) * f;
      }
      setView(clampView({ c0, c1, p0, p1 }, map));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [map, plotW, plotH, box]);

  const onDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || !map || !V) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (e.clientX - r.left >= plotW || e.clientY - r.top >= plotH) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, v: V };
    let moved = false;
    const move = (ev: MouseEvent) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      if (!moved) setDragging(true);
      moved = true;
      const dc = (-dx / plotW) * (start.v.c1 - start.v.c0);
      const dp = (dy / plotH) * (start.v.p1 - start.v.p0);
      setView(clampView({ c0: start.v.c0 + dc, c1: start.v.c1 + dc, p0: start.v.p0 + dp, p1: start.v.p1 + dp }, map));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setDragging(false);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const onMove = (e: React.MouseEvent) => {
    if (!map || !V) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (y < 0 || y > plotH) return setHover(null);
    const p = V.p0 + (1 - y / plotH) * (V.p1 - V.p0);
    const k = Math.max(0, Math.min(BUCKETS - 1, Math.floor(((p - map.lo) / (map.hi - map.lo)) * BUCKETS)));
    if (x >= 0 && x < plotW) {
      const col = Math.max(0, Math.min(map.candles.length - 1, Math.floor(V.c0 + (x / plotW) * (V.c1 - V.c0))));
      return setHover({ x, y, col, k, inProfile: false });
    }
    if (showProfile && x >= plotW && x < plotW + PROF_W) return setHover({ x, y, col: map.candles.length - 1, k, inProfile: true });
    setHover(null);
  };

  const tip = (() => {
    if (!map || !hover) return null;
    const v = map.cells[hover.col * BUCKETS + hover.k];
    const p = map.lo + ((hover.k + 0.5) / BUCKETS) * (map.hi - map.lo);
    if (dragging) return null;
    const ref = hover.col === map.candles.length - 1 && live ? live : map.candles[hover.col].close;
    const shorts = p > ref;
    // a real liquidation dot under the cursor?
    let real: Liq | null = null;
    if (V && !hover.inProfile) {
      let best = 9;
      for (const l of shownLiqs) {
        const x = (((l.ts - map.candles[0].time) / map.stepMs - 0.5) - V.c0 + 0.5) * (plotW / (V.c1 - V.c0));
        const y = (1 - (l.price - V.p0) / (V.p1 - V.p0)) * plotH;
        const d = Math.hypot(x - hover.x, y - hover.y);
        if (d < Math.max(best, liqRadius(l.usd) + 3)) {
          best = d;
          real = l;
        }
      }
    }
    const left = hover.x + 268 > size.w ? hover.x - 256 : hover.x + 16;
    const top = Math.min(Math.max(8, hover.y - 40), plotH - 110);
    return (
      <div className="lm-tip" style={{ left, top }}>
        <div className="lm-tip-time">{hover.inProfile ? 'Now' : when(map.candles[hover.col].time)}</div>
        <div className="lm-tip-row">
          <span>Price zone</span>
          <b>{axisPx(coin, p)}</b>
        </div>
        <div className="lm-tip-row">
          <span>Est. liquidations</span>
          <b>{v > 0 ? fmtUsd(v) : '—'}</b>
        </div>
        {v > 0 && <div className={`lm-tip-side ${shorts ? 'short' : 'long'}`}>{shorts ? '▲ Shorts would be liquidated here' : '▼ Longs would be liquidated here'}</div>}
        {real && (
          <div className={`lm-tip-real ${real.side === 'long' ? 'long' : 'short'}`}>
            ● Real liquidation: {real.side === 'long' ? 'longs' : 'shorts'} <b>{fmtUsd(real.usd)}</b> at {axisPx(coin, real.price)} ·{' '}
            {new Date(real.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })} · {real.exch}
          </div>
        )}
      </div>
    );
  })();

  const pick = (c: Coin) => setWinProps(win.id, { coin: c });
  const quick: Coin[] = ['BTC', 'ETH', 'SOL'];
  const ago = map ? Math.max(0, Math.round((now - map.updated) / 60_000)) : null;

  const toolbar = (
    <>
      <div className="seg">
        {(quick.includes(coin) ? quick : [...quick, coin]).map((c) => (
          <button key={c} className={c === coin ? 'on' : ''} onClick={() => pick(c)}>
            {c}
          </button>
        ))}
        <button
          ref={searchBtn}
          className={searching ? 'on' : ''}
          title="Any coin with futures on Binance"
          onClick={() => {
            if (searching) return setSearching(null);
            const r = searchBtn.current!.getBoundingClientRect();
            setSearching({ position: 'fixed', top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 486)) });
          }}
        >
          ⌕
        </button>
      </div>
      <div className="seg">
        {LIQ_RANGES.map((r) => (
          <button key={r} className={r === range ? 'on' : ''} onClick={() => setWinProps(win.id, { tab: r })}>
            {r}
          </button>
        ))}
      </div>
      {zoomed && (
        <button className="lm-refresh" title="Back to the full map (or double-click it)" onClick={() => setView(null)}>
          ⤢ Reset view
        </button>
      )}
      <span className="lm-status">{loading && !map ? 'building…' : loading ? 'updating…' : ago != null ? (ago < 1 ? 'updated just now' : `updated ${ago}m ago`) : ''}</span>
      <button className="lm-refresh" title="Rebuild now (it also refreshes by itself every 5 minutes)" onClick={() => setKick((k) => k + 1)}>
        ↻
      </button>
    </>
  );

  return (
    <WindowFrame win={win} focused={focused} code="LM" title={<>Liquidation heatmap · <b>{coin}</b></>} toolbar={toolbar}>
      {searching && (
        <CoinSearch
          style={searching}
          active={[coin]}
          onPick={(c) => {
            pick(c);
            setSearching(null);
          }}
          onClose={() => setSearching(null)}
        />
      )}
      <div
        className={`lm ${dragging ? 'dragging' : ''}`}
        ref={box}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
        onMouseDown={onDown}
        onDoubleClick={() => setView(null)}
      >
        <canvas ref={heatRef} className="lm-heat" />
        <canvas ref={overRef} className="lm-over" />

        {map && mag && (
          <div className="lm-magnets">
            {mag.up && (
              <span className="lm-mag short" title="The biggest cluster above the price: shorts that would be liquidated there">
                <i>▲</i> {axisPx(coin, mag.up.price)} <em>{fmtUsd(mag.up.usd)}</em>
              </span>
            )}
            {mag.down && (
              <span className="lm-mag long" title="The biggest cluster below the price: longs that would be liquidated there">
                <i>▼</i> {axisPx(coin, mag.down.price)} <em>{fmtUsd(mag.down.usd)}</em>
              </span>
            )}
          </div>
        )}

        {map && (
          <div className="lm-legend" style={{ bottom: TIME_H + 8 }}>
            <span>Low</span>
            <i className="lm-grad" />
            <span>High</span>
            <em title={`Open-interest history from ${map.sources.filter((s) => s === 'Binance' || s === 'Bybit').join(' + ')}, scaled ×${map.scale.toFixed(2)} to the open interest on ${map.sources.join(', ')}`}>
              estimate · {map.sources.join(' · ')}
            </em>
            <span className="lm-dot-key" title="Liquidations that really happened (Binance, Bybit, OKX) while Crammer was open, last 24 hours — red: longs, green: shorts. When price sweeps a band and dots appear on it, the band was right.">
              <i className="long" />
              <i className="short" /> real liquidations
            </span>
            <em className="lm-hint">scroll to zoom · drag to move · double-click to reset</em>
            <a href="https://www.coinglass.com/pro/futures/LiquidationHeatMap" target="_blank" rel="noreferrer" title="Compare with CoinGlass">
              CoinGlass ↗
            </a>
          </div>
        )}

        {tip}

        {!map && !error && (
          <div className="lm-empty">
            <div className="lm-spinner" />
            Building the {coin} liquidation map…
          </div>
        )}
        {error && !map && <div className="lm-empty err">{error}</div>}
      </div>
    </WindowFrame>
  );
}

function pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, bg: string, fg: string) {
  ctx.font = `600 10px ${MONO}`;
  const w = ctx.measureText(text).width + 12;
  const h = 17;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(x, y - h / 2, w, h, 4);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 6, y + 0.5);
}
