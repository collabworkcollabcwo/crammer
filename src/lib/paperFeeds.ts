/**
 * Paper trading: what it asks the exchanges for besides prices.
 *  - the order book, so a market order is filled the way the real one would be: through the offers
 *    that are really there, at their prices
 *  - the funding payments a market has made, with their rates
 *  - the mark price's candles, for liquidations that happened while the terminal was closed
 *
 * Everything here answers null when the exchange does not (or the market has no such thing): the caller
 * then carries on with the price it has.
 */
import { spotMode } from './binance';
import { binanceFetch } from './binanceGate';
import type { Bar, FundingEvent } from './paperCore';
import { venueOf } from './paperRules';
import { bybitSymbolFor, meta, type Coin } from './symbols';

type Level = [number, number];
/** Both sides of an order book, best price first: [price, amount in coins]. */
export interface Book {
  bids: Level[];
  asks: Level[];
}

const FAPI = 'https://fapi.binance.com';
const SPOT = 'https://api.binance.com';
const BYBIT = 'https://api.bybit.com';
const HL = 'https://api.hyperliquid.xyz/info';

const within = <T,>(work: Promise<T>, ms: number): Promise<T | null> => Promise.race([work.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
const levels = (rows: unknown): Level[] => (Array.isArray(rows) ? rows.map((x) => [+x[0], +x[1]] as Level).filter(([p, q]) => p > 0 && q > 0) : []);
const hl = (body: object) => fetch(HL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const bybitSymbol = (coin: Coin) => bybitSymbolFor(coin) ?? meta(coin).bybit;

async function book(coin: Coin): Promise<Book | null> {
  const m = meta(coin);
  // the book of the market whose price the terminal is showing (a Binance coin on SPOT prices: the spot book)
  if (m.src === 'spot' || (m.src === 'binance' && spotMode(m.binance))) {
    const j = await binanceFetch(`${SPOT}/api/v3/depth?symbol=${m.binance}&limit=100`, undefined, false, true).then((r) => r.json());
    return { bids: levels(j.bids), asks: levels(j.asks) };
  }
  if (m.src === 'binance') {
    const j = await binanceFetch(`${FAPI}/fapi/v1/depth?symbol=${m.binance}&limit=500`, undefined, false, true).then((r) => r.json());
    return { bids: levels(j.bids), asks: levels(j.asks) };
  }
  if (m.src === 'bybit') {
    const j = await fetch(`${BYBIT}/v5/market/orderbook?category=linear&symbol=${bybitSymbol(coin)}&limit=200`).then((r) => r.json());
    return { bids: levels(j.result?.b), asks: levels(j.result?.a) };
  }
  if (m.src === 'hyperliquid') {
    const j = await hl({ type: 'l2Book', coin: m.hl });
    const side = (rows: { px: string; sz: string }[] | undefined) => levels((rows ?? []).map((x) => [x.px, x.sz]));
    return { bids: side(j.levels?.[0]), asks: side(j.levels?.[1]) };
  }
  return null;
}

/** The market's order book right now; null when it has none or it did not come in time. */
export async function fetchBook(coin: Coin, ms = 1500): Promise<Book | null> {
  const b = await within(book(coin), ms);
  return b && b.bids.length && b.asks.length ? b : null;
}

async function funding(coin: Coin, since: number): Promise<FundingEvent[] | null> {
  const venue = venueOf(coin);
  const m = meta(coin);
  if (venue === 'binance') {
    const j = await binanceFetch(`${FAPI}/fapi/v1/fundingRate?symbol=${m.binance}&startTime=${since}&limit=1000`).then((r) => r.json());
    if (!Array.isArray(j)) return null;
    return j.map((x) => ({ time: +x.fundingTime, rate: +x.fundingRate, price: +x.markPrice > 0 ? +x.markPrice : undefined }));
  }
  if (venue === 'bybit') {
    const j = await fetch(`${BYBIT}/v5/market/funding/history?category=linear&symbol=${bybitSymbol(coin)}&startTime=${since}&endTime=${Date.now()}&limit=200`).then((r) => r.json());
    if (!Array.isArray(j.result?.list)) return null;
    return j.result.list.map((x: { fundingRate: string; fundingRateTimestamp: string }) => ({ time: +x.fundingRateTimestamp, rate: +x.fundingRate }));
  }
  if (venue === 'hyperliquid') {
    const j = await hl({ type: 'fundingHistory', coin: m.hl, startTime: since });
    if (!Array.isArray(j)) return null;
    return j.map((x: { fundingRate: string; time: number }) => ({ time: +x.time, rate: +x.fundingRate }));
  }
  return [];
}

/** whether positions in this market pay and receive funding */
export const hasFunding = (coin: Coin) => venueOf(coin) != null;

/** The funding payments of a market from `since` on, oldest first ([] for a market without funding); null when the exchange did not answer. */
export async function fundingSince(coin: Coin, since: number, ms = 8000): Promise<FundingEvent[] | null> {
  const list = await within(funding(coin, since), ms);
  return list ? list.filter((f) => f.time >= since && isFinite(f.rate)).sort((a, b) => a.time - b.time) : null;
}

const MARK_STEPS: [string, string, number][] = [
  ['1m', '1', 60_000],
  ['5m', '5', 300_000],
  ['15m', '15', 900_000],
  ['1h', '60', 3_600_000],
  ['4h', '240', 14_400_000],
  ['1d', 'D', 86_400_000],
];

async function markCandles(coin: Coin, since: number): Promise<Bar[] | null> {
  const venue = venueOf(coin);
  const m = meta(coin);
  // (liquidations go by the traded price while the terminal shows spot prices: see markOf in paper.ts)
  if (venue !== 'binance' && venue !== 'bybit') return null;
  if (venue === 'binance' && spotMode(m.binance)) return null;
  const span = Date.now() - since;
  // the finest candles that cover the whole time in one request
  const [binanceIv, bybitIv, step] = MARK_STEPS.find((s) => span / s[2] <= 990) ?? MARK_STEPS[MARK_STEPS.length - 1];
  const start = Math.ceil(since / step) * step;
  const count = Math.min(1000, Math.ceil((Date.now() - start) / step) + 1);
  if (count < 1) return [];
  let rows: (string | number)[][];
  if (venue === 'binance') {
    const j = await binanceFetch(`${FAPI}/fapi/v1/markPriceKlines?symbol=${m.binance}&interval=${binanceIv}&startTime=${start}&limit=${count}`).then((r) => r.json());
    if (!Array.isArray(j)) return null;
    rows = j;
  } else {
    const j = await fetch(`${BYBIT}/v5/market/mark-price-kline?category=linear&symbol=${bybitSymbol(coin)}&interval=${bybitIv}&start=${start}&limit=${count}`).then((r) => r.json());
    if (!Array.isArray(j.result?.list)) return null;
    rows = j.result.list;
  }
  return rows
    .map((k) => ({ time: +k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4] }))
    .filter((b) => b.time >= start && b.open > 0)
    .sort((a, b) => a.time - b.time);
}

/** The mark price's candles from `since` to now, oldest first; null when the market has none (or they did not come). */
export const markBarsAfter = (coin: Coin, since: number, ms = 8000): Promise<Bar[] | null> => within(markCandles(coin, since), ms);
