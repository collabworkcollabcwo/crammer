import { IconX } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { fmtPrice } from '../lib/format';
import { market } from '../lib/market';
import { useStore } from '../lib/store';
import { meta, type Coin } from '../lib/symbols';
import { DOWN, UP } from '../lib/theme';
import { useBack } from './back';
import { CoinSheet, Pct, tap } from './shared';

const MAX = 4;
const KEY = 'term.m.board';
const HIST = 90; // seconds of price kept for the mini line

type Layout = 'grid' | 'stack';

/** last ~90 one-second samples per coin, kept while the app is open */
const hist = new Map<Coin, number[]>();

function loadCoins(): Coin[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (Array.isArray(raw) && raw.length) return raw.filter((x) => typeof x === 'string').slice(0, MAX);
  } catch {
    /* default */
  }
  return ['BTC', 'ETH', 'SOL'];
}

/**
 * The price board: up to four coins you pick, as big live tiles — the in-app "widget".
 * Prices come straight from the live stream, so they move every second with nothing to refresh.
 */
export function MBoard({ onOpen }: { onOpen: (c: Coin) => void }) {
  const [coins, setCoins] = useState<Coin[]>(loadCoins);
  const [layout, setLayout] = useState<Layout>(() => (localStorage.getItem('term.m.boardlayout') as Layout) || 'grid');
  const [awake, setAwake] = useState(() => localStorage.getItem('term.m.awake') === '1');
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  useBack(editing, () => setEditing(false));
  const tickers = useStore(market, (s) => s.tickers);

  useEffect(() => localStorage.setItem(KEY, JSON.stringify(coins)), [coins]);
  useEffect(() => localStorage.setItem('term.m.boardlayout', layout), [layout]);
  useEffect(() => localStorage.setItem('term.m.awake', awake ? '1' : '0'), [awake]);

  // one sample a second for the mini lines
  useEffect(() => {
    const t = setInterval(() => {
      const tk = market.get().tickers;
      for (const c of coins) {
        const px = tk[c]?.last;
        if (!px) continue;
        const h = hist.get(c) ?? [];
        h.push(px);
        if (h.length > HIST) h.shift();
        hist.set(c, h);
      }
    }, 1000);
    return () => clearInterval(t);
  }, [coins]);

  // optionally keep the screen on while the board is showing
  useEffect(() => {
    if (!awake || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    const request = () =>
      navigator.wakeLock
        .request('screen')
        .then((l) => {
          lock = l;
        })
        .catch(() => {});
    const onVisible = () => document.visibilityState === 'visible' && request();
    request();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      lock?.release().catch(() => {});
    };
  }, [awake]);

  const n = coins.length;
  return (
    <div className="m-page">
      <header className="m-head">
        <div className="m-title">
          Board <span className="m-live">● LIVE</span>
        </div>
        <div className="m-head-actions">
          <button
            className={`m-chip ${layout === 'grid' ? 'on' : ''}`}
            onClick={() => {
              tap();
              setLayout(layout === 'grid' ? 'stack' : 'grid');
            }}
            aria-label="Switch layout"
          >
            {layout === 'grid' ? '▦ Squares' : '☰ Rows'}
          </button>
          <button
            className={`m-chip ${editing ? 'on' : ''}`}
            onClick={() => {
              tap();
              setEditing((v) => !v);
            }}
          >
            {editing ? 'Done' : 'Edit'}
          </button>
        </div>
      </header>

      <div className={`m-board ${layout} n${n}`}>
        {coins.map((c) => {
          const t = tickers[c];
          const up = (t?.chgPct ?? 0) >= 0;
          const pos = t ? ((t.last - t.low24) / Math.max(1e-12, t.high24 - t.low24)) * 100 : 50;
          return (
            <div
              key={c}
              className={`m-btile ${up ? 'bg-up' : 'bg-down'}`}
              onClick={() => {
                if (editing) return;
                tap();
                onOpen(c);
              }}
            >
              {editing && (
                <button
                  className="m-btile-x"
                  aria-label={`Remove ${c}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    tap();
                    setCoins(coins.filter((x) => x !== c));
                  }}
                >
                  <IconX size={12} stroke={2.5} />
                </button>
              )}
              <div className="m-btile-top">
                <b>{c.replace(/^1000/, '')}</b>
                <small>{meta(c).name !== c ? meta(c).name : ''}</small>
              </div>
              <Spark values={hist.get(c)} up={up} />
              <div key={t?.ts} className={`m-btile-px ${t?.tick === 1 ? 'tick-up' : t?.tick === -1 ? 'tick-down' : ''}`}>
                {fmtPrice(c, t?.last)}
              </div>
              <div className="m-btile-bot">
                <Pct v={t?.chgPct} big />
                <div className="m-range-bar small">
                  <i style={{ left: `${Math.max(0, Math.min(100, pos))}%` }} />
                </div>
              </div>
            </div>
          );
        })}
        {n < MAX && (
          <button
            className="m-btile m-btile-add"
            onClick={() => {
              tap();
              setAdding(true);
            }}
          >
            <span>＋</span>
            Add coin
            <small>
              {n}/{MAX} on the board
            </small>
          </button>
        )}
      </div>

      <div className="m-board-foot">
        <button
          className={`m-chip ${awake ? 'on' : ''}`}
          onClick={() => {
            tap();
            setAwake((v) => !v);
          }}
        >
          {awake ? '☀ Screen stays on' : '☾ Keep screen on'}
        </button>
        <small>Prices update every second · tap a tile for its chart</small>
      </div>

      {adding && (
        <CoinSheet
          onPick={(c) => {
            setAdding(false);
            if (!coins.includes(c) && coins.length < MAX) setCoins([...coins, c]);
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}

/** Tiny line of the last minute or so of prices. */
function Spark({ values, up }: { values: number[] | undefined; up: boolean }) {
  if (!values || values.length < 3) return <div className="m-spark" />;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(2)},${(28 - ((v - lo) / span) * 26 - 1).toFixed(2)}`).join(' ');
  return (
    <svg className="m-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" stroke={up ? UP : DOWN} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
