import { arrow, dirClass, fmtPct, fmtPrice, fmtUsd } from '../lib/format';
import { usePoll } from '../lib/hooks';
import { fetchHlAssets } from '../lib/hyperliquid';
import { market } from '../lib/market';
import { useStore } from '../lib/store';
import { useMyCoins } from '../lib/symbols';
import { WindowFrame } from './WindowFrame';
import { showChart, type Win } from './workspace';

export function HyperliquidWindow({ win, focused }: { win: Win; focused: boolean }) {
  const myCoins = useMyCoins();
  const { data, error } = usePoll(() => fetchHlAssets(myCoins), 5000, [myCoins.join(',')]);
  const tickers = useStore(market, (s) => s.tickers);

  return (
    <WindowFrame win={win} focused={focused} code="HL" title="Hyperliquid">
      <div className="hl">
        <div className="hl-section">
          <div className="vb-section-label">Markets · live from api.hyperliquid.xyz</div>
          {error && <div className="empty err">Hyperliquid unreachable: {error}</div>}
          {!data && !error && <div className="empty">Loading…</div>}
          {data && (
            <table className="wl">
              <thead>
                <tr>
                  <th>Coin</th>
                  <th className="r">Mark</th>
                  <th className="r">24h</th>
                  <th className="r" title="HL mark vs Binance perp last">vs Binance</th>
                  <th className="r" title="Hourly funding (annualized in tooltip)">Funding 1h</th>
                  <th className="r">Open int.</th>
                  <th className="r">24h vol</th>
                  <th className="r">Max lev.</th>
                </tr>
              </thead>
              <tbody>
                {data.map((a) => {
                  const bin = tickers[a.coin]?.last;
                  const basis = bin ? ((a.mark - bin) / bin) * 100 : null;
                  return (
                    <tr key={a.coin} data-coin={a.coin} onClick={(e) => showChart(a.coin, undefined, e.shiftKey)} title="Show on the chart (shift-click: new window)">
                      <td>
                        <b>{a.coin}</b>
                      </td>
                      <td className={`r ${dirClass(a.chgPct)}`}>{fmtPrice(a.coin, a.mark)}</td>
                      <td className={`r ${dirClass(a.chgPct)}`}>
                        {arrow(a.chgPct)} {fmtPct(a.chgPct)}
                      </td>
                      <td className={`r ${dirClass(basis)}`}>{basis == null ? '—' : fmtPct(basis, 3)}</td>
                      <td className={`r ${dirClass(a.funding)}`} title={`${(a.funding * 24 * 365 * 100).toFixed(1)}% APR`}>
                        {(a.funding * 100).toFixed(4)}%
                      </td>
                      <td className="r">{fmtUsd(a.oiUsd)}</td>
                      <td className="r">{fmtUsd(a.dayVolUsd)}</td>
                      <td className="r">{a.maxLeverage}×</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="hl-section hl-next">
          <div className="vb-section-label">Trading · next session</div>
          <div className="hl-todo">
            <div>
              <span className="badge tone-neutral">SOON</span> Connect an API wallet (agent key — can trade, can't withdraw)
            </div>
            <div>
              <span className="badge tone-neutral">SOON</span> Positions, open orders, PnL and margin
            </div>
            <div>
              <span className="badge tone-neutral">SOON</span> Order ticket — market / limit, size in USD, leverage
            </div>
            <div>
              <span className="badge tone-neutral">SOON</span> Trade from the chart — click a price to place a limit
            </div>
          </div>
          <div className="muted small">Read-only for now — no keys stored, nothing can be traded from this window yet.</div>
        </div>
      </div>
    </WindowFrame>
  );
}
