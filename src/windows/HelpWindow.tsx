import { FUNCTIONS, execute } from './commands';
import { WindowFrame } from './WindowFrame';
import type { Win } from './workspace';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

export function HelpWindow({ win, focused }: { win: Win; focused: boolean }) {
  return (
    <WindowFrame win={win} focused={focused} code="?" title="Help">
      <div className="help">
        <p className="help-lead">
          Just start typing — the command line catches every key. Write a <b>coin</b>, a <b>command</b> and, if you like, a <b>timeframe</b>, in any order.
        </p>

        <h4>Commands</h4>
        <table className="wl help-table">
          <tbody>
            {FUNCTIONS.map((f) => (
              <tr key={f.code} onClick={() => execute(f.example)} title={`Run it: ${f.example}`}>
                <td>
                  <code>{f.code}</code>
                </td>
                <td>{f.desc}</td>
                <td className="help-ex">
                  <span>{f.example}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <h4>Getting around</h4>
        <ul>
          <li>
            The buttons in the top bar open a window across the whole screen; press the same button again to put it back. <b>CRAM TERMINAL</b> on the far left is Home.
          </li>
          <li>
            Drag a window by its title bar, resize it from any edge, double-click the title bar to fill the screen. Drag it up onto the top bar to tuck it away as a button.
          </li>
          <li>Drag anything in the top bar sideways to put it where you want it. The order is remembered.</li>
          <li>
            <b>Crypto map</b> and <b>Stock map</b> turn the whole screen into one heatmap. Click again, or press <kbd>Esc</kbd>, to go back.
          </li>
          <li>
            <kbd>{MAC ? '⌘K' : 'Ctrl K'}</kbd> or <kbd>/</kbd> jumps to the command line. <kbd>↑</kbd> on an empty line walks back through what you typed. <kbd>Tab</kbd> completes.
          </li>
          <li>
            <kbd>{MAC ? '⌘Z' : 'Ctrl Z'}</kbd> undoes the last window change, including a window you closed.
          </li>
          <li>Your layout saves itself. The Reset button in the top bar brings the default one back.</li>
        </ul>

        <h4>Charts</h4>
        <ul>
          <li>
            Type any name — <code>DOGE</code>, <code>NVDA</code>, <code>GOLD</code> — to put it on the chart. <code>SOL NEW</code> opens it in another window.
          </li>
          <li>
            Two names make a pair: <code>ETH BTC</code> or <code>SOL/ETH</code> charts one priced in the other.
          </li>
          <li>
            A timeframe on its own, like <code>4H</code>, changes the chart you are on.
          </li>
          <li>
            Indicators: press <b>Indicators</b> on the chart, or type <code>EMA 200</code>, <code>RSI</code>, <code>BB</code>, <code>VWAP</code>, <code>MACD</code>. Click an indicator's name on the chart
            to change its length or colour.
          </li>
          <li>
            Chart type and colours: press <b>Style</b> on the chart for candles, hollow candles, Heikin Ashi, bars, line, step line, area or baseline, and your own up and down colours.
          </li>
          <li>Click a coin anywhere to show it on the chart. Shift-click opens a new chart. Right-click gives more, including a new browser tab.</li>
          <li>On US stocks, the button in the chart's bottom-right corner shows the session (premarket, open, after-hours) and draws the live extended-hours price.</li>
        </ul>

        <h4>Paper trading</h4>
        <ul>
          <li>
            Press <b>Paper</b> in the top bar (or <b>Trade</b> on a chart, or type <code>PAPER</code>) to buy and sell with pretend money on the live prices. Nothing is sent to an exchange.
          </li>
          <li>
            The order form trades the market on your chart: at the price now (Market), at a better price (Limit), or when the price breaks through a level (Stop). Pick the size, the leverage, and a take
            profit and stop loss if you want them.
          </li>
          <li>
            Your position, its take profit, stop loss and liquidation price, and every waiting order are lines on the chart. Drag a tag up or down to move its line; ✕ on a tag removes it, and on the
            position closes it. Every buy and sell is marked on its candle with an arrow at the price it got (B, S, and LIQ for a liquidation).
          </li>
          <li>
            Before you trade: click into the order form's Take profit or Stop loss and its line appears on the chart, to drag where you want it. Moving the leverage shows for a few seconds where a
            long and a short would be liquidated.
          </li>
          <li>Orders are also filled while the terminal is closed: when you open it again, it goes through the candles made meanwhile and fills what the price reached, in order.</li>
          <li>
            Every account starts with $10,000. <b>Get more money</b> in the Paper window adds another $10,000 each time you press it; for any other amount, type it in the box beside it (500000,
            500k, 2m) and press Add. The gear turns trading fees off or starts the account over.
          </li>
          <li>
            It follows the real exchange's rules for each market (Binance, Bybit or Hyperliquid): a market order is filled through the real order book, so a big one gets a slightly worse price;
            fees are the exchange's own; funding is paid and received at the exchange's funding times and rates; and a position is liquidated where the exchange's own margin table and formula
            put it, by its mark price, with its liquidation fee.
          </li>
          <li>
            Leverage goes up to 1000x. Exchanges give less the bigger the position (Binance: at most 100x on a $500,000 Bitcoin position); above theirs the margin a position has to keep is
            scaled down to fit. At 1000x a position is liquidated after a move of about 0.05%.
          </li>
          <li>
            <b>Cross</b> or <b>Isolated</b>, beside the leverage. Cross is what the exchanges start with: your whole balance stands behind the position, so it is liquidated much later, and a
            liquidation closes every cross position and takes the balance. Isolated: the position has its own money, the Cost in the order form, and a liquidation takes that and nothing else. A
            market keeps its mode while a position is open in it.
          </li>
          <li>
            A market order is a real one: it buys up the offers in the exchange's order book, so the bigger it is the further above the price it fills. At high leverage 100% of your balance is a
            very big order (at 1000x, $100,000 asks for about $65 million of Bitcoin), and it starts well under water for that reason. An order the balance cannot cover at the price the book gives is cut to the
            size it does cover, at the price that size gets. A smaller share of the balance, or a limit order, pays far less.
          </li>
        </ul>

        <h4>Lists and liquidations</h4>
        <ul>
          <li>The watchlist holds only the coins you add: use its Add coin button. Drag a row to reorder.</li>
          <li>
            In Liquidations, the star on a row draws that one on the chart; <b>On chart</b> draws them all.
          </li>
          <li>The Heatmap button shows where leveraged positions would be liquidated. It is an estimate built from open interest, not exchange data.</li>
        </ul>

        <h4>Colours</h4>
        <ul>
          <li>
            <span className="up">Green</span> is up, or shorts liquidated. <span className="down">Red</span> is down, or longs liquidated.
          </li>
          <li>Chart volume bars: bright is strong volume (1.3× the average or more), faded is thin (under 0.7×).</li>
        </ul>

        <p className="help-foot">
          Prices, candles, funding and open interest come from Binance (futures or spot, your choice in the top bar), with Bybit, Hyperliquid and OKX for what Binance doesn't list.
          Liquidations are from Binance, Bybit and OKX.
        </p>
      </div>
    </WindowFrame>
  );
}
