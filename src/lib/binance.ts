import { bybitHas, INTERVAL_LABEL, INTERVAL_MS, isBybitSymbol, isHlSymbol, isSpotInterval, isSpotSymbol, type Interval } from './symbols';
import { reconnectingWs } from './ws';

import { BinanceBusyError, binanceFetch, binancePaused } from './binanceGate';

const REST = 'https://fapi.binance.com';
const SPOT_REST = 'https://api.binance.com';
/** Binance moved USDⓈ-M market streams to /market — the old /stream path connects but stays silent. */
export const BINANCE_WS = 'wss://fstream.binance.com/market/stream';
/** Spot streams — only used for 1s candles, which futures don't offer. */
export const BINANCE_SPOT_WS = 'wss://stream.binance.com:9443/stream';

/*
 * Price source for coins Binance trades both ways: futures (the USDⓈ-M perpetual, default) or spot (what the
 * Binance spot page shows). The two differ by the basis, usually a few dollars on BTC.
 */
export type PriceSource = 'futures' | 'spot';
const LS_SOURCE = 'term.pricesource.v1';
let priceSource: PriceSource = (localStorage.getItem(LS_SOURCE) as PriceSource) === 'spot' ? 'spot' : 'futures';
const sourceListeners = new Set<() => void>();
export const getPriceSource = () => priceSource;
export function setPriceSource(s: PriceSource) {
  priceSource = s;
  localStorage.setItem(LS_SOURCE, s);
  sourceListeners.forEach((f) => f());
}
export const onPriceSource = (f: () => void) => {
  sourceListeners.add(f);
  return () => {
    sourceListeners.delete(f);
  };
};
/** perps that have a spot market of the same name (filled from Binance's spot list) */
const spotListed = new Set<string>();
/** every spot market Binance trades, any quote (ETHBTC, SOLBTC, BNBETH…) — the real cross for a pair chart */
const spotCross = new Set<string>();
let spotListLoad: Promise<void> | null = null;
export function loadSpotListed(): Promise<void> {
  spotListLoad ??= loadSpotListedNow();
  return spotListLoad;
}
async function loadSpotListedNow() {
  try {
    const j = await binanceFetch('https://api.binance.com/api/v3/exchangeInfo?permissions=SPOT').then((r) => r.json());
    for (const s of j.symbols ?? []) {
      if (s.status !== 'TRADING') continue;
      spotCross.add(s.symbol);
      if (s.quoteAsset === 'USDT') spotListed.add(s.symbol);
    }
    sourceListeners.forEach((f) => f());
  } catch {
    /* futures prices only */
  }
}
/** does this perp's chart / price come from spot right now */
export const spotMode = (symbol: string) => priceSource === 'spot' && spotListed.has(symbol);

