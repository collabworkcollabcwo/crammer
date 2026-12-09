/**
 * Live market feed: tickers, funding, open interest (Binance USDⓈ-M perps)
 * + liquidations aggregated from Binance, Bybit and OKX.
 */
import { binanceFetch } from './binanceGate';
import { BINANCE_PING, BINANCE_SPOT_WS, BINANCE_WS, fetchKlines, fetchOpenInterest, getPriceSource, loadSpotListed, onPriceSource, spotMode } from './binance';
import { startMcap } from './mcap';
import { useMemo } from 'react';
import { createStore, useStore } from './store';
import { bybitSymbolFor, coinForOkxBase, coinsStore, getMyCoins, loadOkxContracts, loadUniverse, meta, okxBaseFor, okxContractSize, pairParts, type Coin, pairScale, coinOfBybitSymbol } from './symbols';
import { every, onWake, reconnectingWs } from './ws';

export interface Ticker {
  last: number;
  open24: number;
  high24: number;
  low24: number;
  chgPct: number;
  quoteVol24: number;
  /** direction of the latest tick, for flashing */
  tick: 1 | -1 | 0;
  ts: number;
  /**
   * When `last` was the price, on the exchange's clock (ms). Several live feeds can carry one market's
   * price (every trade, a once-a-second summary, an open chart's candles): a price only ever gives way
   * to a newer one, so every place that shows it has the same number. (For a quote or a calculated
   * value there is no such clock: this device's.)
   */
  at: number;
}

export interface Funding {
  /** paid every `hours` (fraction): many Binance / Bybit perps pay every 4h or 1h, not 8h */
  rate: number;
  /** hours between payments */
  hours: number;
  next: number;
  mark: number;
  index: number;
}

export type Exch = 'BIN' | 'BYB' | 'OKX';
export interface Liq {
  id: string;
  ts: number;
  coin: Coin;
  exch: Exch;
  /** which positions got liquidated */
  side: 'long' | 'short';
  price: number;
  usd: number;
}

export interface MarketState {
  tickers: Partial<Record<Coin, Ticker>>;
  funding: Partial<Record<Coin, Funding>>;
  oi: Partial<Record<Coin, number>>; // open interest in coins (× price for USD)
  conn: Record<'binance' | 'bybit' | 'okx', boolean>;
  liqs: Liq[]; // ascending by ts, last 24h
  liqSince: number; // earliest ts we have coverage for
}

export const market = createStore<MarketState>({
  tickers: {},
  funding: {},
  oi: {},
  conn: { binance: false, bybit: false, okx: false },
  liqs: [],
  liqSince: Date.now(),
});

/** Ticker of a pair (ETH/BTC) from its two USDT tickers. */
export function pairTicker(a: Ticker | undefined, b: Ticker | undefined, scale = 1): Ticker | undefined {
  if (!a || !b || !b.last) return undefined;
  const last = (a.last / b.last) * scale;
  const open = a.open24 && b.open24 ? (a.open24 / b.open24) * scale : last;
  return { last, open24: open, high24: Math.max(last, open), low24: Math.min(last, open), chgPct: open ? (last / open - 1) * 100 : 0, quoteVol24: a.quoteVol24, tick: 0, ts: Math.max(a.ts, b.ts), at: Math.max(a.at, b.at) };
}

/** Live ticker for a coin or a pair. */
export function useTicker(coin: Coin): Ticker | undefined {
  const pp = pairParts(coin);
  const a = useStore(market, (s) => s.tickers[pp ? pp[0] : coin]);
  const b = useStore(market, (s) => (pp ? s.tickers[pp[1]] : undefined));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (pp ? pairTicker(a, b, pairScale(coin)) : a), [a, b, coin]);
}

const DAY = 86_400_000;
// v2: history saved before OKX contract sizes were awaited could hold OKX liquidations counted up to 100×
// too big (a BTC contract is 0.01 BTC); it is dropped and refilled from the exchanges
const LS_KEY = 'term.liqs.v2';
try {
  localStorage.removeItem('term.liqs.v1');
} catch {
  /* private mode */
}

/* ---------------- liquidation buffer ---------------- */

const seen = new Set<string>();
let pending: Liq[] = [];
const liqListeners = new Set<(l: Liq) => void>();

/** Subscribe to individual liquidations as they arrive (used by charts for markers). */
export function onLiq(fn: (l: Liq) => void) {
  liqListeners.add(fn);
  return () => liqListeners.delete(fn);
}

