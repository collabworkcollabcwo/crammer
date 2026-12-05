# Crammer

## 📲 Download for Android

**[⬇ Download Crammer.apk](https://github.com/collabworkcollabcwo/crammer/releases/latest/download/Crammer.apk)** — the app plus a live home-screen price widget.

1. Tap the link above on your phone and open the downloaded file.
2. Android asks to allow installing from your browser: tap **Settings**, switch **Allow from this source** on, go back and tap **Install**.
3. Add the widget: long-press an empty spot on the home screen → **Widgets** → **Crammer** → drag **Crammer prices** out, then pick up to 4 coins.
4. When it asks to **keep prices live**, tap **Allow**, and allow notifications. That is what lets it update every second.
5. **Updates install themselves.** The first time a new version is out the app asks once: tap **Update**, switch **Allow from this source** on, go back. After that it stays up to date by itself (Android 12 and newer; on older phones it is one tap on **Update**).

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
- **Battery**: the stream closes while the screen is off and reconnects when it turns on.
- **Honest status**: the widget's footer is a system timer of how long ago the last price arrived. Android keeps it counting even if it stops the app, so a stale price never looks live.
- **Text size**: the app keeps its own text sizes (`setTextZoom(100)`), so the phone's Font size setting doesn't push the layout around.
- **Updates** (`Updater`, since 1.2): the app looks at the latest GitHub release when it is opened (and about twice a day while a widget keeps it running), downloads `Crammer.apk`, checks it is a newer Crammer signed with the same key, and installs it over itself. On Android 12+ that needs no tap once the user has allowed Crammer to install apps; it waits until the app is off the screen, because installing closes it. On older phones, or if Android wants a confirmation, the app asks and Android shows its own Update prompt. A version it can't install is offered as a browser download instead. Version 1.1 and older only show an "Update available" box that opens the download.
- **Build**: `cd android && ./build.sh` builds and signs `Crammer.apk` with the Android SDK command-line tools (no Gradle). The signing key is created on first build and is not in the repo; updates must be signed with the same key.
- **Release**: raise both `VERSION_CODE` and `VERSION_NAME` in `build.sh`, build, and publish a GitHub release tagged `v<VERSION_NAME>` with the file attached as exactly `Crammer.apk`. Phones pick it up from there.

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
| `TILE` · `RESET` · `CLOSE` · `CLEAR` · `HELP` | Workspace |

## Volume benchmark

RVOL = bar volume ÷ average bar volume over the lookback (24h for intraday, 7d for 4H, 30d for 1D).

- **HEAVY** (≥ 2×) or **GOOD** (≥ 1.3×), with taker flow agreeing with the candle: the move is confirmed. Shown in the move's color.
- **NORMAL**: 0.7–1.3×.
- **THIN** (< 0.7×): the move lacks participation. Shown in grey.
- **ABSORPTION**: high volume but the price barely moved.
- **DIVERGENT**: high volume, but aggressive buyers or sellers are on the other side of the candle.

## Data

- Short-window changes and volumes (5m–4H) for all liquid coins: `src/lib/changes.ts` seeds 1m/5m klines once, then samples live prices; volumes refresh once a minute while the Volume view is open.
- Market caps: circulating supply from CoinGecko's free API (`/coins/markets`, top 500, refreshed every 30 min) × live Binance price. See `src/lib/mcap.ts`.
- Contract addresses (the copy icon beside a coin's name): a list built into the app, `src/data/contracts.json`, made by `node scripts/contracts.mjs` (run it now and then so new listings are in it). A coin only gets an address when its ticker and its price both match the exchange; a coin missing from the list is looked up once on CoinGecko. See `src/lib/contracts.ts`.

- Timeframes: every one Binance has (1s, 1m, 3m, 5m, 15m, 30m, 1H, 2H, 4H, 6H, 8H, 12H, 1D, 3D, 1W, 1M) plus 15s. The most used sit in a chart's title bar; the ▾ after them opens the full list.
- 1s candles come from Binance spot (`api.binance.com`, `stream.binance.com`), because futures has no 1s interval. 15s is not a Binance timeframe: it is put together from those 1s candles (15 at a time, so four of them equal Binance's 1m candle exactly). A coin with no spot market gets its 1s and 15s candles from its perp trades instead (the last ~8000, more when the chart is scrolled back).
- Binance USDⓈ-M perps: REST `fapi.binance.com`; websocket `wss://fstream.binance.com/market/stream`. The old `/stream` path connects but sends nothing.
- Liquidations: Binance `!forceOrder@arr`, Bybit `allLiquidation.*`, OKX `liquidation-orders`. OKX REST backfills up to 24h on load. All of it is kept in localStorage as a rolling 24h window.
- Hyperliquid: `api.hyperliquid.xyz/info` (read-only). All HL code lives in `src/lib/hyperliquid.ts`.

## Layout

- `src/lib/`: data (`market.ts` live feeds, `binance.ts`, `volume.ts` RVOL logic, `hyperliquid.ts`)
- `src/windows/`: window manager (`workspace.ts`), command parser (`commands.ts`) and one component per window type
- Adding a window type: add it to `WinKind` in `workspace.ts`, add a `FUNCTIONS` entry in `commands.ts`, and add a renderer in `App.tsx`
