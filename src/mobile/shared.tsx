import { IconStar, IconStarFilled } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useBack } from './back';
import { CHANGE_TF_LABEL, CHANGE_TFS, type ChangeTf } from '../lib/changes';
import { arrow, fmtPct, fmtPrice, fmtUsd } from '../lib/format';
import { market } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { useStore } from '../lib/store';
import { addMyCoin, meta, removeMyCoin, useMyCoins, type Coin, useSearchable, searchRank } from '../lib/symbols';

/** A tiny buzz on taps, where the phone supports it. */
export function tap() {
  try {
    navigator.vibrate?.(8);
  } catch {
    /* not supported */
  }
}

/** Horizontally scrollable pill selector. */
export function Chips<T extends string>({ options, value, onChange, className = '' }: { options: { id: T; label: string }[]; value: T; onChange: (v: T) => void; className?: string }) {
  // a long row (the chart's timeframes): bring the chosen one into view, also when the row first shows
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const r = row.current;
    const on = r?.querySelector<HTMLElement>('.m-chip.on');
    if (!r || !on) return;
    const left = on.offsetLeft - r.offsetLeft;
    if (left < r.scrollLeft || left + on.offsetWidth > r.scrollLeft + r.clientWidth) r.scrollLeft = left - (r.clientWidth - on.offsetWidth) / 2;
  }, [value]);
  return (
    <div ref={row} className={`m-chips ${className}`}>
      {options.map((o) => (
        <button
          key={o.id}
          className={`m-chip ${value === o.id ? 'on' : ''}`}
          onClick={() => {
            tap();
            onChange(o.id);
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function TfChips({ tf, onChange }: { tf: ChangeTf; onChange: (t: ChangeTf) => void }) {
  return <Chips className="m-chips-tf" options={CHANGE_TFS.map((t) => ({ id: t, label: CHANGE_TF_LABEL[t] }))} value={tf} onChange={onChange} />;
}

/** Colored % pill; `null` while the number is still loading. */
export function Pct({ v, big = false }: { v: number | null | undefined; big?: boolean }) {
  const cls = v == null ? 'flat' : v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
  return (
    <span className={`m-pill ${cls} ${big ? 'big' : ''}`}>
      {v == null ? '…' : `${arrow(v)} ${fmtPct(Math.abs(v), 2, false)}`}
    </span>
  );
}

/** Star toggle: add / remove a coin from the watchlist. */
export function Star({ coin }: { coin: Coin }) {
  const mine = useMyCoins();
  const on = mine.includes(coin);
  return (
    <span
      role="button"
      aria-label={on ? `Remove ${coin} from watchlist` : `Add ${coin} to watchlist`}
      className={`m-star ${on ? 'on' : ''}`}
      onClick={(e) => {
        e.stopPropagation();
        tap();
        if (on) removeMyCoin(coin);
        else addMyCoin(coin);
      }}
    >
      {on ? <IconStarFilled size={17} /> : <IconStar size={17} stroke={1.75} />}
    </span>
  );
}

/** Full-screen coin search. */
export function CoinSheet({ onPick, onClose }: { onPick: (c: Coin) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const all = useSearchable();
  const tickers = useStore(market, (s) => s.tickers);
  const supply = useSupply();
  useBack(true, onClose);

  const results = useMemo(() => {
    const query = q.trim().toUpperCase();
    const vol = (c: Coin) => tickers[c]?.quoteVol24 ?? 0;
    const ranks = new Map(all.map((c) => [c, searchRank(c, query)]));
    const rank = (c: Coin) => ranks.get(c)!;
    return all
      .filter((c) => rank(c) > 0)
      .sort((a, b) => rank(b) - rank(a) || vol(b) - vol(a))
      .slice(0, 40);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, all, Object.keys(tickers).length > 0]);

  return (
    <div className="m-sheet">
      <div className="m-sheet-head">
        <input autoFocus className="m-search" placeholder="Search any coin: DOGE, PEPE, HYPE…" value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" autoCapitalize="characters" autoCorrect="off" spellCheck={false} />
        <button className="m-sheet-close" onClick={onClose}>
          Cancel
        </button>
      </div>
      <div className="m-list">
        {results.length === 0 && <div className="m-empty">No coin matches “{q}”</div>}
        {results.map((c) => {
          const t = tickers[c];
          return (
            <button
              key={c}
              className="m-row"
              onClick={() => {
                tap();
                onPick(c);
              }}
            >
              <Star coin={c} />
              <span className="m-row-main">
                <b>{c}</b>
                <small>{meta(c).name !== c ? meta(c).name : marketCap(supply, c, t?.last) != null ? `MC ${fmtUsd(marketCap(supply, c, t?.last))}` : `Vol ${fmtUsd(t?.quoteVol24)}`}</small>
              </span>
              <span className="m-row-px">{fmtPrice(c, t?.last)}</span>
              <Pct v={t?.chgPct} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