function pushLiq(l: Liq, live = true) {
  // only keep liquidations for the coins in the ticker bar, so storage stays small
  if (!isFinite(l.usd) || l.usd <= 0 || seen.has(l.id) || !getMyCoins().includes(l.coin)) return;
  seen.add(l.id);
  pending.push(l);
  if (live) liqListeners.forEach((fn) => fn(l));
}

function flushLiqs() {
  if (!pending.length) return;
  const cutoff = Date.now() - DAY;
  const add = pending;
  pending = [];
  market.set((s) => {
    const merged = s.liqs.concat(add).filter((l) => l.ts >= cutoff);
    merged.sort((a, b) => a.ts - b.ts);
    return { liqs: merged };
  });
}

function persistLiqs() {
  try {
    const { liqs, liqSince } = market.get();
    localStorage.setItem(LS_KEY, JSON.stringify({ liqSince, liqs }));
  } catch {
    /* storage full — not critical */
  }
}

function restoreLiqs() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return;
    const { liqs, liqSince } = JSON.parse(raw) as { liqs: Liq[]; liqSince: number };
    const cutoff = Date.now() - DAY;
    const keep = liqs.filter((l) => l.ts >= cutoff);
    keep.forEach((l) => seen.add(l.id));
    market.set({ liqs: keep, liqSince: Math.max(liqSince, cutoff) });
  } catch {
    /* ignore corrupt cache */
  }
}

/* ---------------- Binance ---------------- */

/** Binance funding intervals that aren't the default 8h (most coins pay every 4h, a few every hour) */
const binanceFundingHours = new Map<string, number>();
binanceFetch('https://fapi.binance.com/fapi/v1/fundingInfo')
  .then((r) => r.json())
  .then((rows: { symbol: string; fundingIntervalHours: number }[]) => {
    for (const r of rows) if (r.fundingIntervalHours > 0) binanceFundingHours.set(r.symbol, r.fundingIntervalHours);
  })
  .catch(() => {});

/** the yearly rate a funding rate adds up to (paid 24 / hours times a day) */
export const fundingApr = (f: Funding) => f.rate * (24 / f.hours) * 365;
/** "0.0100% / 4h" */
export const fundingText = (f: Funding | undefined) => (f ? `${(f.rate * 100).toFixed(4)}% / ${f.hours}h` : '—');

/** "DOGEUSDT" → "DOGE"; other quote assets are ignored. */
const binToCoin = (sym: string): Coin | null => (typeof sym === 'string' && sym.endsWith('USDT') ? sym.slice(0, -4) : null);

function startBinance() {
  // all-market streams: every perp's price, funding and liquidations in one socket
  const streams = ['!miniTicker@arr', '!markPrice@arr@1s', '!forceOrder@arr'].join('/');
  return reconnectingWs({
    url: `${BINANCE_WS}?streams=${streams}`,
    // every market's price arrives once a second: ten silent seconds mean the connection is dead
    quietMs: 10_000,
    onStatus: (up) => market.set((s) => ({ conn: { ...s.conn, binance: up } })),
    onMessage: (m) => {
      const { stream, data } = m;
      if (!stream || !data) return;
      if (stream.startsWith('!miniTicker')) {
        const arr = Array.isArray(data) ? data : [data];
        market.set((s) => {
          const tickers = { ...s.tickers };
          for (const d of arr) {
            const coin = binToCoin(d.s);
            if (!coin) continue;
            const prev = tickers[coin];
            // in SPOT mode a coin listed on Binance spot takes its numbers from the spot feed below
            if (spotMode(d.s) && spotTs[coin] && Date.now() - spotTs[coin] < 5000) continue;
            // coins on screen get every trade (watchLive); this once-a-second summary must not set them back,
            // nor may it replace a price that is newer than itself
            const keep = prev && ((liveTs[coin] && Date.now() - liveTs[coin] < 3000) || prev.at > d.E);
            const last = keep ? prev.last : +d.c;
            const open = +d.o;
            const tick: Ticker['tick'] = prev ? (last > prev.last ? 1 : last < prev.last ? -1 : prev.tick) : 0;
            tickers[coin] = { last, open24: open, high24: +d.h, low24: +d.l, chgPct: open ? ((last - open) / open) * 100 : 0, quoteVol24: +d.q, tick, ts: d.E, at: keep ? prev.at : d.E };
          }
          return { tickers };
        });
      } else if (stream.startsWith('!markPrice')) {
        const arr = Array.isArray(data) ? data : [data];
        const upd: Partial<Record<Coin, Funding>> = {};
        for (const d of arr) {
          const coin = binToCoin(d.s);
          if (coin) upd[coin] = { rate: +d.r, hours: binanceFundingHours.get(d.s) ?? 8, next: d.T, mark: +d.p, index: +d.i };
        }
        if (Object.keys(upd).length) market.set((s) => ({ funding: { ...s.funding, ...upd } }));
      } else if (stream.startsWith('!forceOrder')) {
        const evs = Array.isArray(data) ? data : [data];
        for (const ev of evs) {
          const o = ev.o;
          const coin = o && binToCoin(o.s);
          if (!coin) continue;
          const price = +o.ap || +o.p;
          const qty = +o.z || +o.q;
          pushLiq({ id: `BIN-${o.T}-${o.s}-${o.q}`, ts: o.T, coin, exch: 'BIN', side: o.S === 'SELL' ? 'long' : 'short', price, usd: price * qty });
        }
      }
    },
  });
}

