import { useMemo, useState, type CSSProperties } from 'react';
import { arrow, dirClass, fmtPct, fmtPrice, fmtUsd } from '../lib/format';
import { market, pairTicker } from '../lib/market';
import { toCoinOrPair } from '../windows/commands';
import { useStore } from '../lib/store';
import { isPair, pairParts, pairScale, meta, type Coin, useSearchable, ASSET_LABEL, searchRank } from '../lib/symbols';

interface Props {
  onPick: (coin: Coin) => void;
  onClose: () => void;
  /** coins to mark with a check (already added) */
  active?: Coin[];
  placeholder?: string;
  className?: string;
  style?: CSSProperties;
  /** also offer a pair when the text names two coins ("ETHSOL", "pepe fartcoin", "BONK/PEPE") */
  allowPairs?: boolean;
}

/** Search every Binance USDT perp, ranked by 24h volume. */
export function CoinSearch({ onPick, onClose, active = [], placeholder = 'Search any coin, stock or index', className = '', style, allowPairs = false }: Props) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const all = useSearchable();
  const tickers = useStore(market, (s) => s.tickers);

  const results = useMemo(() => {
    const query = q.trim().toUpperCase();
    const vol = (c: Coin) => tickers[c]?.quoteVol24 ?? 0;
    // exact > starts with > anywhere in the name or its words ("gold", "nasdaq", "s&p 500"); then by volume
    const ranks = new Map(all.map((c) => [c, searchRank(c, query)]));
    const list = all.filter((c) => ranks.get(c)! > 0);
    const rank = (c: Coin) => ranks.get(c)!;
    const sorted = list.sort((a, b) => rank(b) - rank(a) || vol(b) - vol(a)).slice(0, 12);
    if (allowPairs && query) {
      const toks = query.split(/\s+/).filter((t) => !/^(VS|IN|\/)$/.test(t));
      const pair = toks.length === 2 ? toCoinOrPair(`${toks[0]}/${toks[1]}`) : toks.length === 1 ? toCoinOrPair(toks[0]) : null;
      if (pair && isPair(pair)) return [pair, ...sorted.slice(0, 11)];
    }
    return sorted;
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
        {results.length === 0 && <div className="muted ind-empty">No coin matches "{q}"</div>}
        {results.map((c, i) => {
          const pp = pairParts(c);
          const t = pp ? pairTicker(tickers[pp[0]], tickers[pp[1]], pairScale(c)) : tickers[c];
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
              <span className="muted small">
                {meta(c).asset !== 'crypto' && <i className="asset-tag">{ASSET_LABEL[meta(c).asset]}</i>}
                {meta(c).name !== c ? meta(c).name : ''}
              </span>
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
      <div className="cmd-sugg-hint">
        <kbd>↑</kbd>
        <kbd>↓</kbd> choose <kbd>Enter</kbd> pick <kbd>Esc</kbd> close <span className="hint-end">{all.length} markets</span>
      </div>
    </div>
  );
}
