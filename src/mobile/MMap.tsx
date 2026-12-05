import { useEffect, useMemo, useState } from 'react';
import { CHANGE_CAP, CHANGE_TF_LABEL, changePct, ensureChanges, keepVolumesFresh, useChangesProgress, volumeOver, type ChangeTf } from '../lib/changes';
import { fmtPct, fmtUsd } from '../lib/format';
import { useSize } from '../lib/hooks';
import { market } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { NOT_MOVERS, topMovers } from '../lib/movers';
import { useStore } from '../lib/store';
import { MONO } from '../lib/theme';
import { capBiggest, pctColor, squarify } from '../lib/treemap';
import { useAllCoins, type Coin } from '../lib/symbols';
import { Chips, tap, TfChips } from './shared';
import { unzoom } from './textZoom';

type View = 'gainers' | 'losers' | 'volume' | 'top';
const VIEWS: { id: View; label: string }[] = [
  { id: 'gainers', label: 'Gainers' },
  { id: 'losers', label: 'Losers' },
  { id: 'volume', label: 'Volume' },
  { id: 'top', label: 'Top coins' },
];
const TILES = 26; // fewer than desktop so every square stays tappable
const GAP = 3;

const nameWidths = new Map<string, number>();
let ruler: CanvasRenderingContext2D | null | undefined;
/**
 * How wide a coin's name is in the squares' bold type, as a multiple of the text size. It is measured,
 * not guessed: phones don't share one typeface, and names like 币安人生 are far wider than their length.
 */
function nameWidth(name: string): number {
  let w = nameWidths.get(name);
  if (w == null) {
    if (ruler === undefined) {
      ruler = document.createElement('canvas').getContext('2d');
      // a typeface that finishes loading later changes the widths
      document.fonts?.ready.then(() => nameWidths.clear()).catch(() => {});
    }
    if (ruler) {
      ruler.font = `800 100px ${MONO}`;
      w = ruler.measureText(name).width / 100;
    } else w = [...name].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e7f ? 1 : 0.62), 0);
    nameWidths.set(name, w);
  }
  return w;
}