/* ---------------- SPOT mode: Binance spot's own 24h numbers ---------------- */

/** when the spot feed last set each coin (the futures feed leaves those coins alone meanwhile) */
const spotTs: Record<string, number> = {};
let spotAllStop: (() => void) | null = null;
/**
 * In SPOT mode every coin that Binance also lists on spot shows spot's price, 24h change, high, low and
 * volume — all from the same market (mixing a spot price with futures' 24h open would skew the %).
 */
function syncSpotAll() {
  const want = getPriceSource() === 'spot';
  if (want === !!spotAllStop) return;
  if (!want) {
    spotAllStop?.();
    spotAllStop = null;
    for (const k of Object.keys(spotTs)) delete spotTs[k];
    return;
  }
  spotAllStop = reconnectingWs({
    url: `${BINANCE_SPOT_WS}?streams=!miniTicker@arr`,
    quietMs: 10_000,
    onMessage: (m) => {
      const arr = Array.isArray(m.data) ? m.data : m.data ? [m.data] : [];
      if (!arr.length || getPriceSource() !== 'spot') return;
      market.set((s) => {
        const tickers = { ...s.tickers };
        for (const d of arr) {
          const coin = binToCoin(d.s);
          // only coins whose futures symbol is the same spot symbol (not 1000PEPE vs PEPE)
          if (!coin || !spotMode(d.s) || meta(coin).binance !== d.s) continue;
          const prev = tickers[coin];
          // the first spot price after switching to SPOT replaces the futures one, whatever its time
          const keep = prev && spotTs[coin] && ((liveTs[coin] && Date.now() - liveTs[coin] < 3000) || prev.at > d.E);
          const last = keep ? prev.last : +d.c;
          const open = +d.o;
          spotTs[coin] = Date.now();
          tickers[coin] = { last, open24: open, high24: Math.max(+d.h, last), low24: Math.min(+d.l, last), chgPct: open ? ((last - open) / open) * 100 : 0, quoteVol24: +d.q, tick: prev ? (last > prev.last ? 1 : last < prev.last ? -1 : prev.tick) : 0, ts: d.E, at: keep ? prev.at : d.E };
        }
        return { tickers };
      });
    },
  });
}

/* ---------------- every trade, for the coins on screen ---------------- */

/**
 * The all-market feed above only updates once a second (and arrives up to a second late). For the coins
 * someone is looking at — the top bar and every open chart — the price follows Binance's trade stream,
 * so it moves with every trade like on Binance itself.
 */
const liveWatch = new Map<Coin, number>();
const liveTs: Record<string, number> = {};
let liveStop: (() => void) | null = null;
let liveFlush: (() => void) | null = null;
let liveKey = '';
let liveTimer: ReturnType<typeof setTimeout> | undefined;

