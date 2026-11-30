import { useRef, useState, type CSSProperties } from 'react';
import { CoinSearch } from '../components/CoinSearch';
import { arrow, dirClass, fmtPct, fmtPrice, fmtUsd } from '../lib/format';
import { useNow } from '../lib/hooks';
import { liqTotals, market } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { useStore } from '../lib/store';
import { addMyCoin, meta, removeMyCoin, useMyCoins } from '../lib/symbols';
import { WindowFrame } from './WindowFrame';
import { showChart, type Win } from './workspace';

/** Your coins only — add any coin with the search, remove with ✕. */
export function WatchlistWindow({ win, focused }: { win: Win; focused: boolean }) {
  const s = useStore(market, (x) => x);
  const now = useNow(5000);
  const myCoins = useMyCoins();
  const supply = useSupply();
  const [adding, setAdding] = useState<CSSProperties | null>(null);
  const addBtn = useRef<HTMLButtonElement>(null);

  const toolbar = (
    <div className="seg">
      <button
        ref={addBtn}
        className={`ind-btn ${adding ? 'on' : ''}`}
        title="Search any coin and add it to your watchlist"
        onClick={() => {
          if (adding) return setAdding(null);
          const r = addBtn.current!.getBoundingClientRect();
          setAdding({ position: 'fixed', top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 486)) });
        }}
      >
        ⌕ Search / add coin
      </button>
    </div>
  );

  return (
    <WindowFrame win={win} focused={focused} code="W" title="Watchlist" toolbar={toolbar}>
      {adding && (
        <CoinSearch
          style={adding}
          active={myCoins}
          onPick={(c) => {
            addMyCoin(c);
            setAdding(null);
          }}
          onClose={() => setAdding(null)}
        />
      )}
      <div className="wl-wrap">
        <table className="wl">
          <thead>
            <tr>
              <th>Coin</th>
              <th className="r">Last</th>
              <th className="r">24h</th>
              <th className="r" title="Market cap = circulating supply (CoinGecko) × live price">
                Mkt cap
              </th>
              <th>24h range</th>
              <th className="r">24h vol</th>
              <th className="r" title="Funding per 8h (annualized in tooltip)">
                Funding
              </th>
              <th className="r">Open int.</th>
              <th className="r" title="Liquidations in the last hour: longs / shorts">
                Liq 1h L / S
              </th>
            </tr>
          </thead>
          <tbody>
            {myCoins.map((coin) => {
              const name = meta(coin).name;
              const t = s.tickers[coin];
              const f = s.funding[coin];
              const liq = liqTotals(s.liqs, coin, now - 3_600_000);
              const rangePos = t ? ((t.last - t.low24) / Math.max(1e-9, t.high24 - t.low24)) * 100 : 50;
              return (
                <tr key={coin} data-coin={coin} onClick={(e) => showChart(coin, undefined, e.shiftKey)} title={`Show ${name} on the chart (shift-click: new window)`}>
                  <td>
                    {myCoins.length > 1 && (
                      <button
                        className="wl-act rm"
                        title={`Remove ${coin} from your watchlist`}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeMyCoin(coin);
                        }}
                      >
                        ✕
                      </button>
                    )}
                    <b>{coin}</b> {name !== coin && <span className="muted small">{name}</span>}
                  </td>
                  <td className={`r px ${t?.tick === 1 ? 'tick-up' : t?.tick === -1 ? 'tick-down' : ''}`} key={t?.ts}>
                    {fmtPrice(coin, t?.last)}
                  </td>
                  <td className={`r ${dirClass(t?.chgPct)}`}>
                    <b>
                      {arrow(t?.chgPct)} {fmtPct(t?.chgPct)}
                    </b>
                  </td>
                  <td className="r">
                    <b>{fmtUsd(marketCap(supply, coin, t?.last))}</b>
                  </td>
                  <td>
                    <div className="range" title={t ? `Low ${fmtPrice(coin, t.low24)} · High ${fmtPrice(coin, t.high24)}` : ''}>
                      <div className="range-fill" style={{ left: `${Math.max(0, Math.min(100, rangePos))}%` }} />
                    </div>
                  </td>
                  <td className="r">{fmtUsd(t?.quoteVol24)}</td>
                  <td className={`r ${dirClass(f?.rate)}`} title={f ? `${(f.rate * 3 * 365 * 100).toFixed(1)}% APR` : ''}>
                    {f ? `${(f.rate * 100).toFixed(4)}%` : '—'}
                  </td>
                  <td className="r">{fmtUsd(s.oi[coin] != null && t ? s.oi[coin]! * t.last : null)}</td>
                  <td className="r">
                    <span className="down">{fmtUsd(liq.long, 0)}</span> / <span className="up">{fmtUsd(liq.short, 0)}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="wl-hint muted">Only the coins you add show here. Use “Search / add coin” to add any of them.</div>
      </div>
    </WindowFrame>
  );
}