/** The heatmap: squares sized by what the view is about, colored by the % change over the timeframe. */
export function MMap({ onOpen }: { onOpen: (c: Coin) => void }) {
  const [view, setView] = useState<View>(() => (localStorage.getItem('term.m.mapview') as View) || 'gainers');
  const [tf, setTf] = useState<ChangeTf>(() => (localStorage.getItem('term.m.maptf') as ChangeTf) || '24h');
  const [ref, size] = useSize<HTMLDivElement>();
  const tickers = useStore(market, (s) => s.tickers);
  const crypto = useAllCoins();
  const supply = useSupply();
  const progress = useChangesProgress();
  const movers = view === 'gainers' || view === 'losers';
  const slot = Math.floor(Date.now() / 10_000);
  const cap = tf === '24h' && !movers ? 8 : CHANGE_CAP[tf];
  const tfName = CHANGE_TF_LABEL[tf];

  useEffect(() => localStorage.setItem('term.m.mapview', view), [view]);
  useEffect(() => localStorage.setItem('term.m.maptf', tf), [tf]);
  useEffect(() => {
    if (tf !== '24h') ensureChanges();
  }, [tf]);
  useEffect(() => keepVolumesFresh(tf, view === 'volume' || view === 'top' ? 60_000 : 5 * 60_000), [tf, view]);

  const pctOf = (c: Coin) => changePct(c, tf, tickers[c]);
  const volOf = (c: Coin) => volumeOver(c, tf, tickers[c]);
  const capOf = (c: Coin) => marketCap(supply, c, tickers[c]?.last) ?? 0;

  const rects = useMemo(() => {
    let coins: Coin[];
    let sizeOf: (c: Coin) => number;
    let floor = 0.05;
    if (movers) {
      coins = topMovers(view as 'gainers' | 'losers', tickers, crypto, supply, TILES, [], pctOf);
      sizeOf = (c) => Math.pow(Math.abs(pctOf(c) ?? 0), 0.5);
      floor = 0.16;
    } else if (view === 'volume') {
      coins = crypto
        .filter((c) => tickers[c] && !NOT_MOVERS.has(c) && (volOf(c)?.usd ?? 0) > 0)
        .sort((a, b) => volOf(b)!.usd - volOf(a)!.usd)
        .slice(0, TILES);
      sizeOf = (c) => Math.pow(volOf(c)?.usd ?? 0, 0.55);
    } else {
      coins = topMovers('mcap', tickers, crypto, supply, TILES);
      sizeOf = (c) => Math.pow(capOf(c), 0.45);
    }
    const top = Math.max(...coins.map(sizeOf), 0) || 1;
    const items = capBiggest(coins.map((c) => ({ coin: c, value: Math.max(sizeOf(c), top * floor) })).sort((a, b) => b.value - a.value));
    return squarify(items, size.w, size.h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.w, size.h, view, tf, slot, crypto.length, Object.keys(tickers).length > 0, Object.keys(supply).length > 0, progress.version]);

  const loadingTf = tf !== '24h' && view !== 'top' && (progress.loading || progress.loaded === 0);

  return (
    <div className="m-page">
      <header className="m-head">
        <div className="m-title">Heatmap</div>
        <span className="m-sub">
          {movers ? 'size = how far it moved' : view === 'volume' ? `size = money traded in ${tfName}` : 'size = market cap'}
        </span>
      </header>
      <Chips options={VIEWS} value={view} onChange={setView} />
      <TfChips tf={tf} onChange={setTf} />
      <div className="m-map" ref={ref}>
        {rects.length === 0 && (
          <div className="m-empty">{loadingTf ? `Loading ${tfName} data… ${progress.loaded}/${progress.total || '…'}` : Object.keys(tickers).length ? `Nothing to show for ${tfName}` : 'Connecting to the market…'}</div>
        )}
        {rects.map((r) => {
          const pct = pctOf(r.coin);
          const vol = volOf(r.coin);
          const side = Math.min(r.w, r.h);
          // as big as the square allows, and never wider than it (a little air on both sides)
          const fs = Math.max(8, Math.min(24, side / 3.6, (r.w - GAP - 8) / (nameWidth(r.coin) * 1.05)));
          const line2 = view === 'volume' ? fmtUsd(vol?.usd) : view === 'top' ? fmtUsd(capOf(r.coin)) : pct == null ? '…' : fmtPct(pct, Math.abs(pct) >= 100 ? 0 : 1);
          const line3 = view === 'volume' || view === 'top' ? (pct == null ? '' : fmtPct(pct, 1)) : '';
          // top coins also say how much money was traded over the timeframe
          const volLine = view === 'top' && r.h > 58 && r.w > 58 ? `Vol ${vol ? fmtUsd(vol.usd) : '…'}` : '';
          return (
            <button
              key={r.coin}
              className="m-tile"
              style={{ left: r.x, top: r.y, width: Math.max(0, r.w - GAP), height: Math.max(0, r.h - GAP), background: pct == null ? '#262c35' : pctColor(pct, cap) }}
              onClick={() => {
                tap();
                onOpen(r.coin);
              }}
            >
              {r.w > 34 && r.h > 22 && (
                <span className="m-tile-label" style={{ fontSize: unzoom(fs) }}>
                  <b>{r.coin}</b>
                  {r.h > 40 && <span style={{ fontSize: unzoom(Math.max(Math.min(10, fs), fs * 0.62)) }}>{line2}</span>}
                  {volLine && <i style={{ fontSize: unzoom(Math.max(9, fs * 0.5)) }}>{volLine}</i>}
                  {r.h > (volLine ? 78 : 62) && r.w > 60 && line3 && <i style={{ fontSize: unzoom(Math.max(9, fs * 0.5)) }}>{line3}</i>}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="m-map-legend">
        {[-1, -0.5, 0, 0.5, 1]
          .map((k) => +(k * cap).toFixed(1))
          .map((p) => (
            <span key={p} style={{ background: pctColor(p, cap) }}>
              {p > 0 ? `+${p}` : p}%
            </span>
          ))}
        <small>{tfName} change · tap a square to chart it</small>
      </div>
    </div>
  );
}
