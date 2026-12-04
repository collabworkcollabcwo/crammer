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
          <div className="vb-section-label">
            Your watchlist on Hyperliquid <i className="muted">· live, refreshed every 5 seconds</i>
          </div>
          {error && !data && <div className="empty err">Can’t reach Hyperliquid right now — trying again every few seconds.</div>}
          {!data && !error && <div className="empty loading">Loading Hyperliquid markets…</div>}
          {data && (
            <table className="wl">
              <thead>
                <tr>
                  <th>Coin</th>
                  <th className="r">Mark</th>
                  <th className="r">24h</th>
                  <th className="r" title="Hyperliquid's price compared with Binance's perpetual: above zero, it trades higher on Hyperliquid">vs Binance</th>
                  <th className="r" title="Funding paid every hour (hover a value for the yearly rate)">Funding 1h</th>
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
                      <td className={`r ${dirClass(a.funding)}`} title={`${(a.funding * 24 * 365 * 100).toFixed(1)}% a year at this rate`}>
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

      </div>
    </WindowFrame>
  );
}