/** Follow these coins trade by trade while the returned function hasn't been called. */
export function watchLive(coins: Coin[]): () => void {
  coins.forEach((c) => liveWatch.set(c, (liveWatch.get(c) ?? 0) + 1));
  scheduleLive();
  return () => {
    coins.forEach((c) => {
      const n = (liveWatch.get(c) ?? 1) - 1;
      if (n > 0) liveWatch.set(c, n);
      else liveWatch.delete(c);
    });
    scheduleLive();
  };
}
function scheduleLive() {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(restartLive, 300);
}
function restartLive() {
  const coins = [...new Set([...getMyCoins(), ...liveWatch.keys()])].filter((c) => !pairParts(c) && (meta(c).src === 'binance' || meta(c).src === 'spot'));
  const onSpot = (c: Coin) => meta(c).src === 'spot' || spotMode(meta(c).binance);
  const key = `${getPriceSource()}|${coins.sort().join(',')}`;
  if (key === liveKey) return;
  liveKey = key;
  liveStop?.();
  liveFlush?.();
  liveStop = liveFlush = null;
  if (!coins.length) return;
  const bySymbol = new Map(coins.map((c) => [meta(c).binance, c]));
  const pending = new Map<Coin, { p: number; T: number }>();
  const onTrade = (m: { data?: { e?: string; s: string; p: string; T: number } }) => {
    const d = m.data;
    if (!d || d.e !== 'aggTrade') return;
    const coin = bySymbol.get(d.s);
    if (!coin) return;
    // (only noted here: a busy coin makes hundreds of trades a second, and each write redraws the screen)
    pending.set(coin, { p: +d.p, T: d.T });
  };
  const fut = coins.filter((c) => !onSpot(c));
  const spot = coins.filter(onSpot);
  const stops = [
    fut.length ? reconnectingWs({ url: `${BINANCE_WS}?streams=${fut.map((c) => `${meta(c).binance.toLowerCase()}@aggTrade`).join('/')}`, ping: BINANCE_PING, onMessage: onTrade }) : null,
    spot.length ? reconnectingWs({ url: `${BINANCE_SPOT_WS}?streams=${spot.map((c) => `${meta(c).binance.toLowerCase()}@aggTrade`).join('/')}`, ping: BINANCE_PING, onMessage: onTrade }) : null,
  ];
  liveStop = () => stops.forEach((s) => s?.());
  // at most 10 screen updates a second (in a background tab two: see `every`)
  const flush = () => {
    if (!pending.size) return;
    const batch = [...pending];
    pending.clear();
    market.set((s) => {
      const tickers = { ...s.tickers };
      for (const [coin, { p, T }] of batch) {
        const prev = tickers[coin];
        liveTs[coin] = Date.now();
        // (a price that is already newer than this trade stays: an open chart's candle got here first)
        if (!prev || prev.at > T) continue;
        const tick: Ticker['tick'] = p > prev.last ? 1 : p < prev.last ? -1 : prev.tick;
        tickers[coin] = { ...prev, last: p, high24: Math.max(prev.high24, p), low24: Math.min(prev.low24, p), chgPct: prev.open24 ? ((p - prev.open24) / prev.open24) * 100 : prev.chgPct, tick, ts: T, at: T };
      }
      return { tickers };
    });
  };
  liveFlush = every(100, flush);
}

/**
 * A price from another live feed of the same market: the close of an open chart's newest candle, with the
 * exchange's clock for it. It is taken when it is newer than the price showing, so the title, the tab and
 * the lists are never behind the chart (see lib/livePrice.ts for the other direction).
 */
export function offerPrice(coin: Coin, price: number, at: number) {
  // (in a background tab nobody is comparing the two, and the tab should do as little as it can)
  if (document.hidden) return;
  const now = market.get().tickers[coin];
  if (!now || !(price > 0) || !(at > now.at)) return;
  market.set((s) => {
    const prev = s.tickers[coin];
    if (!prev || !(at > prev.at)) return {};
    // the same price, only confirmed for a later moment: nothing to show, nothing flashes
    if (price === prev.last) return { tickers: { ...s.tickers, [coin]: { ...prev, at } } };
    const tick: Ticker['tick'] = price > prev.last ? 1 : -1;
    return { tickers: { ...s.tickers, [coin]: { ...prev, last: price, high24: Math.max(prev.high24, price), low24: Math.min(prev.low24, price), chgPct: prev.open24 ? ((price - prev.open24) / prev.open24) * 100 : prev.chgPct, tick, ts: at, at } } };
  });
}

/* ---------------- Bybit ---------------- */