export interface Candle {
  time: number; // open time, ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number; // base
  quoteVolume: number; // USD
  takerBuyQuote: number; // USD bought by aggressive buyers (NaN when the exchange doesn't report it)
  trades: number;
  closed: boolean;
  /** a live update that only knows the latest value: keep the candle's open, widen its high / low */
  merge?: boolean;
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

/** Futures-only coins (no Binance spot market) — their seconds candles (1s, 15s) are built from perp trades. */
const noSpot = new Set<string>();
export const uses1sTrades = (symbol: string) => noSpot.has(symbol);

/** Add one futures trade to the candle it falls in (`step` ms long: 1s or 15s); starts a new candle when it is past `cur`. */
export function tradeToBar(cur: Candle | undefined, t: { p: string; q: string; T: number; m: boolean }, step = 1000): Candle {
  const time = Math.floor(t.T / step) * step;
  const p = +t.p;
  const q = +t.q;
  const buy = t.m ? 0 : p * q; // m = buyer is maker → seller was the aggressor
  if (cur && cur.time === time) {
    return { ...cur, high: Math.max(cur.high, p), low: Math.min(cur.low, p), close: p, volume: cur.volume + q, quoteVolume: cur.quoteVolume + p * q, takerBuyQuote: cur.takerBuyQuote + buy, trades: cur.trades + 1 };
  }
  return { time, open: p, high: p, low: p, close: p, volume: q, quoteVolume: p * q, takerBuyQuote: buy, trades: 1, closed: false };
}

type Trade = { a: number; p: string; q: string; T: number; m: boolean };
const getTrades = async (symbol: string, fromId?: number): Promise<Trade[]> => {
  const res = await binanceFetch(`${REST}/fapi/v1/aggTrades?symbol=${symbol}&limit=1000${fromId != null ? `&fromId=${fromId}` : ''}`);
  if (!res.ok) throw new Error(`trades ${res.status}`);
  return (await res.json()) as Trade[];
};
/** a chart built from trades, by trade number: the first trade of its oldest candle and its newest trade */
const tradeEnds = new Map<string, { first: number; last: number }>();
/** how many requests of 1000 trades one load makes */
const TRADE_PAGES = 8;

/**
 * Candles built from a perp's trades: the newest ~8000, or (endTime: the chart was scrolled back) the
 * ~8000 before the oldest one already loaded.
 */
async function fetchFromTrades(symbol: string, step: number, endTime?: number): Promise<Candle[]> {
  const key = `${symbol}|${step}`;
  const ends = tradeEnds.get(key);
  let pages: (Trade[] | null)[];
  if (endTime) {
    if (!ends || ends.first <= 0) return [];
    const from = Array.from({ length: TRADE_PAGES }, (_, k) => ends.first - 1000 * (k + 1)).filter((id) => id >= 0);
    pages = await Promise.all(from.map((id) => getTrades(symbol, id).catch(() => null)));
  } else {
    const latest = await getTrades(symbol);
    const first = latest[0]?.a ?? 0;
    const from = Array.from({ length: TRADE_PAGES - 1 }, (_, k) => first - 1000 * (k + 1)).filter((id) => id >= 0);
    pages = [latest, ...(await Promise.all(from.map((id) => getTrades(symbol, id).catch(() => null))))];
  }
  // newest page first; only as far back as they join up (one that failed would leave a hole)
  const hole = pages.findIndex((pg) => !pg || !pg.length);
  const kept = (hole < 0 ? pages : pages.slice(0, hole)) as Trade[][];
  const seen = new Set<number>();
  const trades = kept
    .flat()
    .filter((t) => (!endTime || t.a < ends!.first) && !seen.has(t.a) && seen.add(t.a))
    .sort((x, y) => x.a - y.a);
  if (!trades.length) return [];
  const out: Candle[] = [];
  for (const t of trades) {
    const last = out[out.length - 1];
    const c = tradeToBar(last, t, step);
    if (last && c.time === last.time) out[out.length - 1] = c;
    else {
      if (last) last.closed = true;
      out.push(c);
    }
  }
  // the oldest candle starts part-way through: it is left out, and loaded whole when the chart is scrolled back
  let first = trades[0].a;
  if (out.length > 1 && first > 0) {
    first = trades.find((t) => t.T >= out[1].time)!.a;
    out.shift();
  }
  // (an older load ends where the chart begins: its newest candle is complete)
  if (endTime) out[out.length - 1].closed = true;
  tradeEnds.set(key, { first, last: endTime ? ends!.last : trades[trades.length - 1].a });
  return out;
}

/** give up waiting for a catch-up request after this long: live candles matter more than a perfect join */
const CATCH_UP_MS = 4000;
const orGiveUp = <T,>(p: Promise<T>): Promise<T | null> => Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), CATCH_UP_MS))]);

/**
 * Live candles for a futures-only coin's seconds chart, built from its trades. `last` is the chart's
 * newest candle. The history was loaded a moment before this stream was running, so the trades made in
 * between (and after a dropped connection) are fetched and put in first: no trade is left out or counted twice.
 */
