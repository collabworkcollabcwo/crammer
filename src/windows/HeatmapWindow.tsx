import { useEffect, useMemo, useRef, useState } from 'react';
import { CHANGE_CAP, CHANGE_TF_LABEL, CHANGE_TFS, changePct, ensureChanges, keepVolumesFresh, useChangesProgress, volumeOver, type ChangeTf } from '../lib/changes';
import { fmtPct, fmtPrice, fmtUsd } from '../lib/format';
import { mix, useSize } from '../lib/hooks';
import { liqTotals, market } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { NOT_MOVERS, topMovers } from '../lib/movers';
import { createStore, useStore } from '../lib/store';
import { meta, useAllCoins, useMyCoins, type Coin } from '../lib/symbols';
import { DOWN, UP } from '../lib/theme';
import { WindowFrame } from './WindowFrame';
import { setWinProps, showChart, type Win } from './workspace';

/**
 * One heatmap, always squares. The view decides which coins and what a square's size means;
 * the timeframe (bottom bar) decides the window everything is measured over.
 */
type View = 'gainers' | 'losers' | 'volume' | 'mcap' | 'liqs';
const VIEWS: { id: View; label: string; title: string; name: string }[] = [
  { id: 'gainers', label: 'GAINERS', title: 'Top gainers over the timeframe — bigger square = bigger move', name: 'Top gainers' },
  { id: 'losers', label: 'LOSERS', title: 'Top losers over the timeframe — bigger square = bigger drop', name: 'Top losers' },
  { id: 'volume', label: 'VOLUME', title: 'Most traded coins over the timeframe — bigger square = more money traded', name: 'Volume · money traded' },
  { id: 'mcap', label: 'TOP COINS', title: 'The 50 biggest coins by market cap — bigger square = bigger market cap', name: 'Top coins · by market cap' },
  { id: 'liqs', label: 'LIQUIDATIONS', title: 'Liquidations on your coins over the timeframe — bigger square = more liquidated', name: 'Liquidations' },
];
const TF_KEY = 'term.maptf.v1';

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
const TILES = 40;
const TOP_COINS = 50;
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
  const [bodyRef, size] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<Hover | null>(null);

  const toolbar = (
    <>
      <ViewTabs view={view} onPick={(v) => setWinProps(win.id, { tab: v })} />
      <div className="seg map-tf" title="Timeframe: everything on the map is measured over this window">
        {CHANGE_TFS.map((t) => (
          <button key={t} className={tf === t ? 'on' : ''} onClick={() => setTf(t)}>
            {CHANGE_TF_LABEL[t]}
          </button>
        ))}
      </div>
    </>
  );

  return (
    <WindowFrame win={win} focused={focused} code="HM" title={`${VIEWS.find((v) => v.id === view)!.name} · ${CHANGE_TF_LABEL[tf]}`} toolbar={toolbar}>
      <div className="hm hm-map" ref={bodyRef} onMouseLeave={() => setHover(null)}>
        {size.w > 0 && <MarketMap w={size.w} h={size.h} view={view} tf={tf} setHover={setHover} />}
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

function MarketMap({ w, h, view, tf, setHover }: { w: number; h: number; view: View; tf: ChangeTf; setHover: (h: Hover | null) => void }) {
  const supply = useSupply();
  const tickers = useStore(market, (s) => s.tickers);
  const funding = useStore(market, (s) => s.funding);
  const liqs = useStore(market, (s) => s.liqs);
  const myCoins = useMyCoins();
  const crypto = useAllCoins();
  const progress = useChangesProgress();
  const movers = view === 'gainers' || view === 'losers';
  // movers and volume re-rank every 10s so the map follows the market; market cap barely changes
  const slot = Math.floor(Date.now() / (view === 'mcap' ? 30_000 : 10_000));
  const haveData = Object.keys(tickers).length > 0 && crypto.length > 3;
  const tfName = CHANGE_TF_LABEL[tf];
  // a +200% day and a +3% five minutes both deserve the full green → the color range follows the window
  const cap = tf === '24h' && !movers ? PCT_CAP_BIG : CHANGE_CAP[tf];

  const pctOf = (c: Coin) => changePct(c, tf, tickers[c]);
  const volOf = (c: Coin) => volumeOver(c, tf, tickers[c]);
  const capOf = (c: Coin) => marketCap(supply, c, tickers[c]?.last) ?? 0;
  const liqOf = (c: Coin) => liqTotals(liqs, c, Date.now() - TF_MS[tf]);

  // short windows need our own price/volume history — start loading it the first time one is picked
  useEffect(() => {
    if (tf !== '24h' && view !== 'liqs') ensureChanges();
  }, [tf, view]);
  // volumes are refreshed once a minute while a view that shows them is open
  useEffect(() => (view === 'volume' || view === 'mcap' ? keepVolumesFresh(tf) : undefined), [view, tf]);

  const rects = useMemo(() => {
    let coins: Coin[];
    let sizeOf: (c: Coin) => number;
    let floor = 0.03;
    if (movers) {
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
    } else {
      // liquidations are tracked for your coins
      coins = myCoins.filter((c) => liqOf(c).total > 0).sort((a, b) => liqOf(b).total - liqOf(a).total);
      sizeOf = (c) => Math.pow(liqOf(c).total, 0.6);
      floor = 0.08;
    }
    const top = Math.max(...coins.map(sizeOf), 0) || 1;
    const items = coins.map((c) => ({ coin: c, value: Math.max(sizeOf(c), top * floor) })).sort((a, b) => b.value - a.value);
    return squarify(items, w, h - MAP_BAR);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w, h, view, tf, slot, haveData, myCoins.join(','), crypto.length, Object.keys(supply).length > 0, progress.version, view === 'liqs' ? liqs.length : 0]);

  if (!haveData) return <div className="empty">Loading market…</div>;

  const loadingTf = tf !== '24h' && view !== 'liqs' && view !== 'mcap' && (progress.loading || progress.loaded === 0);
  const emptyMsg =
    view === 'liqs'
      ? `No liquidations on your coins in the last ${tfName}`
      : loadingTf
        ? `Loading ${tfName} data for every coin… ${progress.loaded}/${progress.total || '…'}`
        : view === 'mcap'
          ? 'Loading market caps…'
          : `No ${view === 'losers' ? 'losers' : view === 'volume' ? 'volume' : 'gainers'} over ${tfName} right now`;

  // what the color means for one coin, as a signed value on the same ±cap scale
  const colorVal = (c: Coin): number | null => {
    if (view !== 'liqs') return pctOf(c);
    const l = liqOf(c);
    return l.total ? ((l.short - l.long) / l.total) * cap : 0; // shorts wiped → green, longs wiped → red
  };

  return (
    <>
      <div className="map">
        {rects.length === 0 && <div className="empty">{emptyMsg}</div>}
        {rects.map((r) => {
          const t = tickers[r.coin];
          const pct = pctOf(r.coin);
          const cv = colorVal(r.coin);
          const vol = volOf(r.coin);
          const liq = view === 'liqs' ? liqOf(r.coin) : null;
          const mc = marketCap(supply, r.coin, t?.last);
          const minSide = Math.min(r.w, r.h);
          const big = r.w > 70 && r.h > 46;
          const fs = Math.max(9, Math.min(26, minSide / 4));
          const pctText = pct == null ? '…' : fmtPct(pct);
          // the headline number under the coin name: what this view is about
          const headline = view === 'volume' ? fmtUsd(vol?.usd) : view === 'mcap' ? fmtUsd(mc) : liq ? fmtUsd(liq.total) : pctText;
          const second = view === 'volume' || view === 'mcap' ? pctText : liq ? `L ${fmtUsd(liq.long, 0)} · S ${fmtUsd(liq.short, 0)}` : fmtPrice(r.coin, t?.last);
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
              className="map-tile"
              style={{ left: r.x, top: r.y, width: Math.max(0, r.w - MAP_GAP), height: Math.max(0, r.h - MAP_GAP), background: cv == null ? '#262c35' : pctColor(cv, cap) }}
              onClick={(e) => showChart(r.coin, undefined, e.shiftKey)}
              onMouseMove={(e) => {
                const box = (e.currentTarget.closest('.hm') as HTMLElement).getBoundingClientRect();
                const f = funding[r.coin];
                const d = t?.chgPct ?? 0;
                const lines: Hover['lines'] = [{ k: 'Price', v: fmtPrice(r.coin, t?.last) }];
                if (tf !== '24h') lines.push({ k: `${tfName} change`, v: pctText, cls: (pct ?? 0) >= 0 ? 'up' : 'down' });
                lines.push({ k: '24h change', v: fmtPct(d), cls: d >= 0 ? 'up' : 'down' });
                if (liq) {
                  lines.push({ k: `Longs liquidated ${tfName}`, v: fmtUsd(liq.long), cls: 'down' }, { k: `Shorts liquidated ${tfName}`, v: fmtUsd(liq.short), cls: 'up' });
                } else {
                  lines.push({ k: `Traded ${tfName}`, v: vol ? fmtUsd(vol.usd) : 'loading…' });
                  if (vol?.buy != null && vol.usd > 0) {
                    lines.push({ k: 'Bought', v: `${fmtUsd(vol.buy)} (${((vol.buy / vol.usd) * 100).toFixed(0)}%)`, cls: 'up' }, { k: 'Sold', v: `${fmtUsd(vol.usd - vol.buy)} (${(100 - (vol.buy / vol.usd) * 100).toFixed(0)}%)`, cls: 'down' });
                  }
                }
                lines.push({ k: 'Market cap', v: fmtUsd(mc) }, { k: 'Funding 8h', v: f ? `${(f.rate * 100).toFixed(4)}%` : '—', cls: f && f.rate < 0 ? 'down' : undefined });
                setHover({ x: e.clientX - box.left, y: e.clientY - box.top, title: `${r.coin}${meta(r.coin).name !== r.coin ? ` · ${meta(r.coin).name}` : ''}`, lines });
              }}
            >
              {r.w > 26 && r.h > 16 && (
                <div className="map-label" style={{ fontSize: fs }}>
                  <b>{r.coin.replace(/^1000/, '')}</b>
                  {r.h > 30 && r.w > 40 && <span style={{ fontSize: headFs }}>{headline}</span>}
                  {volText && <i style={{ fontSize: volFs }}>{volText}</i>}
                  {big && roomForSecond && <i style={{ fontSize: Math.max(9, fs * 0.45) }}>{second}</i>}
                  {big && r.h > 64 && movers && mc != null && <i style={{ fontSize: Math.max(9, fs * 0.42) }}>MC {fmtUsd(mc)}</i>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="hm-legend map-legend">
        <span className="muted">{tfName} color:</span>
        {view === 'liqs' ? (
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
          square size = {movers ? 'size of the move' : view === 'volume' ? `money traded in ${tfName}` : view === 'mcap' ? `market cap · Vol = money traded in ${tfName}` : `liquidated in ${tfName}`} · click a square to chart it
        </span>
      </div>
    </>
  );
}