function startBybit() {
  // only coins Bybit really lists, under Bybit's own names: one unknown name makes Bybit refuse the whole request
  const bySymbol = new Map<string, Coin>();
  for (const c of getMyCoins()) {
    const sym = bybitSymbolFor(c);
    if (sym) bySymbol.set(sym, c);
  }
  const topics = [...bySymbol.keys()].map((sym) => `allLiquidation.${sym}`);
  if (!topics.length) return () => {};
  return reconnectingWs({
    url: 'wss://stream.bybit.com/v5/public/linear',
    ping: { every: 20_000, payload: JSON.stringify({ op: 'ping' }) },
    onStatus: (up) => market.set((s) => ({ conn: { ...s.conn, bybit: up } })),
    // Bybit takes at most 10 topics per request
    onOpen: (ws) => {
      for (let i = 0; i < topics.length; i += 10) ws.send(JSON.stringify({ op: 'subscribe', args: topics.slice(i, i + 10) }));
    },
    onMessage: (m) => {
      if (!m.topic?.startsWith('allLiquidation') || !Array.isArray(m.data)) return;
      for (const d of m.data) {
        const coin = bySymbol.get(d.s) ?? coinOfBybitSymbol(d.s);
        if (!coin) continue;
        const price = +d.p;
        // Bybit: S = "Buy" means a long position was liquidated; v is in the contract's own unit
        pushLiq({ id: `BYB-${d.T}-${d.s}-${d.v}-${d.p}`, ts: d.T, coin, exch: 'BYB', side: d.S === 'Buy' ? 'long' : 'short', price, usd: price * +d.v });
      }
    },
  });
}

/** Prices for the coins only Bybit lists: one REST snapshot, then the ticker stream (it sends only changes). */
function startBybitTickers() {
  const syms = coinsStore
    .get()
    .searchable.filter((c) => meta(c).src === 'bybit')
    .map((c) => meta(c).bybit);
  // (Hyperliquid index markets have their own poller)
  if (!syms.length) return;
  const want = new Set(syms);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw: Record<string, any> = {};
  let dirty = new Set<string>();
  const flush = () => {
    if (!dirty.size) return;
    const done = dirty;
    dirty = new Set();
    market.set((s) => {
      const tickers = { ...s.tickers };
      const funding = { ...s.funding };
      for (const sym of done) {
        const r = raw[sym];
        const coin = coinOfBybitSymbol(sym) ?? sym.slice(0, -4);
        const prev = tickers[coin];
        /** Bybit's clock when it sent this */
        const at = +r.at || Date.now();
        // (an open chart's candle can have brought a newer price already)
        const last = prev && prev.at > at ? prev.last : +r.lastPrice;
        const open = +r.prevPrice24h || last;
        if (!last) continue;
        tickers[coin] = { last, open24: open, high24: +r.highPrice24h || last, low24: +r.lowPrice24h || last, chgPct: open ? (last / open - 1) * 100 : 0, quoteVol24: +r.turnover24h || 0, tick: prev ? (last > prev.last ? 1 : last < prev.last ? -1 : prev.tick) : 0, ts: Date.now(), at: prev && prev.at > at ? prev.at : at };
        if (r.fundingRate != null) funding[coin] = { rate: +r.fundingRate, hours: +r.fundingIntervalHour || 8, next: +r.nextFundingTime, mark: +r.markPrice, index: +r.indexPrice };
      }
      return { tickers, funding };
    });
  };
  fetch('https://api.bybit.com/v5/market/tickers?category=linear')
    .then((r) => r.json())
    .then((j) => {
      for (const r of j.result?.list ?? []) if (want.has(r.symbol)) (raw[r.symbol] = { ...raw[r.symbol], ...r, at: +j.time || Date.now() }), dirty.add(r.symbol);
      flush();
    })
    .catch(() => {});
  reconnectingWs({
    url: 'wss://stream.bybit.com/v5/public/linear',
    ping: { every: 20_000, payload: JSON.stringify({ op: 'ping' }) },
    onOpen: (ws) => {
      // Bybit takes at most 10 topics per subscribe message
      for (let i = 0; i < syms.length; i += 10) ws.send(JSON.stringify({ op: 'subscribe', args: syms.slice(i, i + 10).map((s) => `tickers.${s}`) }));
    },
    onMessage: (m) => {
      const d = m.data;
      if (!m.topic?.startsWith('tickers.') || !d?.symbol) return;
      raw[d.symbol] = { ...raw[d.symbol], ...d, at: +m.ts || Date.now() };
      dirty.add(d.symbol);
    },
  });
  every(500, flush);
}