export function streamTradeBars(symbol: string, step: number, last: () => Candle | undefined, onCandle: (c: Candle) => void): () => void {
  const key = `${symbol}|${step}`;
  let lastId = tradeEnds.get(key)?.last ?? 0;
  let held: Trade[] | null = null;
  let joined = !lastId; // no history to join up with
  let stopped = false;
  const apply = (t: Trade) => {
    if (stopped || t.a <= lastId) return;
    lastId = t.a;
    onCandle(tradeToBar(last(), t, step));
  };
  const catchUp = () => {
    held = [];
    orGiveUp(getTrades(symbol, lastId + 1)).then((rows) => {
      rows?.forEach(apply);
      const live = held;
      held = null;
      live?.forEach(apply);
    });
  };
  const stop = reconnectingWs({
    url: `${BINANCE_WS}?streams=${symbol.toLowerCase()}@aggTrade`,
    onReopen: () => {
      if (!held && lastId) catchUp();
    },
    onMessage: (m) => {
      const d = m.data;
      if (!d || d.e !== 'aggTrade') return;
      if (!joined) {
        joined = true;
        catchUp();
      }
      if (held) held.push(d);
      else apply(d);
    },
  });
  return () => {
    stopped = true;
    stop();
  };
}

/* ---------------- timeframes an exchange doesn't have, put together from one it does ---------------- */

/**
 * The smaller timeframe a chart is built from when the exchange has no candles of the asked length:
 * 15s from 1s on Binance, 8H and 3D on Bybit (from 4H and 1D), 6H on Hyperliquid (from 2H). Null when
 * the exchange has it (or has nothing to build it from).
 */
function madeFrom(symbol: string, interval: Interval): Interval | null {
  if (isBybitSymbol(symbol)) return interval === '8h' ? '4h' : interval === '3d' ? '1d' : null;
  if (isHlSymbol(symbol)) return interval === '6h' ? '2h' : null;
  return interval === '15s' ? '1s' : null;
}

/** Several candles in a row as one (they must be in time order). */
function joinBars(parts: Candle[], time: number, step: number): Candle {
  const c: Candle = { ...parts[0], time, closed: time + step <= Date.now() };
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    c.high = Math.max(c.high, p.high);
    c.low = Math.min(c.low, p.low);
    c.close = p.close;
    c.volume += p.volume;
    c.quoteVolume += p.quoteVolume;
    c.takerBuyQuote += p.takerBuyQuote;
    c.trades += p.trades;
  }
  return c;
}

/** Small candles into bigger ones, `step` ms long, starting on round times (00:00:00, :15, :30…). */
function toBars(rows: Candle[], step: number): { bars: Candle[]; lastParts: Candle[] } {
  const bars: Candle[] = [];
  let parts: Candle[] = [];
  let at = -1;
  for (const r of rows) {
    const t = Math.floor(r.time / step) * step;
    if (t !== at) {
      if (parts.length) bars.push(joinBars(parts, at, step));
      parts = [];
      at = t;
    }
    parts.push(r);
  }
  if (parts.length) bars.push(joinBars(parts, at, step));
  return { bars, lastParts: parts };
}

/** the small candles inside the newest candle of a built chart: the live stream carries on from them */
const forming = new Map<string, Candle[]>();
/** at most this many 1s candles per load (15 requests): 1000 candles of 15s, a bit over four hours */
const MAX_SECONDS = 15_000;

