import { FUNCTIONS, execute } from './commands';
import { WindowFrame } from './WindowFrame';
import type { Win } from './workspace';

export function HelpWindow({ win, focused }: { win: Win; focused: boolean }) {
  return (
    <WindowFrame win={win} focused={focused} code="?" title="Help · commands">
      <div className="help">
        <p>
          Just start typing — the command line catches every keystroke. Write a <b>coin</b>, a <b>function</b>, and optionally a <b>timeframe</b>, in any order. Click any
          example to run it.
        </p>
        <table className="wl help-table">
          <tbody>
            {FUNCTIONS.map((f) => (
              <tr key={f.code} onClick={() => execute(f.example)} title={`Run: ${f.example}`}>
                <td>
                  <b className="accent">{f.code}</b>
                </td>
                <td className="muted small">{f.aliases.join(' ')}</td>
                <td>{f.desc}</td>
                <td>
                  <code>{f.example}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <h4>Shortcuts</h4>
        <ul>
          <li>
            <code>BTC</code> / <code>ETH</code> / <code>SOL</code> — switch the current chart to that coin · <code>SOL NEW</code> — open it in another window
          </li>
          <li>
            Indicators: click <b className="accent">ƒx Indicators</b> on a chart and search, or type <code>200 EMA</code>, <code>SMA 50</code>, <code>RSI</code>, <code>BB</code>,{' '}
            <code>VWAP</code>, <code>MACD</code>. Remove one with ✕ in the chart legend.
          </li>
          <li>
            Chart type and colours: click <b className="accent">Style</b> on a chart — candles, hollow candles, Heikin Ashi, bars, line, step line, area or baseline, and your own up / down colours.
          </li>
          <li>
            <code>4H</code> on its own — change the focused chart's timeframe (1S, 15S, 1, 3, 5, 15, 30, 1H, 2H, 4H, 6H, 8H, 12H, D, 3D, W, MO)
          </li>
          <li>
            <code>⌘K</code> or <code>/</code> — focus the command line · <code>↑</code> on an empty line — command history · <code>Tab</code> — autocomplete
          </li>
          <li>Drag a title bar to move · drag an edge to resize · double-click a title to maximize · windows snap to the edges</li>
          <li>
            <b className="accent">⌕ Add coin</b> in the top bar adds any Binance crypto perp (hover a coin there and click ✕ to remove it). Type any coin name, e.g. <code>DOGE</code>, to chart it.
          </li>
          <li>
            Any coin works — type its name (<code>DOGE</code>, <code>PEPE</code>…) and pick from the list. Pairs too: <code>ETH BTC</code>, <code>SOL/ETH</code>,{' '}
            <code>ZEC SOL 4H</code> chart one coin priced in another.
          </li>
          <li>
            <code>HM</code> — the heatmap is always squares: pick <b>Gainers</b>, <b>Losers</b>, <b>Volume</b> (money traded), <b>Top coins</b> or <b>Liquidations</b> on top, and the
            timeframe (5m → 24H) underneath.
          </li>
          <li>
            Liquidations on the chart: in the <b>LIQ</b> window click ★ on a row to draw that one as a line, or switch <b className="accent">ON CHART</b> on to draw them all
            (≥ $100K–$1M).
          </li>
          <li>The watchlist only holds the coins you add — use its “Search / add coin” button.</li>
          <li>Click a coin anywhere to show it on the current chart · shift-click opens a new chart window</li>
          <li>The browser tab title shows the live price of the coin on your current chart</li>
          <li>Your layout is saved automatically. Type <code>RESET</code> to get the default one back.</li>
        </ul>
        <h4>Colors</h4>
        <ul>
          <li>
            <span className="up">▲ green</span> = up / shorts liquidated · <span className="down">▼ red</span> = down / longs liquidated
          </li>
          <li>Chart volume bars: bright = good volume (≥ 1.3× average), faded = thin volume (&lt; 0.7×)</li>
        </ul>
        <p className="muted small">Data: Binance USDⓈ-M perps (prices, candles, funding, OI) · liquidations from Binance, Bybit, OKX · Hyperliquid public API.</p>
      </div>
    </WindowFrame>
  );
}
