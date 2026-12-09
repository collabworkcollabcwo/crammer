# Crammer

## 📲 Download for Android

**[⬇ Download Crammer.apk](https://github.com/collabworkcollabcwo/crammer/releases/latest/download/Crammer.apk)** — the app plus a live home-screen price widget.

1. Tap the link above on your phone and open the downloaded file.
2. Android asks to allow installing from your browser: tap **Settings**, switch **Allow from this source** on, go back and tap **Install**.
3. Add the widget: long-press an empty spot on the home screen → **Widgets** → **Crammer** → drag **Crammer prices** out, then pick up to 4 coins.
4. When it asks to **keep prices live**, tap **Allow**, and allow notifications. That is what lets it update every second.
5. **Updates**: when a new version is out the app says so. Tap **Download**, open the file and tap **Install**. It goes over the old app: nothing to uninstall, your settings and widgets stay.

No install needed just to look: the phone app also runs in the browser at **https://collabworkcollabcwo.github.io/crammer/**

---

Live crypto terminal for BTC, ETH and SOL, plus any of Binance's ~520 crypto perps. All data comes from free public exchange APIs; there are no keys or accounts.

- **Desktop** (the CRAM terminal): TradingView-style charts, a squares heatmap, a good-vs-bad volume benchmark, a live liquidation tape and Hyperliquid markets. Windows open from a command line, like the Gödel terminal.
- **Phone**: a separate touch app with five tabs (Markets, Chart, Heatmap, Liquidations, Board). Phones get it automatically; add `?mobile` or `?desktop` to the address to force one.

```bash
npm install
npm run dev
```

## Phone app

- Code lives in `src/mobile/`; `src/main.tsx` picks the phone or desktop app at startup. The desktop app is untouched by it.
- **Install it**: open the site in Chrome or Samsung Internet on Android, then menu → *Install app* / *Add to Home screen*. It installs as **Crammer** with the logo and opens full-screen. On iPhone: Share → *Add to Home Screen*.
- **Board** tab: up to four coins you pick as big live tiles (squares or rows), updating every second, with an option to keep the screen on.
- A home-screen widget is not possible from a web app, so the Android app in `android/` provides it (see below).
- App icons are generated from `public/icons/logo.svg` with `node scripts/make-icons.mjs`.
- Pushing to `main` deploys to GitHub Pages (`.github/workflows/deploy.yml`).

## Android app and widget (`android/`)

A small native app (plain Java, no libraries, under 100 KB) that wraps the phone app and adds the widget.

- **Widget**: up to 4 coins, resizable in both directions. It switches between side-by-side, stacked and 2×2 layouts and scales its text to the size you give it. Long-press it to change coins.
- **Live prices**: `PriceService` holds one WebSocket to Binance futures (`<coin>@kline_1m` for the last price, `<coin>@miniTicker` for the 24h change) and redraws the widgets once a second. It runs as a foreground service, which is why there is a small ongoing notification.
- **Right from the first second**: those feeds only speak when a coin trades (a quiet coin can be silent for a minute), so each time the stream is opened the service also asks once for every coin's current price (`/fapi/v1/ticker/24hr?symbol=…`). The two can arrive in either order; the newer by the exchange's own clock is the one shown (`Prices.setLast`, checked by `test/PricesTest.java`). The widget draws once a second, so it can run up to about a second behind the site, which shows every trade.
- **Battery**: the stream closes while the screen is off and reconnects when it turns on. If connecting fails it tries again after 0.5 s, then 1 s, 2 s… up to 15 s; closing the stream on purpose doesn't count as a failure.
- **Honest status**: the widget's footer is a system timer of how long ago the last price arrived. Android keeps it counting even if it stops the app, so a stale price never looks live.
- **Text size**: the app keeps its own text sizes (`setTextZoom(100)`), so the phone's Font size setting doesn't push the layout around.
- **Updates**: when it is opened the app looks at the latest GitHub release and, if that is newer, shows an "Update available" box that opens the download in the browser; the user installs it. The app must not install anything itself: Google Play Protect blocks an app from outside the Play Store as harmful if it declares `REQUEST_INSTALL_PACKAGES` or `UPDATE_PACKAGES_WITHOUT_USER_ACTION` (version 1.2 did, and was withdrawn). Updates that install themselves would need the Play Store.
- **Build**: `cd android && ./build.sh` builds and signs `Crammer.apk` with the Android SDK command-line tools (no Gradle). The signing key is created on first build and is not in the repo; updates must be signed with the same key.
- **Release**: raise both `VERSION_CODE` and `VERSION_NAME` in `build.sh`, build, and publish a GitHub release tagged `v<VERSION_NAME>` with the file attached as exactly `Crammer.apk`. Phones show the update box from there. Check a new APK against Play Protect first (an emulator with a Google Play image).

## Commands

Start typing anywhere. You can write the coin, function and timeframe in any order.

| Command | Opens |
|---|---|
| `BTC` · `ETH G 4H` · `SOL G 15` · `BTC G 1S` | Switch the current chart (candles, volume, indicators). Any Binance perp works: `DOGE`, `PEPE`… |
| `ETH BTC` · `SOL/ETH` · `ZEC SOL 4H` | Pair chart: one coin priced in another (ratio of the two USDT perps) |
| `SOL NEW` | Open a coin in another chart window (or shift-click a coin) |
| `200 EMA` · `SMA 50` · `RSI` · `BB` · `VWAP` · `MACD` | Add an indicator to the current chart (also via the ƒx button) |
| `4H` (alone) | Changes the focused chart's timeframe |
| `HM` | Heatmap (always squares): Gainers / Losers / Volume ($ traded) / Top coins (by market cap) / Liquidations, over 5m · 15m · 1H · 4H · 24H |
| `VOL` · `ETH VOL` | Volume benchmark (good vs bad volume) |
| `LIQ` | Live liquidations (Binance, Bybit, OKX). ★ on a row draws that one on the chart as a line; **ON CHART** draws them all (≥ $100K) |
| `W` | Watchlist: only the coins you add (search button); price, 24h, market cap, funding, OI |
| `HL` | Hyperliquid |
| `PAPER` | Paper trading: buy and sell with pretend money on the live prices (also the Paper button, and Trade on a chart) |
| `TILE` · `RESET` · `CLOSE` · `CLEAR` · `HELP` | Workspace |

## Volume benchmark

RVOL = bar volume ÷ average bar volume over the lookback (24h for intraday, 7d for 4H, 30d for 1D).

- **HEAVY** (≥ 2×) or **GOOD** (≥ 1.3×), with taker flow agreeing with the candle: the move is confirmed. Shown in the move's color.
- **NORMAL**: 0.7–1.3×.
- **THIN** (< 0.7×): the move lacks participation. Shown in grey.
- **ABSORPTION**: high volume but the price barely moved.
- **DIVERGENT**: high volume, but aggressive buyers or sellers are on the other side of the candle.

## Paper trading

An account of pretend money that trades on the terminal's live prices. Nothing leaves the browser.

- **Where**: the Paper button in the top bar, Trade on a chart, or `PAPER`; on the phone, Trade under the chart. The order form trades the market on the current chart.
- **Orders**: market, limit and stop; long and short; 1–1000x leverage; optional take profit and stop loss; reduce-only. One position per market: buying more adds to a long (the entry becomes the average), selling against it reduces, closes or turns it around.
- **On the chart**: the entry, take profit, stop loss, liquidation price and every waiting order are price lines with a tag. Drag a tag to move its line, ✕ removes it (on the position: closes it at market).
- **The order form on the chart**: clicking into the form's Take profit or Stop loss puts its line on the chart, a little way from the price, to drag (the field follows; ✕ on the tag empties it; typing still works). Moving the leverage shows for eight seconds where a long and a short of the size in the form would be liquidated; on the phone, after the Trade sheet is closed. Neither is stored (`orderDraft` in `src/lib/paper.ts`).
- **Prices**: orders follow the terminal's one live price (see *One live price* below). A limit or stop fills at its own price on the first trade that reaches it. A market order (and a manual close) is filled through the exchange's real order book of that moment: it takes the offers that are there, best first, and its price is their average, so a big order gets a worse price than the one showing, as it would for real (`fetchBook` in `src/lib/paperFeeds.ts`: 1000 levels a side on Binance and Bybit, Hyperliquid's 20 carried on with its wider-step books; an order bigger than the book shown goes on as if the book carried on as deep as the far half of what is shown, since a book is thinnest right at the price). When the exchange does not answer in time, the book it last showed (five minutes old at most) is used around the price of now. When several levels are crossed in one move they go off in the order the price reached them. Sizes go in each contract's own steps (0.001 BTC, 1 DOGE).
- **Money**: every account starts with 10,000 pretend USDT. *Get more money* adds another 10,000 each time it is pressed, and the box beside it adds any amount typed (500000, 500k, 2m); that counts as money put in, not as profit, so the total profit and loss does not jump. Reset (the gear) starts over with 10,000.
- **The exchange's own rules**: a market is traded by the rules of the exchange its price comes from (`src/lib/paperRules.ts`): Binance USDⓈ-M, Bybit linear or Hyperliquid. Their margin tables are in `src/data/margin.json` (about 1,800 contracts; `node scripts/margin.mjs` reads them again from the exchanges, which change them now and then). A market that is nobody's contract (an index worked out here, a spot-only coin) keeps half a percent of its value as maintenance margin.
- **Cross and isolated**: the order form has both margin modes; Cross is the default, as on the exchanges, and a market keeps the mode of the position open in it. A cross position takes value ÷ leverage from the balance free for new orders, and the whole cross balance (the wallet without the isolated positions' margin) stands behind it with every other cross position: its liquidation price is the same formula with Binance's cross terms (wallet balance − the other contracts' maintenance margin + their unrealised PnL) in place of its own margin, so it moves with the balance and the other positions. When the cross balance no longer covers what the cross positions have to keep, the waiting cross orders are cancelled and every cross position is closed at its price of that moment; what is left is shared by value and each exchange takes of its share what a liquidation costs there, which on Binance and Bybit is all of it. Isolated positions and their margin are not touched. As on the exchanges, cross profit counts towards the balance free for new orders and cross loss against it. Exchanges may close a large cross account in steps; here it is closed at once. While the terminal was closed, a market is caught up with the other cross positions standing at their prices of now.
- **Margin and liquidation (isolated)**: A position sets aside value ÷ leverage. It has to keep a maintenance margin of value × rate − amount, with the rate and amount of the step of the exchange's table its value falls in, and is liquidated when margin + profit or loss is no more than that. The liquidation price is the exchange's formula, (margin + amount − side·size·entry) ÷ (size·rate − side·size), worked out with the step the position's value falls in *at that price*; it is shown before you trade. Binance's own published example comes out to the cent in the checks.
- **Open loss**: a position that opens at a worse price than the mark price (a market buy through the order book ends up above it) starts with a loss. As on Binance (cost = initial margin + open loss, open loss = size × how far the order's price is on the wrong side of the mark price) that difference is set aside on top of the margin, so a new position starts with all of its room and is liquidated where one opened at the mark price would be. Without it a 1000x position would be liquidated the moment it opens. Profit in % is still counted on value ÷ leverage.
- **The most the balance covers**: the 100% button sizes the order at the price showing. When the order book gives a worse price, or there is an open loss to pay for, the order is cut to what the balance covers instead of being refused. The size is found against the order book itself (`covered` in `src/lib/paper.ts`): a smaller order climbs the book less far and gets a better price, so the cut order is filled at the price its own size gets, not at the price of the size that was asked for.
- **Buys and sells on the chart**: every fill of the market on the chart is an arrow on its candle at the price it got: B, S, and LIQ for a liquidation; fills of one side inside one candle are one arrow at their average price (`src/components/PaperMarks.tsx`).
- **Mark price**: as on the exchanges, liquidations go by the mark price (a smoothed price one wild trade cannot move) and orders, take profits and stop losses by the traded price. While the terminal shows spot prices, or the mark price stops coming, the traded price decides.
- **What a liquidation costs**: the loss, then the exchange's cut from what is left. Binance: its liquidation clearance fee (1.25% of the value for BTC and ETH, 1.5–2.5% for others), and anything still left comes back, which only happens for very large positions. Bybit: what is left goes to its insurance fund. Hyperliquid: the position is sold at the usual fee and the rest comes back.
- **Leverage above the exchange's**: exchanges give less leverage the bigger the position (Binance: 150x for BTC up to 300,000 USDT, 100x up to 800,000, 75x up to 3 million…). This account allows up to 1000x on anything. Up to the exchange's own highest for the size the numbers are the exchange's; above it there is no real rule to copy, so the table's maintenance margin is scaled down by (the exchange's highest ÷ the leverage used). At 1000x a BTC position is about 0.05% from its liquidation.
- **Funding**: paid and received at the exchange's own funding times (every 8, 4 or 1 hours depending on the contract), at the rate the exchange published for that time: value at the mark price × rate, longs paying when it is above zero. As on Binance and Bybit it comes out of the free balance first and only then out of the position's margin, which moves its liquidation closer. Each payment is a line in History.
- **Fees**: each exchange's regular ones, on the value traded. Binance 0.05% taker (market orders, stops, take profit, stop loss) and 0.02% maker (limit orders); Bybit 0.055% and 0.02%; Hyperliquid 0.045% and 0.015%. A switch in the account menu turns trading fees off; funding and liquidation costs always count.
- **Not simulated**: an exchange refusing an order (its leverage limit for the size, its largest order); slippage when a stop, take profit or stop loss goes off (they fill at their price); liquidation in parts (a large position is taken down step by step on Binance); auto-deleveraging; fee discounts.
- **While the terminal is closed**: nothing runs, so on the next start the engine fetches the candles made since it last saw each market (seconds for the first minute, then 1m, 5m… as the gap grows) and plays them through in order, low before high in a rising candle and high before low in a falling one. With them come the mark price's own candles (liquidations go by those) and the funding payments of that time, made when they were due. A gap in the data fills at the first price seen after it, like a real stop in a price gap.
- **Stored** in the browser (`term.paper.v1`); other tabs of the terminal show the same account.
- **Code**: `src/lib/paperCore.ts` is the rules, with no browser in it; `src/lib/paperRules.ts` says which exchange's numbers a market gets; `src/lib/paperFeeds.ts` asks the exchanges for order books, funding and mark-price candles; `src/lib/paper.ts` runs it all on the live prices; `src/components/PaperTicket.tsx`, `PaperBook.tsx`, `PaperLines.tsx` and `PaperMarks.tsx` are the form, the lists, the chart lines and the buy and sell arrows; `src/windows/PaperWindow.tsx` is the desktop window.
- **Checks**: `node scripts/paper-test.ts` runs the rules through 307 checks (fees, liquidation by each exchange's formula including Binance's published example, liquidation costs, funding, mark price, order-book fills, the open loss, orders cut to the balance, cross margin, flips, reduce-only, top-ups, candle replay, the shipped margin tables, and three 20,000-step random runs that must never lose or invent a cent).

## Data

- Short-window changes and volumes (5m–4H) for all liquid coins: `src/lib/changes.ts` seeds 1m/5m klines once, then samples live prices; volumes refresh once a minute while the Volume view is open.
- Market caps: circulating supply from CoinGecko's free API (`/coins/markets`, top 500, refreshed every 30 min) × live Binance price. See `src/lib/mcap.ts`.
- Contract addresses (the copy icon beside a coin's name): a list built into the app, `src/data/contracts.json`, made by `node scripts/contracts.mjs` (run it now and then so new listings are in it). A coin only gets an address when its ticker and its price both match the exchange; a coin missing from the list is looked up once on CoinGecko. See `src/lib/contracts.ts`.

- Timeframes: every one Binance has (1s, 1m, 3m, 5m, 15m, 30m, 1H, 2H, 4H, 6H, 8H, 12H, 1D, 3D, 1W, 1M) plus 15s. The most used sit in a chart's title bar; the ▾ after them opens the full list.
- 1s candles are the perp's own: Binance serves them as "continuous contract" candles (`/fapi/v1/continuousKlines`, stream `<symbol>_perpetual@continuousKline_1s`; gold and the stock perps are `tradifi_perpetual`), so a seconds chart shows the same price as its title and the tab. Those candles are served a few seconds late over REST, so the newest seconds of a load are built from the trades and replaced by Binance's own rows a few seconds later. 15s is not a Binance timeframe: it is put together from the 1s candles (15 at a time, so four of them equal Binance's 1m candle exactly). In SPOT mode, and for coins that only trade on spot, the seconds come from Binance spot. A perp without 1s candles gets them from its trades (the last ~8000, more when the chart is scrolled back).
- Chart type and colours (the Style button on a chart): candles, hollow candles, Heikin Ashi, bars, line, step line, area, baseline; colour presets and custom up / down / line colours, which the volume bars follow. The type is each chart window's own (the phone remembers its one chart's), the colours are the same on every chart; both are stored in the browser. The chart's own candlestick series always holds the real candles (drawings and price lines hang on it); other types are drawn by a second series under it, and the price label is always the real last price. See `src/lib/chartStyle.ts`.
- One live price: a chart's newest candle and the price in its title, the browser tab and the lists are always the same number. The store's price (every trade) moves the newest candle at once and starts the next one; the exchange's candle feed has the last word on every finished candle. See `src/lib/livePrice.ts`.
- Background tabs and sleep: in a hidden tab the page does its work at most twice a second (browsers freeze busy background tabs); every connection is pinged, and after a freeze or sleep all of them reconnect at once and the charts fetch the candles made meanwhile (a chart that was away for more than ~1000 candles loads afresh). See `src/lib/ws.ts`.
- Binance USDⓈ-M perps: REST `fapi.binance.com`; websocket `wss://fstream.binance.com/market/stream`. The old `/stream` path connects but sends nothing.
- Liquidations: Binance `!forceOrder@arr`, Bybit `allLiquidation.*`, OKX `liquidation-orders`. OKX REST backfills up to 24h on load. All of it is kept in localStorage as a rolling 24h window.
- Hyperliquid: `api.hyperliquid.xyz/info` (read-only). All HL code lives in `src/lib/hyperliquid.ts`.

## Layout

- `src/lib/`: data (`market.ts` live feeds, `binance.ts`, `volume.ts` RVOL logic, `hyperliquid.ts`)
- `src/windows/`: window manager (`workspace.ts`), command parser (`commands.ts`) and one component per window type
- Adding a window type: add it to `WinKind` in `workspace.ts`, add a `FUNCTIONS` entry in `commands.ts`, and add a renderer in `App.tsx`