async function fetchMade(symbol: string, interval: Interval, base: Interval, limit: number, endTime?: number): Promise<Candle[]> {
  const step = INTERVAL_MS[interval];
  const n = step / INTERVAL_MS[base];
  let rows: Candle[];
  if (base === '1s') {
    if (noSpot.has(symbol)) return fetchFromTrades(symbol, step, endTime);
    const end = endTime ?? Date.now();
    const pages = Math.max(1, Math.ceil(Math.min(limit * n, MAX_SECONDS) / 1000));
    // each request is the 1000 seconds before the one after it
    const page = (k: number) => fetchSpotKlines(symbol, '1s', 1000, end - k * 1_000_000);
    let first: Candle[];
    try {
      first = await page(0);
    } catch (e) {
      if (!/klines 400/.test(String(e))) throw e;
      // no spot market for this coin → its perp trades
      noSpot.add(symbol);
      return fetchFromTrades(symbol, step, endTime);
    }
    const older = await Promise.all(Array.from({ length: pages - 1 }, (_, k) => page(k + 1).catch(() => null)));
    // only as far back as the pages join up: one that failed would leave a hole
    const hole = older.findIndex((p) => !p || !p.length);
    const kept = (hole < 0 ? older : older.slice(0, hole)) as Candle[][];
    const seen = new Set<number>();
    rows = [...kept.reverse().flat(), ...first].filter((c) => !seen.has(c.time) && seen.add(c.time)).sort((a, b) => a.time - b.time);
    // the oldest candle usually starts part-way through: leave it out rather than show a short one
    const whole = rows.findIndex((c) => c.time % step === 0);
    if (whole > 0 && rows.length >= 1000) rows = rows.slice(whole);
  } else {
    rows = await fetchKlines(symbol, base, Math.min(limit * n, 1000), endTime);
  }
  const { bars, lastParts } = toBars(rows, step);
  if (!endTime) forming.set(`${symbol}|${interval}`, lastParts);
  return bars;
}

/**
 * Live candles of a built timeframe: the small ones as they arrive, joined into the candle they belong to.
 * The history was loaded a moment before this stream was running, and a 1s candle is only sent once, when
 * its second ends. So when the first live one arrives, the ones that ended in between are fetched and put
 * in first: no second is missing from the candle that is forming.
 */
function streamMade(symbol: string, interval: Interval, base: Interval, onCandle: (c: Candle) => void): () => void {
  const step = INTERVAL_MS[interval];
  const seed = forming.get(`${symbol}|${interval}`) ?? [];
  let at = seed.length ? Math.floor(seed[0].time / step) * step : -1;
  let parts = new Map(seed.map((c) => [c.time, c]));
  let stopped = false;
  const feed = (c: Candle) => {
    if (stopped) return;
    const t = Math.floor(c.time / step) * step;
    if (t < at) return; // older than what is on the chart
    if (t > at) {
      parts = new Map();
      at = t;
    }
    parts.set(c.time, c);
    onCandle(joinBars([...parts.values()].sort((a, b) => a.time - b.time), t, step));
  };
  let held: Candle[] | null = null;
  let joined = false;
  const stop = streamKlines(symbol, base, (c) => {
    if (!joined) {
      joined = true;
      held = [];
      const since = at >= 0 ? at : c.time - step;
      const n = Math.min(1000, Math.ceil((Date.now() - since) / INTERVAL_MS[base]) + 3);
      orGiveUp(fetchKlines(symbol, base, n)).then((rows) => {
        // finished ones only: the one still forming comes from the stream
        rows?.filter((r) => r.closed && r.time >= since).forEach(feed);
        const live = held;
        held = null;
        live?.forEach(feed);
      });
    }
    if (held) held.push(c);
    else feed(c);
  });
  return () => {
    stopped = true;
    stop();
  };
}

/* ---------------- Bybit (coins Binance futures doesn't list) ---------------- */

