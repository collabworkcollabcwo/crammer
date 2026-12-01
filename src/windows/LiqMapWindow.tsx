import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CoinSearch } from '../components/CoinSearch';
import { fmtPrice, fmtUsd } from '../lib/format';
import { useNow, useSize } from '../lib/hooks';
import { BUCKETS, buildLiqMap, cachedLiqMap, LIQ_RANGES, magnets, type LiqMap, type LiqRange } from '../lib/liqmap';
import { useTicker } from '../lib/market';
import { MONO } from '../lib/theme';
import type { Coin } from '../lib/symbols';
import { WindowFrame } from './WindowFrame';
import { setWinProps, type Win } from './workspace';

const AXIS_W = 66;
const PROF_W = 132;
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
const rgba = (i: number, a = 1) => `rgba(${LUT[i * 4]},${LUT[i * 4 + 1]},${LUT[i * 4 + 2]},${((LUT[i * 4 + 3] / 255) * a).toFixed(3)})`;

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

export function LiqMapWindow({ win, focused }: { win: Win; focused: boolean }) {
  const coin = (win.props.coin ?? 'BTC') as Coin;
  const range = (LIQ_RANGES.includes(win.props.tab as LiqRange) ? win.props.tab : '3D') as LiqRange;
  const [map, setMap] = useState<LiqMap | null>(() => cachedLiqMap(coin, range));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hover, setHover] = useState<Hover>(null);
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

  /* ---------- the heat: drawn when the data or the size changes ---------- */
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
    if (!map) return;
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
    // crisp: every price level a clean line, like an order book
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, 0, 0, cols, BUCKETS, 0, 0, plotW, plotH);
    // a soft vignette at the top and bottom edges
    const g = ctx.createLinearGradient(0, 0, 0, plotH);
    g.addColorStop(0, 'rgba(5,7,11,0.55)');
    g.addColorStop(0.06, 'rgba(5,7,11,0)');
    g.addColorStop(0.94, 'rgba(5,7,11,0)');
    g.addColorStop(1, 'rgba(5,7,11,0.55)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, plotW, plotH);
  }, [map, size.w, size.h, plotW, plotH]);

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
    if (!map) return;

    const cols = map.candles.length;
    const colW = plotW / cols;
    const span = map.hi - map.lo;
    const yOf = (p: number) => (1 - (p - map.lo) / span) * plotH;
    const xOf = (c: number) => (c + 0.5) * colW;
    const axisX = plotW;
    const profX = plotW + AXIS_W;

    // price grid + labels
    ctx.font = `10px ${MONO}`;
    ctx.textBaseline = 'middle';
    const step = niceStep(span, Math.max(3, Math.round(plotH / 70)));
    for (let p = Math.ceil(map.lo / step) * step; p < map.hi; p += step) {
      const y = Math.round(yOf(p)) + 0.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.035)';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.fillStyle = 'rgba(160,170,186,0.75)';
      ctx.fillText(axisPx(coin, p), axisX + 8, y);
    }
    // time labels, on round hours / midnights of the user's own clock
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'center';
    const t0 = map.candles[0].time;
    const tEnd = map.candles[cols - 1].time;
    const everyH = TIME_STEP_H[map.range];
    const d = new Date(t0);
    d.setMinutes(0, 0, 0);
    if (everyH >= 24) d.setHours(0);
    else d.setHours(Math.ceil(d.getHours() / everyH) * everyH);
    let lastX = -999;
    for (; d.getTime() <= tEnd; everyH >= 24 ? d.setDate(d.getDate() + everyH / 24) : d.setHours(d.getHours() + everyH)) {
      const x = xOf((d.getTime() - t0) / map.stepMs);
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

    // candles (the last one follows the live price)
    const bodyW = Math.max(1, Math.min(7, colW * 0.62));
    for (let c = 0; c < cols; c++) {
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

    // the price now
    if (price) {
      const y = Math.round(yOf(price)) + 0.5;
      // a short marker from the latest candle to the tag, not a line through the whole map
      ctx.strokeStyle = 'rgba(47,123,255,0.9)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(xOf(cols - 1) + bodyW, y);
      ctx.lineTo(plotW + 4, y);
      ctx.stroke();
      ctx.setLineDash([]);
      pill(ctx, axisPx(coin, price), axisX + 3, y, LIVE, '#fff');
    }

    // profile: liquidity waiting at each price right now, and how it adds up away from the price
    if (showProfile) {
      const last = (cols - 1) * BUCKETS;
      let max = 0;
      for (let k = 0; k < BUCKETS; k++) max = Math.max(max, map.cells[last + k]);
      const bh = plotH / BUCKETS;
      const room = PROF_W - 14;
      ctx.fillStyle = 'rgba(255,255,255,0.02)';
      ctx.fillRect(profX, 0, PROF_W, plotH);
      for (let k = 0; k < BUCKETS; k++) {
        const v = map.cells[last + k];
        if (v <= 0 || !max) continue;
        const len = (v / max) * room;
        if (len < 0.6) continue;
        ctx.fillStyle = rgba(heat(v, map.norm), 1);
        ctx.fillRect(profX + 4, plotH - (k + 1) * bh, len, Math.max(1, bh - 0.4));
      }
      // cumulative line, outward from the price
      if (price && mag) {
        const kp = Math.floor(((price - map.lo) / span) * BUCKETS);
        const tot = Math.max(mag.above, mag.below) || 1;
        ctx.strokeStyle = 'rgba(255,255,255,0.75)';
        ctx.lineWidth = 1.2;
        for (const dir of [1, -1]) {
          let cum = 0;
          ctx.beginPath();
          ctx.moveTo(profX + 4, yOf(price));
          for (let k = kp; k >= 0 && k < BUCKETS; k += dir) {
            cum += map.cells[last + k];
            ctx.lineTo(profX + 4 + (cum / tot) * room, plotH - (k + 0.5) * bh);
          }
          ctx.stroke();
        }
        ctx.font = `600 10px ${MONO}`;
        ctx.fillStyle = SHORT_C;
        ctx.fillText(`▲ ${fmtUsd(mag.above)}`, profX + 6, 13);
        ctx.fillStyle = LONG_C;
        ctx.fillText(`▼ ${fmtUsd(mag.below)}`, profX + 6, plotH - 6);
      }
    }

    // crosshair
    if (hover) {
      const y = Math.round(hover.y) + 0.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(hover.inProfile ? W : plotW, y);
      if (!hover.inProfile) {
        const x = Math.round(xOf(hover.col)) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, plotH);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      const p = map.lo + (1 - hover.y / plotH) * span;
      pill(ctx, axisPx(coin, p), axisX + 3, y, '#2a313c', '#e9eef5');
    }
  }, [map, size.w, size.h, plotW, plotH, live, price, hover, showProfile, mag, coin]);

  const onMove = (e: React.MouseEvent) => {
    if (!map) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (y < 0 || y > plotH) return setHover(null);
    const k = Math.max(0, Math.min(BUCKETS - 1, Math.floor((1 - y / plotH) * BUCKETS)));
    if (x >= 0 && x < plotW) return setHover({ x, y, col: Math.max(0, Math.min(map.candles.length - 1, Math.floor((x / plotW) * map.candles.length))), k, inProfile: false });
    if (showProfile && x >= plotW + AXIS_W) return setHover({ x, y, col: map.candles.length - 1, k, inProfile: true });
    setHover(null);
  };

  const tip = (() => {
    if (!map || !hover) return null;
    const v = map.cells[hover.col * BUCKETS + hover.k];
    const p = map.lo + ((hover.k + 0.5) / BUCKETS) * (map.hi - map.lo);
    const ref = hover.col === map.candles.length - 1 && live ? live : map.candles[hover.col].close;
    const shorts = p > ref;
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
      <div className="lm" ref={box} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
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
