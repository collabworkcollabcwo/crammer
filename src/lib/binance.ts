import { isSpotInterval, type Interval } from './symbols';

const REST = 'https://fapi.binance.com';
const SPOT_REST = 'https://api.binance.com';
/** Binance moved USDⓈ-M market streams to /market — the old /stream path connects but stays silent. */
export const BINANCE_WS = 'wss://fstream.binance.com/market/stream';
/** Spot streams — only used for 1s candles, which futures don't offer. */
export const BINANCE_SPOT_WS = 'wss://stream.binance.com:9443/stream';

export interface Candle {
  time: number; // open time, ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number; // base
  quoteVolume: number; // USD
  takerBuyQuote: number; // USD bought by aggressive buyers
  trades: number;
  closed: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToCandle(r: any[], closed = true): Candle {
  return {
    time: r[0],
    open: +r[1],
    high: +r[2],
    low: +r[3],
    close: +r[4],
    volume: +r[5],
    quoteVolume: +r[7],
    trades: r[8],
    takerBuyQuote: +r[10],
    closed,
  };
}

/** Futures-only coins (no Binance spot market) — their 1s candles are built from perp trades. */
const noSpot = new Set<string>();
export const uses1sTrades = (symbol: string) => noSpot.has(symbol);

/** Aggregate futures trades into 1-second candles. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function tradeTo1s(cur: Candle | undefined, t: { p: string; q: string; T: number; m: boolean }): Candle {
  const time = Math.floor(t.T / 1000) * 1000;
  const p = +t.p;
  const q = +t.q;
  const buy = t.m ? 0 : p * q; // m = buyer is maker → seller was the aggressor
  if (cur && cur.time === time) {
    return { ...cur, high: Math.max(cur.high, p), low: Math.min(cur.low, p), close: p, volume: cur.volume + q, quoteVolume: cur.quoteVolume + p * q, takerBuyQuote: cur.takerBuyQuote + buy, trades: cur.trades + 1 };
  }
  return { time, open: p, high: p, low: p, close: p, volume: q, quoteVolume: p * q, takerBuyQuote: buy, trades: 1, closed: false };
}

async function fetch1sFromTrades(symbol: string, endTime?: number): Promise<Candle[]> {
  if (endTime) return []; // no older 1s history for perps
  type Tr = { a: number; p: string; q: string; T: number; m: boolean };
  const get = async (fromId?: number) => {
    const res = await fetch(`${REST}/fapi/v1/aggTrades?symbol=${symbol}&limit=1000${fromId != null ? `&fromId=${fromId}` : ''}`);
    if (!res.ok) throw new Error(`trades ${res.status}`);
    return (await res.json()) as Tr[];
  };
  // newest 1000, then up to 7 older pages in parallel (by trade id) → ~8000 trades of history
  const latest = await get();
  const first = latest[0]?.a ?? 0;
  const older = await Promise.all(
    Array.from({ length: 7 }, (_, k) => first - 1000 * (k + 1)).filter((id) => id >= 0).map((id) => get(id).catch(() => [] as Tr[])),
  );
  const seen = new Set<number>();
  const trades = [...older.flat(), ...latest].filter((t) => !seen.has(t.a) && seen.add(t.a)).sort((x, y) => x.a - y.a);
  const out: Candle[] = [];
  for (const t of trades) {
    const last = out[out.length - 1];
    const c = tradeTo1s(last, t);
    if (last && c.time === last.time) out[out.length - 1] = c;
    else {
      if (last) last.closed = true;
      out.push(c);
    }
  }
  return out;
}

export async function fetchKlines(symbol: string, interval: Interval, limit = 500, endTime?: number): Promise<Candle[]> {
  const spot = isSpotInterval(interval);
  if (spot && noSpot.has(symbol)) return fetch1sFromTrades(symbol, endTime);
  const q = new URLSearchParams({ symbol, interval, limit: String(spot ? Math.min(limit, 1000) : limit) });
  if (endTime) q.set('endTime', String(endTime));
  const res = await fetch(spot ? `${SPOT_REST}/api/v3/klines?${q}` : `${REST}/fapi/v1/klines?${q}`);
  if (spot && res.status === 400) {
    // no spot market for this coin → fall back to perp trades
    noSpot.add(symbol);
    return fetch1sFromTrades(symbol, endTime);
  }
  if (!res.ok) throw new Error(`klines ${res.status}`);
  const rows: unknown[][] = await res.json();
  const now = Date.now();
  return rows.map((r) => rowToCandle(r, (r[6] as number) < now));
}

/** One coin priced in another: A/B from the two USDT candles of the same bar. */
export function ratioCandle(a: Candle, b: Candle): Candle {
  const open = a.open / b.open;
  const close = a.close / b.close;
  return {
    time: a.time,
    open,
    close,
    // the true high/low of a ratio isn't knowable from two OHLC bars — bound it sensibly
    high: Math.max(open, close, a.high / b.high),
    low: Math.min(open, close, a.low / b.low),
    volume: a.volume,
    quoteVolume: a.quoteVolume,
    takerBuyQuote: a.takerBuyQuote,
    trades: a.trades,
    closed: a.closed && b.closed,
  };
}

export async function fetchPairKlines(symA: string, symB: string, interval: Interval, limit = 500, endTime?: number) {
  const [A, B] = await Promise.all([fetchKlines(symA, interval, limit, endTime), fetchKlines(symB, interval, limit, endTime)]);
  const byTime = new Map(B.map((c) => [c.time, c]));
  const candles: Candle[] = [];
  for (const a of A) {
    const b = byTime.get(a.time);
    if (b) candles.push(ratioCandle(a, b));
  }
  return { candles, lastA: A[A.length - 1] as Candle | undefined, lastB: B[B.length - 1] as Candle | undefined };
}

/** kline payload from the websocket (k object) */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function wsKlineToCandle(k: any): Candle {
  return {
    time: k.t,
    open: +k.o,
    high: +k.h,
    low: +k.l,
    close: +k.c,
    volume: +k.v,
    quoteVolume: +k.q,
    takerBuyQuote: +k.Q,
    trades: k.n,
    closed: k.x,
  };
}

export async function fetchOpenInterest(symbol: string): Promise<number> {
  const res = await fetch(`${REST}/fapi/v1/openInterest?symbol=${symbol}`);
  const j = await res.json();
  return +j.openInterest;
}

export async function fetch24h(symbol: string) {
  const res = await fetch(`${REST}/fapi/v1/ticker/24hr?symbol=${symbol}`);
  const j = await res.json();
  return {
    last: +j.lastPrice,
    open: +j.openPrice,
    high: +j.highPrice,
    low: +j.lowPrice,
    chgPct: +j.priceChangePercent,
    quoteVol: +j.quoteVolume,
  };
}