const BYBIT_IV: Partial<Record<Interval, string>> = { '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '2h': '120', '4h': '240', '6h': '360', '12h': '720', '1d': 'D', '1w': 'W', '1M': 'M' };
const BYBIT_WS = 'wss://stream.bybit.com/v5/public/linear';

// Bybit has no taker-buy split; half is the neutral guess
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const bybitCandle = (start: number, o: any, h: any, l: any, c: any, v: any, q: any, closed: boolean): Candle => ({
  time: start,
  open: +o,
  high: +h,
  low: +l,
  close: +c,
  volume: +v,
  quoteVolume: +q,
  // Bybit / Hyperliquid candles don't say how much was aggressive buying: unknown, not a made-up 50/50
  takerBuyQuote: NaN,
  trades: 0,
  closed,
});

async function fetchBybitKlines(symbol: string, interval: Interval, limit: number, endTime?: number): Promise<Candle[]> {
  const iv = BYBIT_IV[interval];
  if (!iv) throw new Error(`${INTERVAL_LABEL[interval]} candles aren’t available for this coin — pick 1m or higher`);
  const q = new URLSearchParams({ category: 'linear', symbol, interval: iv, limit: String(Math.min(1000, limit)) });
  if (endTime) q.set('end', String(endTime));
  const res = await fetchRetry(`https://api.bybit.com/v5/market/kline?${q}`);
  if (!res.ok) throw new Error(`klines ${res.status}`);
  const j = await res.json();
  const rows: string[][] = j.result?.list ?? [];
  const now = Date.now();
  const step = INTERVAL_MS[interval];
  return rows.reverse().map((r) => bybitCandle(+r[0], r[1], r[2], r[3], r[4], r[5], r[6], +r[0] + step <= now));
}

/* ---------------- calculated markets (synthetic.ts registers them) ---------------- */

export interface SyntheticMarket {
  fetch: (interval: Interval, limit: number, endTime?: number) => Promise<Candle[]>;
  stream: (interval: Interval, onCandle: (c: Candle) => void) => () => void;
}
const synthetic = new Map<string, SyntheticMarket>();
export const registerSynthetic = (symbol: string, m: SyntheticMarket) => synthetic.set(symbol, m);

/* ---------------- Hyperliquid (stock indexes) ---------------- */

const HL_INFO = 'https://api.hyperliquid.xyz/info';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const hlCandle = (k: any): Candle => bybitCandle(+k.t, k.o, k.h, k.l, k.c, k.v, +k.v * +k.c, +k.T < Date.now());

async function fetchHlKlines(coin: string, interval: Interval, limit: number, endTime?: number): Promise<Candle[]> {
  if (isSpotInterval(interval)) throw new Error(`${INTERVAL_LABEL[interval]} candles aren’t available for this market — pick 1m or higher`);
  const end = endTime ?? Date.now();
  const res = await fetch(HL_INFO, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'candleSnapshot', req: { coin, interval, startTime: end - Math.min(5000, limit) * INTERVAL_MS[interval], endTime: end } }),
  });
  if (!res.ok) throw new Error(`klines ${res.status}`);
  return ((await res.json()) as unknown[]).map(hlCandle);
}

/** Where a market's candles come from, for the chart legend. */
/** charts whose last load came from a stand-in while Binance futures was busy */
const standInUsed = new Map<string, string>();

export function sourceLabel(symbol: string, interval?: Interval): string {
  const plain = !synthetic.has(symbol) && !isBybitSymbol(symbol) && !isHlSymbol(symbol);
  if (interval && isSpotInterval(interval) && plain) return noSpot.has(symbol) ? 'Binance Perp · from trades' : 'Binance Spot';
  const alt = standInUsed.get(symbol);
  if (alt) return `${alt} (Binance busy)`;
  if (symbol.startsWith('ECB:')) return 'ECB daily reference rate';
  if (synthetic.has(symbol)) return 'calculated live';
  if (isBybitSymbol(symbol)) return 'Bybit Perp';
  if (isHlSymbol(symbol)) return 'Hyperliquid';
  if (isSpotSymbol(symbol) || spotMode(symbol)) return 'Binance Spot';
  return 'Binance Perp';
}

