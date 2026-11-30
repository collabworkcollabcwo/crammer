import { useMemo, useState, type CSSProperties } from 'react';
import { arrow, dirClass, fmtPct, fmtPrice, fmtUsd } from '../lib/format';
import { market } from '../lib/market';
import { useStore } from '../lib/store';
import { meta, useAllCoins, type Coin } from '../lib/symbols';

interface Props {
  onPick: (coin: Coin) => void;
  onClose: () => void;
  /** coins to mark with a check (already added) */
  active?: Coin[];
  placeholder?: string;
  className?: string;
  style?: CSSProperties;
}

/** Search every Binance USDT perp, ranked by 24h volume. */
export function CoinSearch({ onPick, onClose, active = [], placeholder = 'Search coin — DOGE, PEPE, HYPE…', className = '', style }: Props) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const all = useAllCoins();
  const tickers = useStore(market, (s) => s.tickers);

  const results = useMemo(() => {
    const query = q.trim().toUpperCase();
    const vol = (c: Coin) => tickers[c]?.quoteVol24 ?? 0;
    const list = all.filter((c) => {
      if (!query) return true;
      return c.includes(query) || meta(c).name.toUpperCase().includes(query);
    });
    // exact > prefix > contains; then by volume
    const rank = (c: Coin) => (c === query ? 3 : c.startsWith(query) || c.replace(/^1000/, '').startsWith(query) ? 2 : 1);
    return list.sort((a, b) => rank(b) - rank(a) || vol(b) - vol(a)).slice(0, 12);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, all, Math.floor(Date.now() / 30_000)]);

  const pick = (i: number) => {
    const c = results[i];
    if (c) onPick(c);
  };

  return (
    <div className={`coin-pop ${className}`} style={style} onPointerDown={(e) => e.stopPropagation()}>
      <input
        autoFocus
        className="ind-input"
        placeholder={placeholder}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setSel(0);
        }}
        onBlur={() => setTimeout(onClose, 150)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') pick(sel);
          else if (e.key === 'ArrowDown') setSel((x) => Math.min(results.length - 1, x + 1));
          else if (e.key === 'ArrowUp') setSel((x) => Math.max(0, x - 1));
          else if (e.key === 'Escape') onClose();
          else return;
          e.preventDefault();
        }}
      />
      <div className="ind-list">
        {results.length === 0 && <div className="muted ind-empty">No Binance perp matches "{q}"</div>}
        {results.map((c, i) => {
          const t = tickers[c];
          const on = active.includes(c);
          return (
            <div
              key={c}
              className={`coin-item ${i === sel ? 'sel' : ''}`}
              onMouseEnter={() => setSel(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(i);
              }}
            >
              <b>{c}</b>
              <span className="muted small">{meta(c).name !== c ? meta(c).name : ''}</span>
              <span className="r">{fmtPrice(c, t?.last)}</span>
              <span className={`r ${dirClass(t?.chgPct)}`}>
                {arrow(t?.chgPct)} {fmtPct(t?.chgPct)}
              </span>
              <span className="r muted small">{fmtUsd(t?.quoteVol24, 0)}</span>
              <span className="ind-add">{on ? '✓' : '+'}</span>
            </div>
          );
        })}
      </div>
      <div className="cmd-sugg-hint">↑↓ choose · Enter add · Esc close · {all.length} coins</div>
    </div>
  );
}
