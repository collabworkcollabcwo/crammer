import { fullMap, toggleFullMap, type FullMapMode } from './fullmap';
import { IconX } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { LOOKBACK_LABEL } from '../lib/volume';
import { CHANGE_CAP, CHANGE_TF_LABEL, CHANGE_TFS, changePct, ensureChanges, keepVolumesFresh, useChangesProgress, volumeOver, type ChangeTf } from '../lib/changes';
import { EMA_COINS, EMA_TF_LABEL, EMA_TFS, emaCoins, emaGap, TREND_BARS, useEmaProgress, watchEma, type EmaState, type EmaTf } from '../lib/emaScan';
import { fmtPct, fmtPrice, fmtUsd } from '../lib/format';
import { mix, useSize } from '../lib/hooks';
import { fundingText, liqTotals, market } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { NOT_MOVERS, topMovers } from '../lib/movers';
import { createStore, useStore } from '../lib/store';
import { meta, useAllCoins, useMyCoins, type Coin, useStocks } from '../lib/symbols';
import { DOWN, UP } from '../lib/theme';
import { AssetDetail, cardRequest } from '../components/AssetCard';
import { capBiggest } from '../lib/treemap';
import { WindowFrame } from './WindowFrame';
import { setWinProps, showChart, type Win } from './workspace';

/**
 * One heatmap, always squares. The view decides which coins and what a square's size means;
 * the timeframe (bottom bar) decides the window everything is measured over.
 */
type View = 'gainers' | 'losers' | 'volume' | 'mcap' | 'liqs' | 'ema' | 'stocks' | 'sgainers' | 'slosers';
const VIEWS: { id: View; label: string; title: string; name: string }[] = [
  { id: 'gainers', label: 'GAINERS', title: 'Top gainers over the timeframe — bigger square = bigger move', name: 'Top gainers' },
  { id: 'losers', label: 'LOSERS', title: 'Top losers over the timeframe — bigger square = bigger drop', name: 'Top losers' },
  { id: 'volume', label: 'VOLUME', title: 'Most traded coins over the timeframe — bigger square = more money traded', name: 'Volume · money traded' },
  { id: 'mcap', label: 'TOP COINS', title: 'The 50 biggest coins by market cap — bigger square = bigger market cap', name: 'Top coins · by market cap' },
  { id: 'liqs', label: 'LIQUIDATIONS', title: 'Liquidations on your coins over the timeframe — bigger square = more liquidated', name: 'Liquidations' },
  { id: 'stocks', label: 'STOCKS', title: 'Tokenized stocks, ETFs and commodities (perpetuals on Binance / Bybit) — bigger square = more money traded', name: 'Stocks & commodities' },
  { id: 'ema', label: '200 EMA', title: 'Top coins whose price is closest to their 200 EMA on the chosen chart timeframe — bigger square = closer', name: 'Near 200 EMA' },
];
const TF_KEY = 'term.maptf.v1';
const EMA_TF_KEY = 'term.mapematf.v1';
const EMA_MODE_KEY = 'term.mapemamode.v1';
type EmaMode = 'spike' | 'approach' | 'crossed' | 'all';
/** volume at least this many times the average candle counts as a spike */
const SPIKE_RVOL = 1.5;
/** only coins this close (%) count as "about to reach it" */
const NEAR_PCT = 8;
const EMA_MODES: { id: EmaMode; label: string; title: string }[] = [
  { id: 'spike', label: 'APPROACH + VOL SPIKE', title: `Heading toward the 200 EMA (within ${NEAR_PCT}%) with volume at least ${SPIKE_RVOL}× the average candle — the setups that tend to reach and test it` },
  { id: 'approach', label: 'APPROACHING', title: `Not there yet, but closer to the 200 EMA than ${TREND_BARS} candles ago — about to test it` },
  { id: 'crossed', label: 'JUST CROSSED ↑', title: `Was below the 200 EMA ${TREND_BARS} candles ago and is above it now (breakouts only)` },
  { id: 'all', label: 'ALL', title: 'Every coin, closest to the 200 EMA first' },
];
const STATE_TEXT: Record<EmaState, (above: boolean) => string> = {
  approach: (above) => (above ? '↓ falling to EMA' : '↑ rising to EMA'),
  crossed: (above) => (above ? 'broke above' : 'broke below'),
  away: (above) => (above ? 'moving up, away' : 'moving down, away'),
};
/** distance from the EMA (in %) that gets the full color */
const EMA_CAP = 3;