/** Live candles for a perp, from whichever exchange lists it. Returns a stop function. */
export function streamKlines(symbol: string, interval: Interval, onCandle: (c: Candle) => void): () => void {
  const syn = synthetic.get(symbol);
  if (syn) return syn.stream(interval, onCandle);
  const base = madeFrom(symbol, interval);
  if (base) return streamMade(symbol, interval, base, onCandle);
  const binance = !isBybitSymbol(symbol) && !isHlSymbol(symbol);
  if (interval === '1s' && binance && noSpot.has(symbol)) {
    // a futures-only coin: its seconds come from the perp's trades
    let cur: Candle | undefined;
    return streamTradeBars(symbol, 1000, () => cur, (c) => onCandle((cur = c)));
  }

  // When the connection comes back after dropping (the phone slept, the network changed), the candles
  // made meanwhile are loaded and handed over in order before the live ones go on, so a chart has no hole.
  let lastTime = 0;
  let held: Candle[] | null = null;
  let stopped = false;
  const give = (c: Candle) => {
    if (stopped) return;
    if (held) return void held.push(c);
    if (c.time > lastTime) lastTime = c.time;
    onCandle(c);
  };
  const onReopen = () => {
    if (!lastTime || held || stopped) return;
    const since = lastTime;
    held = [];
    fetchKlines(symbol, interval, Math.min(1000, Math.ceil((Date.now() - since) / INTERVAL_MS[interval]) + 2))
      .then((rows) => {
        const live = held;
        held = null;
        rows.filter((r) => r.time >= since).forEach(give);
        live?.forEach(give);
      })
      .catch(() => {
        const live = held;
        held = null;
        live?.forEach(give);
      });
  };
  const stopWith = (stop: () => void) => () => {
    stopped = true;
    stop();
  };

  // (1s candles only exist on spot, whichever price source is chosen)
  if (isSpotSymbol(symbol) || spotMode(symbol) || (interval === '1s' && binance)) {
    return stopWith(
      reconnectingWs({
        url: `${BINANCE_SPOT_WS}?streams=${symbol.toLowerCase()}@kline_${interval}`,
        onReopen,
        onMessage: (m) => {
          const k = m.data?.k;
          if (k) give(wsKlineToCandle(k));
        },
      }),
    );
  }
  if (isHlSymbol(symbol)) {
    const sub = { type: 'candle', coin: symbol, interval };
    return stopWith(
      reconnectingWs({
        url: 'wss://api.hyperliquid.xyz/ws',
        ping: { every: 30_000, payload: JSON.stringify({ method: 'ping' }) },
        onOpen: (ws) => ws.send(JSON.stringify({ method: 'subscribe', subscription: sub })),
        onReopen,
        onMessage: (m) => {
          if (m.channel === 'candle' && m.data?.s === symbol && m.data?.i === interval) give(hlCandle(m.data));
        },
      }),
    );
  }
  if (isBybitSymbol(symbol)) {
    const topic = `kline.${BYBIT_IV[interval]}.${symbol}`;
    return stopWith(
      reconnectingWs({
        url: BYBIT_WS,
        ping: { every: 20_000, payload: JSON.stringify({ op: 'ping' }) },
        onOpen: (ws) => ws.send(JSON.stringify({ op: 'subscribe', args: [topic] })),
        onReopen,
        onMessage: (m) => {
          if (m.topic !== topic || !Array.isArray(m.data)) return;
          for (const k of m.data) give(bybitCandle(+k.start, k.open, k.high, k.low, k.close, k.volume, k.turnover, !!k.confirm));
        },
      }),
    );
  }
  return stopWith(
    reconnectingWs({
      url: `${BINANCE_WS}?streams=${symbol.toLowerCase()}@kline_${interval}`,
      onReopen,
      onMessage: (m) => {
        const k = m.data?.k;
        if (k) give(wsKlineToCandle(k));
      },
    }),
  );
}

/** fetch, waiting and trying again (up to 3 times) when the exchange answers "too many requests" (429 / 418) */
async function fetchRetry(url: string, init?: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, init);
    if ((res.status !== 429 && res.status !== 418) || attempt >= 3) return res;
    const wait = Math.min(15, +(res.headers.get('Retry-After') ?? 0) || 2 * (attempt + 1));
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
}