/** Prices for the Hyperliquid markets (stock indexes): one request per market group every 2 seconds. */
function startHlTickers() {
  const coins = coinsStore.get().searchable.filter((c) => meta(c).src === 'hyperliquid');
  if (!coins.length) return;
  const byName = new Map(coins.map((c) => [meta(c).hl, c]));
  const dexes = [...new Set(coins.map((c) => meta(c).hl.split(':')[0]))];
  // the real 24h high / low (Hyperliquid's ticker doesn't send them): from its own 15m candles, refreshed
  // every 10 minutes, widened by the live price in between
  const range = new Map<Coin, { hi: number; lo: number }>();
  const loadRanges = () =>
    coins.forEach((coin) =>
      fetchKlines(meta(coin).binance, '15m', 96)
        .then((cs) => {
          const since = Date.now() - 86_400_000;
          const recent = cs.filter((c) => c.time + 900_000 > since);
          if (recent.length) range.set(coin, { hi: Math.max(...recent.map((c) => c.high)), lo: Math.min(...recent.map((c) => c.low)) });
        })
        .catch(() => {}),
    );
  loadRanges();
  setInterval(loadRanges, 10 * 60_000);
  const poll = async () => {
    for (const dex of dexes) {
      try {
        const res = await fetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'metaAndAssetCtxs', dex }) });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const [m, ctxs] = (await res.json()) as [{ universe: { name: string }[] }, any[]];
        market.set((s) => {
          const tickers = { ...s.tickers };
          const funding = { ...s.funding };
          m.universe.forEach((u, i) => {
            const coin = byName.get(u.name);
            const x = ctxs[i];
            if (!coin || !x) return;
            const last = +(x.midPx ?? x.markPx);
            const open = +x.prevDayPx || last;
            if (!last) return;
            const r = range.get(coin) ?? { hi: Math.max(last, open), lo: Math.min(last, open) };
            const rec = { hi: Math.max(r.hi, last), lo: Math.min(r.lo, last) };
            range.set(coin, rec);
            const prev = tickers[coin];
            tickers[coin] = { last, open24: open, high24: rec.hi, low24: rec.lo, chgPct: open ? (last / open - 1) * 100 : 0, quoteVol24: +x.dayNtlVlm || 0, tick: prev ? (last > prev.last ? 1 : last < prev.last ? -1 : prev.tick) : 0, ts: Date.now(), at: Date.now() };
            // Hyperliquid pays funding every hour
            funding[coin] = { rate: +x.funding, hours: 1, next: Math.ceil(Date.now() / 3_600_000) * 3_600_000, mark: +x.markPx, index: +x.oraclePx };
          });
          return { tickers, funding };
        });
      } catch {
        /* next poll */
      }
    }
  };
  poll();
  every(2000, poll);
}

/** Prices for the currencies that live on Binance spot (USDTTRY…): a snapshot, then their mini-ticker streams. */
function startSpotTickers() {
  const coins = coinsStore.get().searchable.filter((c) => meta(c).src === 'spot');
  if (!coins.length) return;
  const bySym = new Map(coins.map((c) => [meta(c).binance, c]));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const put = (rows: any[]) =>
    market.set((s) => {
      const tickers = { ...s.tickers };
      for (const r of rows) {
        const coin = bySym.get(r.s ?? r.symbol);
        if (!coin) continue;
        const prev = tickers[coin];
        /** Binance's clock for this summary */
        const at = +(r.E ?? r.closeTime) || Date.now();
        // on screen it follows every trade (watchLive): the summary must not set it back
        const keep = prev && ((liveTs[coin] && Date.now() - liveTs[coin] < 3000) || prev.at > at);
        const last = keep ? prev.last : +(r.c ?? r.lastPrice);
        const open = +(r.o ?? r.openPrice);
        tickers[coin] = { last, open24: open, high24: +(r.h ?? r.highPrice), low24: +(r.l ?? r.lowPrice), chgPct: open ? (last / open - 1) * 100 : 0, quoteVol24: +(r.q ?? r.quoteVolume) || 0, tick: prev ? (last > prev.last ? 1 : last < prev.last ? -1 : prev.tick) : 0, ts: Date.now(), at: keep ? prev.at : at };
      }
      return { tickers };
    });
  binanceFetch(`https://api.binance.com/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify([...bySym.keys()]))}`)
    .then((r) => r.json())
    .then((rows) => Array.isArray(rows) && put(rows))
    .catch(() => {});
  reconnectingWs({ url: `${BINANCE_SPOT_WS}?streams=${[...bySym.keys()].map((s) => `${s.toLowerCase()}@miniTicker`).join('/')}`, ping: BINANCE_PING, onMessage: (m) => m.data && put([m.data]) });
}

/* ---------------- OKX ---------------- */

/** "PEPE-USDT-SWAP" → "1000PEPE" (OKX lists some coins per single unit where Binance quotes per 1000) */
const okxToCoin = (inst: string): Coin | null => (typeof inst === 'string' && inst.endsWith('-USDT-SWAP') ? coinForOkxBase(inst.slice(0, -10)) : null);

