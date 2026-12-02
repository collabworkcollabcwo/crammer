import { useMemo, useState } from 'react';
import { fmtPrice, fmtTime, fmtUsd } from '../lib/format';
import { useNow } from '../lib/hooks';
import { coverageNote, liqTotals, liveSince, market } from '../lib/market';
import { useStore } from '../lib/store';
import { meta, useMyCoins, type Coin } from '../lib/symbols';
import { Chips, tap } from './shared';

const SIZES: { id: string; label: string }[] = [
  { id: '0', label: 'Any size' },
  { id: '10000', label: '≥ $10K' },
  { id: '100000', label: '≥ $100K' },
  { id: '1000000', label: '≥ $1M' },
];
const VENUE = { BIN: 'Binance', BYB: 'Bybit', OKX: 'OKX' } as const;

/** Live liquidations for the coins on your watchlist. */
export function MLiqs({ onOpen }: { onOpen: (c: Coin) => void }) {
  const [coin, setCoin] = useState<string>('ALL');
  const [min, setMin] = useState<string>(() => localStorage.getItem('term.m.liqmin') || '10000');
  const liqs = useStore(market, (s) => s.liqs);
  const myCoins = useMyCoins();
  const now = useNow(3000);
  const minUsd = +min;
  const only = coin === 'ALL' ? null : coin;

  const tape = useMemo(() => {
    const out = [];
    for (let i = liqs.length - 1; i >= 0 && out.length < 120; i--) {
      const l = liqs[i];
      if (only && l.coin !== only) continue;
      if (l.usd < minUsd) continue;
      out.push(l);
    }
    return out;
  }, [liqs, only, minUsd]);

  const h1 = liqTotals(liqs, only, now - 3_600_000);
  const h24 = liqTotals(liqs, only, now - 86_400_000);

  return (
    <div className="m-page">
      <header className="m-head">
        <div className="m-title">Liquidations</div>
        <span className="m-sub">your watchlist coins · live</span>
      </header>
      <Chips options={[{ id: 'ALL', label: 'All' }, ...myCoins.map((c) => ({ id: c, label: c }))]} value={coin} onChange={setCoin} />
      <Chips
        className="m-chips-tf"
        options={SIZES}
        value={min}
        onChange={(v) => {
          localStorage.setItem('term.m.liqmin', v);
          setMin(v);
        }}
      />
      <div className="m-liq-totals">
        <Total label="Last hour" long={h1.long} short={h1.short} />
        <Total label="Last 24h" long={h24.long} short={h24.short} />
        {coverageNote(liveSince(liqs), 86_400_000, now) && <div className="m-total-note">{coverageNote(liveSince(liqs), 86_400_000, now)}</div>}
      </div>
      <div className="m-list">
        {tape.length === 0 && <div className="m-empty">{liqs.length ? `No liquidations ≥ ${fmtUsd(minUsd, 0)} yet — try a smaller size.` : 'Waiting for liquidations…'}</div>}
        {tape.map((l) => {
          const big = l.usd >= meta(l.coin).bigLiq;
          return (
            <button
              key={l.id}
              className={`m-liq ${l.side} ${big ? 'big' : ''} ${now - l.ts < 4000 ? 'fresh' : ''}`}
              onClick={() => {
                tap();
                onOpen(l.coin);
              }}
            >
              <span className="m-liq-side">{l.side === 'long' ? '▼' : '▲'}</span>
              <span className="m-row-main">
                <b>
                  {l.coin} <em>{l.side === 'long' ? 'longs wiped' : 'shorts wiped'}</em>
                </b>
                <small>
                  {fmtTime(l.ts)} · {VENUE[l.exch]} · @ {fmtPrice(l.coin, l.price)}
                </small>
              </span>
              <span className="m-liq-usd">{fmtUsd(l.usd)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Total({ label, long, short }: { label: string; long: number; short: number }) {
  const tot = long + short;
  const lp = tot ? (long / tot) * 100 : 50;
  return (
    <div className="m-total">
      <div className="m-total-top">
        <span>{label}</span>
        <b className="down">▼ {fmtUsd(long)}</b>
        <b className="up">▲ {fmtUsd(short)}</b>
      </div>
      <div className="m-total-bar">
        <i style={{ width: `${lp}%` }} />
      </div>
    </div>
  );
}