export async function fetchKlines(symbol: string, interval: Interval, limit = 500, endTime?: number): Promise<Candle[]> {
  const syn = synthetic.get(symbol);
  if (syn) {
    // calculated markets follow the clock for their live candle, which only works for timeframes that start on round times
    if (interval === '15s' || interval === '3d' || interval === '1M') throw new Error(`${INTERVAL_LABEL[interval]} candles aren’t available for this market — pick another timeframe`);
    return syn.fetch(interval, limit, endTime);
  }
  const base = madeFrom(symbol, interval);
  if (base) return fetchMade(symbol, interval, base, limit, endTime);
  if (isBybitSymbol(symbol)) return fetchBybitKlines(symbol, interval, limit, endTime);
  if (isHlSymbol(symbol)) return fetchHlKlines(symbol, interval, limit, endTime);
  if ((isSpotSymbol(symbol) || spotMode(symbol)) && interval !== '1s') return fetchSpotKlines(symbol, interval, limit, endTime);
  const spot = isSpotInterval(interval);
  if (spot && noSpot.has(symbol)) return fetchFromTrades(symbol, 1000, endTime);
  // Binance futures has asked to wait: load the same coin from Bybit's perp (prices within cents) or from
  // Binance spot (a separate limit) right away, instead of keeping the chart waiting
  if (!spot && binancePaused('futures')) {
    const alt = await standIn(symbol, interval, limit, endTime);
    if (alt) return alt;
  }
  const q = new URLSearchParams({ symbol, interval, limit: String(spot ? Math.min(limit, 1000) : limit) });
  if (endTime) q.set('endTime', String(endTime));
  let res: Response;
  try {
    res = await binanceFetch(spot ? `${SPOT_REST}/api/v3/klines?${q}` : `${REST}/fapi/v1/klines?${q}`, undefined, false, !spot);
  } catch (e) {
    // Binance said wait on this very request: the stand-in now, or wait for Binance if there's none
    const alt = !spot && (await standIn(symbol, interval, limit, endTime));
    if (alt) return alt;
    if (!(e instanceof BinanceBusyError)) throw e;
    res = await binanceFetch(`${REST}/fapi/v1/klines?${q}`);
  }
  if (spot && res.status === 400) {
    // no spot market for this coin → fall back to perp trades
    noSpot.add(symbol);
    return fetchFromTrades(symbol, 1000, endTime);
  }
  if (!res.ok) throw new Error(`klines ${res.status}`);
  const rows: unknown[][] = await res.json();
  if (!spot) standInUsed.delete(symbol);
  const now = Date.now();
  const out = rows.map((r) => rowToCandle(r, (r[6] as number) < now));
  // a perp younger than the asset: continue further back with an older market that tracks the same thing
  const older = OLDER_HISTORY[symbol];
  if (older && !spot && out.length < limit) {
    const before = out.length ? out[0].time - 1 : endTime;
    const prev = await fetchSpotKlines(older, interval, limit - out.length, before).catch(() => [] as Candle[]);
    return [...prev.filter((c) => !out.length || c.time < out[0].time), ...out];
  }
  return out;
}

/** the same market elsewhere while Binance futures is busy: Bybit's perp, else Binance spot; null if neither */
async function standIn(symbol: string, interval: Interval, limit: number, endTime?: number): Promise<Candle[] | null> {
  try {
    if (bybitHas(symbol) && BYBIT_IV[interval]) {
      const cs = await fetchBybitKlines(symbol, interval, limit, endTime);
      standInUsed.set(symbol, 'Bybit Perp');
      return cs;
    }
    if (spotListed.has(symbol)) {
      const cs = await fetchSpotKlines(symbol, interval, limit, endTime);
      standInUsed.set(symbol, 'Binance Spot');
      return cs;
    }
  } catch {
    /* fall through to waiting for Binance */
  }
  return null;
}