/** null when the coin's OKX contract size isn't known — never counted with a guessed size */
function okxDetailToLiq(coin: Coin, d: any): Liq | null {
  const okx = okxBaseFor(coin);
  const ct = okx && okxContractSize(okx.base);
  const px = +d.bkPx;
  if (!okx || !ct || !(px > 0)) return null;
  const isLong = d.posSide === 'long' || (d.posSide === 'net' && d.side === 'sell');
  return {
    id: `OKX-${d.ts}-${coin}-${d.sz}-${d.bkPx}`,
    ts: +d.ts,
    coin,
    exch: 'OKX',
    side: isLong ? 'long' : 'short',
    // the price in the coin's own quote unit (per 1000 PEPE for 1000PEPE), so it lines up on its chart
    price: px * okx.mult,
    usd: px * +d.sz * ct,
  };
}

function startOkx() {
  return reconnectingWs({
    url: 'wss://ws.okx.com/ws/v5/public',
    ping: { every: 25_000, payload: 'ping' },
    onStatus: (up) => market.set((s) => ({ conn: { ...s.conn, okx: up } })),
    onOpen: (ws) => ws.send(JSON.stringify({ op: 'subscribe', args: [{ channel: 'liquidation-orders', instType: 'SWAP' }] })),
    onMessage: (m) => {
      if (m.arg?.channel !== 'liquidation-orders' || !Array.isArray(m.data)) return;
      for (const row of m.data) {
        const coin = okxToCoin(row.instId);
        if (!coin) continue;
        for (const d of row.details ?? []) {
          const l = okxDetailToLiq(coin, d);
          if (l) pushLiq(l);
        }
      }
    },
  });
}

