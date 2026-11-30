# Crammer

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
- A true Android home-screen widget is not possible from a web app; that needs a native Android app.
- App icons are generated from `public/icons/logo.svg` with `node scripts/make-icons.mjs`.
- Pushing to `main` deploys to GitHub Pages (`.github/workflows/deploy.yml`).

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

- 1s candles come from Binance spot (`api.binance.com`, `stream.binance.com`), because futures has no 1s interval.
- Binance USDⓈ-M perps: REST `fapi.binance.com`; websocket `wss://fstream.binance.com/market/stream`. The old `/stream` path connects but sends nothing.
- Liquidations: Binance `!forceOrder@arr`, Bybit `allLiquidation.*`, OKX `liquidation-orders`. OKX REST backfills up to 24h on load. All of it is kept in localStorage as a rolling 24h window.
- Hyperliquid: `api.hyperliquid.xyz/info` (read-only). All HL code lives in `src/lib/hyperliquid.ts`.

## Layout

- `src/lib/`: data (`market.ts` live feeds, `binance.ts`, `volume.ts` RVOL logic, `hyperliquid.ts`)
- `src/windows/`: window manager (`workspace.ts`), command parser (`commands.ts`) and one component per window type
- Adding a window type: add it to `WinKind` in `workspace.ts`, add a `FUNCTIONS` entry in `commands.ts`, and add a renderer in `App.tsx`