/**
 * Binance's gold perp (XAU) only started in late 2025. Before that its chart continues with PAX Gold
 * (PAXG, one token = one troy ounce of gold, on Binance spot since 2020), which tracks the gold price.
 */
const OLDER_HISTORY: Record<string, string> = { XAUUSDT: 'PAXGUSDT' };

async function fetchSpotKlines(symbol: string, interval: Interval, limit: number, endTime?: number): Promise<Candle[]> {
  const q = new URLSearchParams({ symbol, interval, limit: String(Math.min(limit, 1000)) });
  if (endTime) q.set('endTime', String(endTime));
  const res = await binanceFetch(`${SPOT_REST}/api/v3/klines?${q}`);
  if (!res.ok) throw new Error(`klines ${res.status}`);
  const now = Date.now();
  return ((await res.json()) as unknown[][]).map((r) => rowToCandle(r, (r[6] as number) < now));
}

/** One coin priced in another: A/B from the two USDT candles of the same bar (× scale for per-1000 quotes). */
export function ratioCandle(a: Candle, b: Candle, scale = 1): Candle {
  const open = (a.open / b.open) * scale;
  const close = (a.close / b.close) * scale;
  return {
    time: a.time,
    open,
    close,
    // the true high/low of a ratio isn't knowable from two OHLC bars — bound it sensibly
    high: Math.max(open, close, (a.high / b.high) * scale),
    low: Math.min(open, close, (a.low / b.low) * scale),
    volume: a.volume,
    quoteVolume: a.quoteVolume,
    takerBuyQuote: a.takerBuyQuote,
    trades: a.trades,
    closed: a.closed && b.closed,
  };
}

/** Binance's own market for a pair (ETHUSDT + BTCUSDT → ETHBTC), or null when it doesn't trade one */
export function pairCross(symA: string, symB: string): string | null {
  const ba = symA.replace(/USDT$/, '');
  const bb = symB.replace(/USDT$/, '');
  return /^[A-Z]+$/.test(ba) && /^[A-Z]+$/.test(bb) && spotCross.has(ba + bb) ? ba + bb : null;
}

export async function fetchPairKlines(symA: string, symB: string, interval: Interval, limit = 500, endTime?: number, scale = 1) {
  // where Binance trades the pair itself (ETHBTC, SOLBTC…) its real candles are used: a ratio of two
  // candles knows the open and close but not the true high / low (wicks come out ~30% too short)
  // Binance's list of markets first (a few seconds at most), or a pair chart opened right at start-up misses its cross
  await Promise.race([loadSpotListed(), new Promise((r) => setTimeout(r, 4000))]);
  const cross = pairCross(symA, symB);
  const [A, B, X] = await Promise.all([
    fetchKlines(symA, interval, limit, endTime),
    fetchKlines(symB, interval, limit, endTime),
    cross ? fetchSpotKlines(cross, interval, limit, endTime).catch(() => null) : Promise.resolve(null),
  ]);
  const byTime = new Map(B.map((c) => [c.time, c]));
  const crossAt = new Map((X ?? []).map((c) => [c.time, c]));
  const candles: Candle[] = [];
  for (const a of A) {
    const b = byTime.get(a.time);
    if (!b) continue;
    const x = crossAt.get(a.time);
    // the cross's own prices; the volume stays the first coin's (in USD), like every other chart
    candles.push(x ? { ...a, open: x.open * scale, high: x.high * scale, low: x.low * scale, close: x.close * scale, closed: a.closed && b.closed } : ratioCandle(a, b, scale));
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
  const res = await binanceFetch(`${REST}/fapi/v1/openInterest?symbol=${symbol}`);
  const j = await res.json();
  return +j.openInterest;
}

export async function fetch24h(symbol: string) {
  const res = await binanceFetch(`${REST}/fapi/v1/ticker/24hr?symbol=${symbol}`);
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