/** OKX is the only major venue with free liquidation history — backfill up to 24h of it. */
async function backfillOkx(coins: Coin[]) {
  const cutoff = Date.now() - DAY;
  let earliest = Date.now();
  for (const coin of coins) {
    const okx = okxBaseFor(coin);
    if (!okx) continue;
    let after: number | undefined;
    // busy days need more than 40 pages of 100 for BTC
    for (let page = 0; page < 100; page++) {
      const q = new URLSearchParams({ instType: 'SWAP', uly: `${okx.base}-USDT`, state: 'filled', limit: '100' });
      if (!getMyCoins().includes(coin)) break;
      if (after) q.set('after', String(after));
      try {
        const res = await fetch(`https://www.okx.com/api/v5/public/liquidation-orders?${q}`);
        const j = await res.json();
        const details = (j.data?.[0]?.details ?? []) as { ts: string }[];
        if (j.code !== '0' || !details.length) break;
        details.forEach((d) => {
          const l = okxDetailToLiq(coin, d);
          if (l) pushLiq(l, false);
        });
        const oldest = Math.min(...details.map((d) => +d.ts));
        earliest = Math.min(earliest, oldest);
        if (oldest < cutoff || details.length < 100) break;
        after = oldest;
      } catch {
        break;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    flushLiqs();
  }
  if (coins.length > 1) market.set((s) => ({ liqSince: Math.max(cutoff, Math.min(s.liqSince, earliest)) }));
}

/* ---------------- REST pollers ---------------- */

/** Coins outside "my coins" that a window is showing (e.g. the watchlist's top gainers). */
let oiExtra: Coin[] = [];
export function setOiExtra(coins: Coin[]) {
  const fresh = coins.some((c) => !oiExtra.includes(c));
  oiExtra = coins.slice(0, 30);
  if (fresh && started) pollOi();
}

async function pollOi() {
  await Promise.all(
    [...new Set([...getMyCoins(), ...oiExtra])].map(async (coin) => {
      try {
        if (meta(coin).src !== 'binance') return; // open interest comes from Binance
        const oiCoins = await fetchOpenInterest(meta(coin).binance);
        market.set((s) => ({ oi: { ...s.oi, [coin]: oiCoins } }));
      } catch {
        /* retry next poll */
      }
    }),
  );
}

/**
 * One REST call for every perp's 24h stats, so prices show before the websocket's first tick.
 * `unchanged`: the tickers as they were a moment ago. Coins still showing exactly those are replaced
 * too: the live stream only repeats a coin when it trades, so after the app has been asleep a quiet coin
 * would otherwise keep its old price and 24h %.
 */
async function seedTickers(unchanged?: MarketState['tickers']) {
  try {
    const res = await binanceFetch('https://fapi.binance.com/fapi/v1/ticker/24hr');
    const rows = (await res.json()) as { symbol: string; lastPrice: string; openPrice: string; highPrice: string; lowPrice: string; priceChangePercent: string; quoteVolume: string; closeTime?: number }[];
    if (!Array.isArray(rows)) return;
    market.set((s) => {
      const tickers = { ...s.tickers };
      for (const r of rows) {
        const coin = binToCoin(r.symbol);
        if (!coin) continue;
        const prev = tickers[coin];
        if (prev) {
          if (!unchanged || prev !== unchanged[coin]) continue;
          // in SPOT mode these coins take their numbers from the spot feed, not from futures
          if (spotMode(r.symbol)) continue;
        }
        tickers[coin] = { last: +r.lastPrice, open24: +r.openPrice, high24: +r.highPrice, low24: +r.lowPrice, chgPct: +r.priceChangePercent, quoteVol24: +r.quoteVolume, tick: 0, ts: Date.now(), at: r.closeTime || Date.now() };
      }
      return { tickers };
    });
  } catch {
    /* websocket will fill it */
  }
}

/* ---------------- boot ---------------- */

let started = false;
let universeReady: Promise<void> = Promise.resolve();
export function startMarket() {
  if (started) return;
  started = true;
  // the top bar's coins follow every trade; charts add theirs (watchLive)
  restartLive();
  coinsStore.subscribe(scheduleLive);
  loadSpotListed();
  onPriceSource(scheduleLive);
  onPriceSource(syncSpotAll);
  syncSpotAll();
  universeReady = loadUniverse();
  universeReady.then(() => {
    startBybitTickers();
    startHlTickers();
    startSpotTickers();
  });
  startMcap(() =>
    coinsStore.get().all.flatMap((coin) => {
      const t = market.get().tickers[coin];
      return t ? [{ coin, price: t.last, vol: t.quoteVol24 }] : [];
    }),
  );
  restoreLiqs();
  seedTickers();
  startBinance();
  // back from sleep or the background: give the streams a moment to catch up, then refresh whatever
  // they have not touched (see seedTickers)
  onWake((awayMs) => {
    if (awayMs && awayMs < 60_000) return;
    const before = market.get().tickers;
    setTimeout(() => seedTickers(before), 3000);
  });
  // Bybit liquidations once Bybit's own list of contracts is known (see bybitSymbolFor)
  let stopBybit: () => void = () => {};
  universeReady.then(() => {
    stopBybit = startBybit();
  });
  // OKX reports liquidations in contracts: wait for the contract sizes before listening
  loadOkxContracts().then(() => {
    startOkx();
    backfillOkx(getMyCoins());
  });
  // when coins are added to the ticker bar: fetch their liquidation history + OI and resubscribe Bybit
  let prevCoins = getMyCoins();
  coinsStore.subscribe(() => {
    const now = getMyCoins();
    if (now === prevCoins) return;
    const added = now.filter((c) => !prevCoins.includes(c));
    prevCoins = now;
    if (!added.length) return;
    stopBybit();
    stopBybit = startBybit();
    backfillOkx(added);
    pollOi();
  });
  pollOi();
  setInterval(pollOi, 30_000);
  every(500, flushLiqs);
  setInterval(persistLiqs, 10_000);
  window.addEventListener('beforeunload', persistLiqs);
}

/** Sum liquidations for a coin over a window. */
/** when this browser started counting live liquidations */
const sessionStart = Date.now();
/**
 * Since when the totals include Binance and Bybit: they only stream live (nothing while Crammer is
 * closed), whereas OKX gives the whole last 24h. The earliest Binance / Bybit liquidation kept, or now.
 */
export function liveSince(liqs: Liq[]): number {
  for (const l of liqs) if (l.exch !== 'OKX') return Math.min(l.ts, sessionStart);
  return sessionStart;
}

/** what a window's totals really include: OKX reports the whole day, Binance and Bybit only stream live */
export function coverageNote(since: number, windowMs: number, now: number): string | undefined {
  if (now - since >= windowMs) return undefined;
  const t = new Date(since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return `OKX: full ${Math.round(windowMs / 3_600_000)}h · Binance + Bybit: since ${t} (counted only while Crammer is open)`;
}

export function liqTotals(liqs: Liq[], coin: Coin | null, sinceMs: number) {
  let long = 0;
  let short = 0;
  for (let i = liqs.length - 1; i >= 0; i--) {
    const l = liqs[i];
    if (l.ts < sinceMs) break;
    if (coin && l.coin !== coin) continue;
    if (l.side === 'long') long += l.usd;
    else short += l.usd;
  }
  return { long, short, total: long + short };
}