/* The order of the view buttons is the user's: they drag a button to where they want it. */
const ORDER_KEY = 'term.mapviews.v1';
function loadOrder(): View[] {
  const all = VIEWS.map((v) => v.id);
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(ORDER_KEY) ?? '[]');
    const saved = Array.isArray(raw) ? [...new Set(raw)].filter((v): v is View => all.includes(v as View)) : [];
    // views added in a later version go to the end
    return [...saved, ...all.filter((v) => !saved.includes(v))];
  } catch {
    return all;
  }
}
const viewOrder = createStore({ order: loadOrder() });
viewOrder.subscribe(() => localStorage.setItem(ORDER_KEY, JSON.stringify(viewOrder.get().order)));
const TF_MS: Record<ChangeTf, number> = { '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000, '24h': 86_400_000 };
const TILES_DEFAULT = 40;
const TOP_COINS_DEFAULT = 50;
const MAP_GAP = 2;
const MAP_BAR = 24; // legend bar under the squares
const PCT_CAP_BIG = 8; // 24h color range for the volume / market-cap views (big coins move less)

interface Hover {
  x: number;
  y: number;
  lines: { k: string; v: string; cls?: string }[];
  title: string;
}

function viewOf(tab: string | undefined): View {
  // older saved layouts used 'market' / 'liq'
  if (tab === 'liq') return 'liqs';
  return VIEWS.some((v) => v.id === tab) ? (tab as View) : 'gainers';
}

export function HeatmapWindow({ win, focused }: { win: Win; focused: boolean }) {
  const view = viewOf(win.props.tab);
  const [tf, setTfState] = useState<ChangeTf>(() => {
    const saved = localStorage.getItem(TF_KEY) as ChangeTf | null;
    return saved && CHANGE_TFS.includes(saved) ? saved : '24h';
  });
  const setTf = (t: ChangeTf) => {
    localStorage.setItem(TF_KEY, t);
    setTfState(t);
  };
  // the 200 EMA view has its own timeframes: the chart timeframe the EMA is taken from
  const [emaTf, setEmaTfState] = useState<EmaTf>(() => {
    const saved = localStorage.getItem(EMA_TF_KEY) as EmaTf | null;
    return saved && EMA_TFS.includes(saved) ? saved : '1h';
  });
  const setEmaTf = (t: EmaTf) => {
    localStorage.setItem(EMA_TF_KEY, t);
    setEmaTfState(t);
  };
  const [emaMode, setEmaModeState] = useState<EmaMode>(() => {
    const saved = localStorage.getItem(EMA_MODE_KEY) as EmaMode | null;
    return saved && EMA_MODES.some((m) => m.id === saved) ? saved : 'spike';
  });
  const setEmaMode = (m: EmaMode) => {
    localStorage.setItem(EMA_MODE_KEY, m);
    setEmaModeState(m);
  };
  const [bodyRef, size] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<Hover | null>(null);
  /** a stock that was clicked: shown big, with what it is, in place of the map */
  const [focus, setFocus] = useState<Coin | null>(null);
  const tickers = useStore(market, (s) => s.tickers);
  // another view or timeframe goes back to the map
  useEffect(() => setFocus(null), [view]);
  // right-click → Open card
  useEffect(() => cardRequest.subscribe(() => {
    const r = cardRequest.get();
    if (r.target === win.id && r.coin) setFocus(r.coin);
  }), [win.id]);

  const toolbar = (
    <>
      <ViewTabs view={view} onPick={(v) => setWinProps(win.id, { tab: v })} />
      {view !== 'ema' && (
        <div className="seg map-tf" title="Timeframe: everything on the map is measured over this window">
          {CHANGE_TFS.map((t) => (
            <button key={t} className={tf === t ? 'on' : ''} onClick={() => setTf(t)}>
              {CHANGE_TF_LABEL[t]}
            </button>
          ))}
        </div>
      )}
    </>
  );

  return (
    <WindowFrame win={win} focused={focused} code="HM" title={`${VIEWS.find((v) => v.id === view)!.name} · ${view === 'ema' ? EMA_TF_LABEL[emaTf] : CHANGE_TF_LABEL[tf]}`} toolbar={toolbar}>
      {view === 'ema' && (
        // the 200 EMA view has two rows of choices: they get their own bar, so none is pushed out of sight
        <div className="hm-subbar">
          <div className="seg map-tf" title="Chart timeframe the 200 EMA is taken from">
            {EMA_TFS.map((t) => (
              <button key={t} className={emaTf === t ? 'on' : ''} onClick={() => setEmaTf(t)}>
                {EMA_TF_LABEL[t]}
              </button>
            ))}
          </div>
          <div className="seg">
            {EMA_MODES.map((m) => (
              <button key={m.id} className={emaMode === m.id ? 'on' : ''} title={m.title} onClick={() => setEmaMode(m.id)}>
                {m.label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className={`hm hm-map ${view === 'ema' ? 'below-subbar' : ''}`} ref={bodyRef} onMouseLeave={() => setHover(null)}>
        {focus ? (
          <AssetDetail coin={focus} onBack={() => setFocus(null)} pct={changePct(focus, tf, tickers[focus])} tfLabel={CHANGE_TF_LABEL[tf]} />
        ) : (
          size.w > 0 && <MarketMap w={size.w} h={size.h} view={view} tf={tf} emaTf={emaTf} emaMode={emaMode} setHover={setHover} onFocus={(c) => (setHover(null), setFocus(c))} />
        )}
        {hover && (
          <div className="tip" style={{ left: Math.min(hover.x + 14, size.w - 210), top: Math.min(hover.y + 14, size.h - 160) }}>
            <div className="tip-title">{hover.title}</div>
            {hover.lines.map((l) => (
              <div key={l.k} className="tip-row">
                <span>{l.k}</span>
                <b className={l.cls}>{l.v}</b>
              </div>
            ))}
          </div>
        )}
      </div>
    </WindowFrame>
  );
}

/* ---------------- view buttons: click to switch, drag to reorder ---------------- */

function ViewTabs({ view, onPick }: { view: View; onPick: (v: View) => void }) {
  const order = useStore(viewOrder, (s) => s.order);
  const [dragging, setDragging] = useState<View | null>(null);
  const box = useRef<HTMLDivElement>(null);
  /** a drag that just ended must not also count as a click on the button */
  const justDragged = useRef(false);

  const onDown = (id: View) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const startX = e.clientX;
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved) {
        if (Math.abs(ev.clientX - startX) < 5) return;
        moved = true;
        setDragging(id);
      }
      const cur = viewOrder.get().order;
      const from = cur.indexOf(id);
      const btns = [...(box.current?.querySelectorAll<HTMLElement>('button[data-view]') ?? [])];
      // step past a neighbour once the pointer crosses its middle
      let to = from;
      btns.forEach((b, i) => {
        const r = b.getBoundingClientRect();
        const mid = r.left + r.width / 2;
        if (i > from && ev.clientX > mid) to = Math.max(to, i);
        if (i < from && ev.clientX < mid) to = Math.min(to, i);
      });
      if (to === from) return;
      const next = cur.filter((v) => v !== id);
      next.splice(to, 0, id);
      viewOrder.set({ order: next });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (!moved) return;
      setDragging(null);
      justDragged.current = true;
      setTimeout(() => (justDragged.current = false), 0);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div className={`seg map-views ${dragging ? 'reordering' : ''}`} ref={box}>
      {order.map((id) => {
        const v = VIEWS.find((x) => x.id === id)!;
        return (
          <button
            key={id}
            data-view={id}
            className={`${view === id ? 'on' : ''} ${dragging === id ? 'dragging' : ''}`}
            title={`${v.title}\nDrag to reorder`}
            onPointerDown={onDown(id)}
            onClick={() => !justDragged.current && onPick(id)}
          >
            {v.label}
          </button>
        );
      })}
    </div>
  );
}

/* ---------------- layout ---------------- */

interface Rect {
  coin: Coin;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Squarified treemap: keeps tiles as close to square as possible. */
function squarify(items: { coin: Coin; value: number }[], W: number, H: number): Rect[] {
  const out: Rect[] = [];
  const total = items.reduce((a, b) => a + b.value, 0);
  if (!total || W <= 0 || H <= 0) return out;
  const scale = (W * H) / total;
  const areas = items.map((it) => it.value * scale);
  let x = 0;
  let y = 0;
  let w = W;
  let h = H;
  let i = 0;
  const worst = (row: number[], side: number) => {
    const sum = row.reduce((a, b) => a + b, 0);
    let m = 0;
    for (const r of row) m = Math.max(m, (side * side * r) / (sum * sum), (sum * sum) / (side * side * r));
    return m;
  };
  while (i < areas.length) {
    const side = Math.min(w, h);
    let row = [areas[i]];
    let j = i + 1;
    while (j < areas.length) {
      const next = [...row, areas[j]];
      if (worst(next, side) > worst(row, side)) break;
      row = next;
      j++;
    }
    const sum = row.reduce((a, b) => a + b, 0);
    if (w >= h) {
      const cw = sum / h;
      let cy = y;
      row.forEach((a, k) => {
        out.push({ coin: items[i + k].coin, x, y: cy, w: cw, h: a / cw });
        cy += a / cw;
      });
      x += cw;
      w -= cw;
    } else {
      const rh = sum / w;
      let cx = x;
      row.forEach((a, k) => {
        out.push({ coin: items[i + k].coin, x: cx, y, w: a / rh, h: rh });
        cx += a / rh;
      });
      y += rh;
      h -= rh;
    }
    i = j;
  }
  return out;
}

/** Diverging red ↔ green around a neutral grey; `cap` % gets the full color. */
function pctColor(pct: number, cap: number) {
  const t = Math.min(1, Math.abs(pct) / cap);
  if (Math.abs(pct) < cap * 0.006) return '#262c35';
  return mix('#1f2530', pct > 0 ? UP : DOWN, 0.28 + 0.72 * t);
}

/* ---------------- the map ---------------- */

function MarketMap({ w, h, view, tf, emaTf, emaMode, setHover, onFocus, limit, afterChart }: { w: number; h: number; view: View; tf: ChangeTf; emaTf: EmaTf; emaMode: EmaMode; setHover: (h: Hover | null) => void; onFocus: (c: Coin) => void; limit?: number; afterChart?: () => void }) {
  const TILES = limit ?? TILES_DEFAULT;
  const TOP_COINS = limit ?? TOP_COINS_DEFAULT;
  const supply = useSupply();
  const tickers = useStore(market, (s) => s.tickers);
  const funding = useStore(market, (s) => s.funding);
  const liqs = useStore(market, (s) => s.liqs);
  const myCoins = useMyCoins();
  const crypto = useAllCoins();
  const stocks = useStocks();
  const progress = useChangesProgress();
  const emaProgress = useEmaProgress();
  const isEma = view === 'ema';
  const movers = view === 'gainers' || view === 'losers' || view === 'sgainers' || view === 'slosers';
  // movers and volume re-rank every 2s so the map follows the market; market cap barely changes
  const slot = Math.floor(Date.now() / (view === 'mcap' ? 30_000 : 2_000));
  const haveData = Object.keys(tickers).length > 0 && crypto.length > 3;
  const tfName = isEma ? EMA_TF_LABEL[emaTf] : CHANGE_TF_LABEL[tf];
  // a +200% day and a +3% five minutes both deserve the full green → the color range follows the window
  const cap = isEma ? EMA_CAP : tf === '24h' && !movers ? PCT_CAP_BIG : CHANGE_CAP[tf];
  const gapOf = (c: Coin) => emaGap(c, emaTf, tickers[c]?.last);

  const pctOf = (c: Coin) => changePct(c, tf, tickers[c]);
  const volOf = (c: Coin) => volumeOver(c, tf, tickers[c]);
  const capOf = (c: Coin) => marketCap(supply, c, tickers[c]?.last) ?? 0;
  const liqOf = (c: Coin) => liqTotals(liqs, c, Date.now() - TF_MS[tf]);

  // short windows need our own price/volume history — start loading it the first time one is picked
  useEffect(() => {
    if (tf !== '24h' && view !== 'liqs' && view !== 'ema') ensureChanges();
  }, [tf, view]);
  // the 200 EMA of a timeframe is loaded, and rolled forward at each candle close, while its view is open
  useEffect(() => (isEma ? watchEma(emaTf) : undefined), [isEma, emaTf]);
  // volumes are kept fresh while a view that shows them (size or tooltip) is open
  useEffect(() => (view === 'volume' || view === 'mcap' ? keepVolumesFresh(tf) : view === 'gainers' || view === 'losers' ? keepVolumesFresh(tf, 5 * 60_000) : undefined), [view, tf]);

  const rects = useMemo(() => {
    let coins: Coin[];
    let sizeOf: (c: Coin) => number;
    let floor = 0.03;
    if (view === 'gainers' || view === 'losers') {
      coins = topMovers(view as 'gainers' | 'losers', tickers, crypto, supply, TILES, [], pctOf);
      sizeOf = (c) => Math.pow(Math.abs(pctOf(c) ?? 0), 0.5);
      floor = 0.12;
    } else if (view === 'volume') {
      // the most traded coins over the window; dampened so the small ones stay readable next to BTC
      const pool = crypto.filter((c) => tickers[c] && !NOT_MOVERS.has(c) && (volOf(c)?.usd ?? 0) > 0);
      coins = pool.sort((a, b) => volOf(b)!.usd - volOf(a)!.usd).slice(0, TILES);
      sizeOf = (c) => Math.pow(volOf(c)?.usd ?? 0, 0.6);
    } else if (view === 'mcap') {
      coins = topMovers('mcap', tickers, crypto, supply, TOP_COINS);
      sizeOf = (c) => Math.pow(capOf(c), 0.5);
    } else if (view === 'sgainers' || view === 'slosers') {
      // stocks that rose / fell over the timeframe, biggest move first
      const up = view === 'sgainers';
      coins = stocks
        .filter((c) => (tickers[c]?.quoteVol24 ?? 0) > 0 && (pctOf(c) ?? 0) !== 0 && (pctOf(c)! > 0) === up)
        .sort((a, b) => Math.abs(pctOf(b)!) - Math.abs(pctOf(a)!))
        .slice(0, TILES);
      sizeOf = (c) => Math.pow(Math.abs(pctOf(c) ?? 0), 0.5);
      floor = 0.12;
    } else if (view === 'stocks') {
      // the most traded tokenized stocks / ETFs / commodities; colour = move over the timeframe
      coins = stocks
        .filter((c) => (tickers[c]?.quoteVol24 ?? 0) > 0 && pctOf(c) != null)
        .sort((a, b) => tickers[b]!.quoteVol24 - tickers[a]!.quoteVol24)
        .slice(0, TOP_COINS);
      sizeOf = (c) => Math.pow(tickers[c]!.quoteVol24, 0.45);
    } else if (view === 'ema') {
      // the coins trading closest to their 200 EMA; the closer, the bigger
      const dist = (c: Coin) => Math.abs(gapOf(c)?.pct ?? Infinity);
      coins = emaCoins(emaTf)
        .filter((c) => {
          const g = gapOf(c);
          if (!g) return false;
          if (emaMode === 'spike') return g.state === 'approach' && g.rvol >= SPIKE_RVOL && Math.abs(g.pct) <= NEAR_PCT;
          // "just crossed" = broke out above the EMA; breakdowns below it are left out
          if (emaMode === 'crossed') return g.state === 'crossed' && g.pct > 0;
          return emaMode === 'all' || g.state === emaMode;
        })
        .sort((a, b) => dist(a) - dist(b))
        .slice(0, TILES);
      // closer = bigger; in the spike view more volume also = bigger
      sizeOf = (c) => (emaMode === 'spike' ? Math.sqrt(gapOf(c)!.rvol) : 1) / (dist(c) + 0.3);
      floor = 0.1;
    } else {
      // liquidations are tracked for your coins
      coins = myCoins.filter((c) => liqOf(c).total > 0).sort((a, b) => liqOf(b).total - liqOf(a).total);
      sizeOf = (c) => Math.pow(liqOf(c).total, 0.6);
      floor = 0.08;
    }
    const top = Math.max(...coins.map(sizeOf), 0) || 1;
    const items = capBiggest(coins.map((c) => ({ coin: c, value: Math.max(sizeOf(c), top * floor) })).sort((a, b) => b.value - a.value));
    return squarify(items, w, h - MAP_BAR);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w, h, view, tf, emaTf, emaMode, slot, haveData, stocks.length, myCoins.join(','), crypto.length, Object.keys(supply).length > 0, progress.version, emaProgress.version, view === 'liqs' ? liqs.length : 0]);

  if (!haveData) return <div className="empty loading">Loading the market…</div>;

  const loadingTf = !isEma && tf !== '24h' && view !== 'liqs' && view !== 'mcap' && (progress.loading || progress.loaded === 0);
  const emptyMsg = isEma
    ? emaProgress.loaded > 0 && !emaProgress.loading
      ? emaMode === 'spike'
        ? `No coin is heading to its 200 EMA on the ${EMA_TF_LABEL[emaTf]} chart with a volume spike (≥ ${SPIKE_RVOL}×) right now — APPROACHING shows them without the volume condition`
        : `No coin is ${emaMode === 'crossed' ? 'crossing' : 'heading toward'} its 200 EMA on the ${EMA_TF_LABEL[emaTf]} chart right now`
      : `Working out the 200 EMA on the ${tfName} chart for the ${EMA_COINS} most traded coins… ${emaProgress.loaded}/${emaProgress.total || EMA_COINS}`
    : view === 'liqs'
      ? `No liquidations on your coins in the last ${tfName}`
      : loadingTf
        ? `Loading ${tfName} data for every coin… ${progress.loaded}/${progress.total || '…'}`
        : view === 'mcap'
          ? 'Loading market caps…'
          : `No ${view === 'losers' ? 'losers' : view === 'volume' ? 'volume' : 'gainers'} over ${tfName} right now`;

  // what the color means for one coin, as a signed value on the same ±cap scale
  const colorVal = (c: Coin): number | null => {
    if (isEma) {
      // the side is what matters (green above the EMA, red below); it only fades to grey right on the line
      const g = gapOf(c);
      if (!g) return null;
      return Math.abs(g.pct) < 0.02 ? 0 : Math.sign(g.pct) * cap * (0.45 + 0.55 * Math.min(1, Math.abs(g.pct) / cap));
    }
    if (view !== 'liqs') return pctOf(c);
    const l = liqOf(c);
    return l.total ? ((l.short - l.long) / l.total) * cap : 0; // shorts wiped → green, longs wiped → red
  };

  return (
    <>
      <div className="map">
        {rects.length === 0 && <div className={`empty ${/^(Loading|Working out)/.test(emptyMsg) ? 'loading' : ''}`}>{emptyMsg}</div>}
        {rects.map((r) => {
          const t = tickers[r.coin];
          const pct = pctOf(r.coin);
          const cv = colorVal(r.coin);
          const vol = volOf(r.coin);
          const liq = view === 'liqs' ? liqOf(r.coin) : null;
          const mc = marketCap(supply, r.coin, t?.last);
          const minSide = Math.min(r.w, r.h);
          const big = r.w > 70 && r.h > 46;
          // the name is as big as the square allows, and never wider than it (a long name gets a smaller size, not cut off)
          const fs = Math.max(9, Math.min(26, minSide / 4, (r.w - 8) / (String(r.coin).length * 0.7)));
          const pctText = pct == null ? '…' : fmtPct(pct);
          const gap = isEma ? gapOf(r.coin) : null;
          // the headline number under the coin name: what this view is about
          // a small square has room for one number: the % move, whatever the view
          const headline = gap ? fmtPct(gap.pct) : !big && (view === 'volume' || view === 'mcap' || view === 'stocks') ? pctText : view === 'volume' ? fmtUsd(vol?.usd) : view === 'mcap' ? fmtUsd(mc) : liq ? fmtUsd(liq.total) : pctText;
          const second = gap
            ? STATE_TEXT[gap.state](gap.pct >= 0)
            : view === 'volume' || view === 'mcap'
              ? (big ? pctText : '')
              : liq
                ? `L ${fmtUsd(liq.long, 0)} · S ${fmtUsd(liq.short, 0)}`
                : fmtPrice(r.coin, t?.last);
          // top coins also say how much money was traded, wherever the square has room for one more line
          const headFs = Math.max(9, fs * 0.6);
          const volFs = Math.max(9, fs * 0.5);
          const volText =
            view === 'mcap' && r.h >= (fs + headFs + volFs) * 1.15 + 2
              ? [`Vol ${vol ? fmtUsd(vol.usd) : '…'}`, `V ${vol ? fmtUsd(vol.usd) : '…'}`].find((s) => s.length * volFs * 0.62 <= r.w - 4)
              : undefined;
          const roomForSecond = !volText || r.h >= (fs + headFs + volFs + Math.max(9, fs * 0.45)) * 1.15 + 2;
          return (
            <div
              key={r.coin}
              data-coin={r.coin}
              className="map-tile"
              style={{ left: r.x, top: r.y, width: Math.max(0, r.w - MAP_GAP), height: Math.max(0, r.h - MAP_GAP), background: cv == null ? '#262c35' : pctColor(cv, cap) }}
              // stocks, indexes and commodities open their card (tile + what it is); coins go straight to the chart
              onClick={(e) => {
                if (meta(r.coin).asset !== 'crypto' && !e.shiftKey) return onFocus(r.coin);
                showChart(r.coin, isEma ? emaTf : undefined, e.shiftKey);
                afterChart?.();
              }}
              onMouseMove={(e) => {
                const box = (e.currentTarget.closest('.hm') as HTMLElement).getBoundingClientRect();
                const f = funding[r.coin];
                const d = t?.chgPct ?? 0;
                const lines: Hover['lines'] = [{ k: 'Price', v: fmtPrice(r.coin, t?.last) }];
                if (gap) {
                  lines.push(
                    { k: `200 EMA · ${tfName} chart`, v: fmtPrice(r.coin, gap.ema) },
                    { k: gap.pct >= 0 ? 'Price above EMA by' : 'Price below EMA by', v: fmtPct(Math.abs(gap.pct), 2, false), cls: gap.pct >= 0 ? 'up' : 'down' },
                    { k: `${TREND_BARS} candles ago`, v: gap.prevPct == null ? '—' : `${gap.prevPct >= 0 ? 'above' : 'below'} by ${fmtPct(Math.abs(gap.prevPct), 2, false)}` },
                    { k: 'Heading', v: STATE_TEXT[gap.state](gap.pct >= 0) },
                    { k: `RVOL (this candle vs ${LOOKBACK_LABEL[emaTf]})`, v: `${gap.rvol.toFixed(2)}×`, cls: gap.rvol >= SPIKE_RVOL ? 'up' : undefined },
                  );
                } else if (tf !== '24h') lines.push({ k: `${tfName} change`, v: pctText, cls: (pct ?? 0) >= 0 ? 'up' : 'down' });
                lines.push({ k: '24h change', v: fmtPct(d), cls: d >= 0 ? 'up' : 'down' });
                if (liq) {
                  lines.push({ k: `Longs liquidated ${tfName}`, v: fmtUsd(liq.long), cls: 'down' }, { k: `Shorts liquidated ${tfName}`, v: fmtUsd(liq.short), cls: 'up' });
                } else {
                  lines.push({ k: `Traded ${tfName}`, v: vol ? fmtUsd(vol.usd) : 'loading…' });
                  if (vol?.buy != null && vol.usd > 0) {
                    lines.push({ k: 'Bought', v: `${fmtUsd(vol.buy)} (${((vol.buy / vol.usd) * 100).toFixed(0)}%)`, cls: 'up' }, { k: 'Sold', v: `${fmtUsd(vol.usd - vol.buy)} (${(100 - (vol.buy / vol.usd) * 100).toFixed(0)}%)`, cls: 'down' });
                  }
                }
                lines.push({ k: 'Market cap', v: fmtUsd(mc) }, { k: 'Funding', v: fundingText(f), cls: f && f.rate < 0 ? 'down' : undefined });
                setHover({ x: e.clientX - box.left, y: e.clientY - box.top, title: `${r.coin}${meta(r.coin).name !== r.coin ? ` · ${meta(r.coin).name}` : ''}`, lines });
              }}
            >
              {r.w > 26 && r.h > 16 && (
                <div className="map-label" style={{ fontSize: fs }}>
                  <b>{r.coin}</b>
                  {r.h >= (fs + headFs) * 1.12 + 2 && r.w > 30 && <span style={{ fontSize: headFs }}>{headline}</span>}
                  {volText && <i style={{ fontSize: volFs }}>{volText}</i>}
                  {big && roomForSecond && <i style={{ fontSize: Math.max(9, fs * 0.45) }}>{second}</i>}
                  {big && r.h > 64 && movers && mc != null && <i style={{ fontSize: Math.max(9, fs * 0.42) }}>MC {fmtUsd(mc)}</i>}
                  {gap && r.h > 46 && r.w > 50 && <i style={{ fontSize: Math.max(9, fs * 0.42) }}>Vol {gap.rvol.toFixed(1)}×</i>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="hm-legend map-legend">
        <span className="muted">{isEma ? 'price is' : `${tfName} color:`}</span>
        {isEma ? (
          <>
            <span className="map-sw" style={{ background: pctColor(-cap, cap) }}>
              below the EMA
            </span>
            <span className="map-sw" style={{ background: pctColor(cap, cap) }}>
              above the EMA
            </span>
          </>
        ) : view === 'liqs' ? (
          <>
            <span className="map-sw" style={{ background: pctColor(-cap, cap) }}>
              longs wiped
            </span>
            <span className="map-sw" style={{ background: pctColor(cap, cap) }}>
              shorts wiped
            </span>
          </>
        ) : (
          [-1, -0.5, 0, 0.5, 1]
            .map((k) => +(k * cap).toFixed(1))
            .map((p) => (
              <span key={p} className="map-sw" style={{ background: pctColor(p, cap) }}>
                {p > 0 ? `+${p}` : p}%
              </span>
            ))
        )}
        <span className="muted map-note">
          {loadingTf && rects.length > 0 ? `loading ${tfName} data ${progress.loaded}/${progress.total} · ` : ''}
          {isEma ? `${EMA_COINS} most traded coins · % = distance from the 200 EMA on the ${tfName} chart · ` : ''}
          square size = {isEma ? 'how close' : movers ? 'size of the move' : view === 'volume' ? `money traded in ${tfName}` : view === 'mcap' ? `market cap · Vol = money traded in ${tfName}` : `liquidated in ${tfName}`} · click a square to chart it
        </span>
      </div>
    </>
  );
}

/* ---------------- the whole screen as one heatmap (top bar: Crypto map / Stock map) ---------------- */

export { fullMap, toggleFullMap, type FullMapMode };

type FullView = View | 'split';
const FULL_VIEWS: Record<FullMapMode, FullView[]> = { crypto: ['split', 'mcap', 'gainers', 'losers', 'volume'], stocks: ['split', 'stocks', 'sgainers', 'slosers'] };
const FULL_LABEL: Partial<Record<FullView, string>> = { split: 'GAINERS | LOSERS', mcap: 'TOP COINS', gainers: 'GAINERS', losers: 'LOSERS', volume: 'VOLUME', stocks: 'ALL', sgainers: 'GAINERS', slosers: 'LOSERS' };
/** the two halves of the split view */
const SPLIT: Record<FullMapMode, [View, View]> = { crypto: ['gainers', 'losers'], stocks: ['sgainers', 'slosers'] };
const FULL_LIMIT: Record<FullMapMode, number> = { crypto: 150, stocks: 500 };

export function FullScreenMap() {
  const mode = useStore(fullMap, (s) => s.mode);
  return mode ? <FullMap key={mode} mode={mode} /> : null;
}

function FullMap({ mode }: { mode: FullMapMode }) {
  const [view, setView] = useState<FullView>(FULL_VIEWS[mode][0]);
  const [tf, setTfState] = useState<ChangeTf>(() => {
    const saved = localStorage.getItem(TF_KEY) as ChangeTf | null;
    return saved && CHANGE_TFS.includes(saved) ? saved : '24h';
  });
  const setTf = (t: ChangeTf) => {
    localStorage.setItem(TF_KEY, t);
    setTfState(t);
  };
  const [bodyRef, size] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<Hover | null>(null);
  const [focus, setFocus] = useState<Coin | null>(null);
  const tickers = useStore(market, (s) => s.tickers);
  const close = () => fullMap.set({ mode: null });
  useEffect(() => cardRequest.subscribe(() => {
    const r = cardRequest.get();
    if (r.target === 'fullmap' && r.coin) setFocus(r.coin);
  }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !focus && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focus]);

  return (
    <div className="fullmap">
      <div className="fullmap-bar">
        <b className="fullmap-title">{mode === 'crypto' ? 'Crypto heatmap' : 'Stocks, ETFs, indexes & commodities'}</b>
        <div className="seg">
          <button className={mode === 'crypto' ? 'on' : ''} onClick={() => fullMap.set({ mode: 'crypto' })}>
            CRYPTO
          </button>
          <button className={mode === 'stocks' ? 'on' : ''} onClick={() => fullMap.set({ mode: 'stocks' })}>
            STOCKS
          </button>
        </div>
        {FULL_VIEWS[mode].length > 1 && (
          <div className="seg">
            {FULL_VIEWS[mode].map((v) => (
              <button key={v} className={view === v ? 'on' : ''} onClick={() => (setFocus(null), setView(v))}>
                {FULL_LABEL[v]}
              </button>
            ))}
          </div>
        )}
        <div className="seg map-tf" title="Timeframe: everything on the map is measured over this window">
          {CHANGE_TFS.map((t) => (
            <button key={t} className={tf === t ? 'on' : ''} onClick={() => setTf(t)}>
              {CHANGE_TF_LABEL[t]}
            </button>
          ))}
        </div>
        <button className="fullmap-close" onClick={close} title="Back to the terminal (Esc)">
          <IconX size={13} stroke={2} /> Back to terminal
        </button>
      </div>
      <div className="hm hm-map fullmap-body" ref={bodyRef} onMouseLeave={() => setHover(null)}>
        {focus ? (
          <AssetDetail coin={focus} onBack={() => setFocus(null)} pct={changePct(focus, tf, tickers[focus])} tfLabel={CHANGE_TF_LABEL[tf]} />
        ) : (
          size.w > 0 &&
          (view === 'split' ? (
            // gainers on the left, losers on the right
            SPLIT[mode].map((v, i) => (
              <div key={v} className="fullmap-half" style={{ left: i ? size.w / 2 : 0, width: size.w / 2 }}>
                <div className={`fullmap-half-head ${i ? 'down' : 'up'}`}>{i ? '▼ Losers' : '▲ Gainers'}</div>
                <div className="fullmap-half-map">
                  <MarketMap w={size.w / 2} h={size.h - 22} view={v} tf={tf} emaTf="1h" emaMode="all" setHover={setHover} onFocus={(c) => (setHover(null), setFocus(c))} limit={mode === 'crypto' ? 75 : 120} afterChart={close} />
                </div>
              </div>
            ))
          ) : (
            <MarketMap w={size.w} h={size.h} view={view} tf={tf} emaTf="1h" emaMode="all" setHover={setHover} onFocus={(c) => (setHover(null), setFocus(c))} limit={FULL_LIMIT[mode]} afterChart={close} />
          ))
        )}
        {hover && (
          <div className="tip" style={{ left: Math.min(hover.x + 14, size.w - 210), top: Math.min(hover.y + 14, size.h - 160) }}>
            <div className="tip-title">{hover.title}</div>
            {hover.lines.map((l) => (
              <div key={l.k} className="tip-row">
                <span>{l.k}</span>
                <b className={l.cls}>{l.v}</b>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
