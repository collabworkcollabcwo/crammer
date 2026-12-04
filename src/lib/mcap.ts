/**
 * Market caps. Binance doesn't publish them, so circulating supply comes from CoinGecko's
 * free public API (no key) and market cap = supply × live Binance price.
 */
import { createStore, useStore } from './store';
import { meta, setCoinNames, unitMult, type Coin } from './symbols';

interface McapState {
  /** circulating supply by ticker, e.g. { BTC: 20117925 } */
  supply: Record<string, number>;
  /** the price the source had for that ticker — a ticker shared by two unrelated coins shows up as a
   *  price that doesn't match the exchange's, and then no market cap is shown */
  ref: Record<string, number>;
  /** the coin's id on CoinGecko by ticker ('' when the numbers came from somewhere else) */
  ids: Record<string, string>;
  loaded: boolean;
}

export const mcapStore = createStore<McapState>({ supply: {}, ref: {}, ids: {}, loaded: false });
/** the exchange price and the source's price for the same ticker must roughly agree */
const samePrice = (ref: number | undefined, live: number) => !!ref && live > 0 && ref / live > 0.6 && ref / live < 1.6;
export const useSupply = () => useStore(mcapStore, (s) => s.supply);

const PAGES = 2; // top 500 coins
const REFRESH_MS = 30 * 60_000;
/** CoinGecko answers at most this many tickers per lookup */
const LOOKUP_CHUNK = 50;

type Row = { id: string; symbol: string; name: string; circulating_supply: number | null; market_cap: number | null; current_price: number | null };
const supplyOf = (r: Row) => r.circulating_supply || (r.market_cap && r.current_price ? r.market_cap / r.current_price : 0);

/** What the exchange lists and at what price — handed in by the market module. */
type Listed = () => { coin: Coin; price: number; vol: number }[];
let listed: Listed = () => [];
/** tickers already asked for and not found (or not matching) — don't ask again this session */
const gaveUp = new Set<string>();

/**
 * Small coins (most top gainers) aren't in the top 500, so they'd show no market cap.
 * Look those up by ticker, busiest first. A ticker can belong to several unrelated coins, so a
 * result only counts when its price agrees with the price on the exchange.
 */
async function loadMissing() {
  const { supply: have, ref } = mcapStore.get();
  const todo = listed()
    .map((l) => ({ ...l, ...baseOf(l.coin) }))
    .filter((l) => meta(l.coin).asset === 'crypto')
    // not known yet, or known for a different coin with the same ticker
    .filter((l) => l.price > 0 && (!(l.base in have) || !samePrice(ref[l.base], l.price / l.mult)) && !gaveUp.has(l.base) && /^[A-Z0-9]+$/.test(l.base))
    .sort((a, b) => b.vol - a.vol);
  for (let i = 0; i < todo.length; i += LOOKUP_CHUNK) {
    const chunk = todo.slice(i, i + LOOKUP_CHUNK);
    try {
      const res = await fetch(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&include_tokens=top&symbols=${chunk.map((c) => c.base.toLowerCase()).join(',')}`);
      if (!res.ok) return; // rate-limited — the rest is picked up on the next pass
      const rows = (await res.json()) as Row[];
      const supply: Record<string, number> = {};
      const refs: Record<string, number> = {};
      const ids: Record<string, string> = {};
      const names: Record<string, string> = {};
      for (const want of chunk) {
        // every coin with this ticker, the one whose price matches the exchange's
        const r = rows.find((x) => x.symbol?.toUpperCase() === want.base && supplyOf(x) > 0 && samePrice(x.current_price ?? undefined, want.price / want.mult));
        if (r) {
          supply[want.base] = supplyOf(r);
          refs[want.base] = r.current_price!;
          ids[want.base] = r.id;
          names[want.base] = r.name;
        } else gaveUp.add(want.base);
      }
      if (Object.keys(supply).length) {
        setCoinNames(names);
        mcapStore.set((s) => ({ supply: { ...s.supply, ...supply }, ref: { ...s.ref, ...refs }, ids: { ...s.ids, ...ids } }));
      }
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 7000)); // the free tier allows only a few calls a minute
  }
}

async function load() {
  const supply: Record<string, number> = {};
  const ref: Record<string, number> = {};
  const ids: Record<string, string> = {};
  const names: Record<string, string> = {};
  for (let page = 1; page <= PAGES; page++) {
    try {
      const res = await fetch(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${page}`);
      if (!res.ok) break; // rate-limited — keep what we have and try again next refresh
      const rows = (await res.json()) as Row[];
      for (const r of rows) {
        const sym = r.symbol?.toUpperCase();
        // the list is sorted by market cap, so on a ticker clash the biggest coin wins
        if (!sym || sym in supply) continue;
        const sup = supplyOf(r);
        if (sup > 0 && r.current_price) {
          supply[sym] = sup;
          ref[sym] = r.current_price;
          ids[sym] = r.id;
          names[sym] = r.name;
        }
      }
    } catch {
      break;
    }
    await new Promise((r) => setTimeout(r, 1500)); // be gentle with the free tier
  }
  // CoinGecko's free API refuses busy periods: CoinPaprika (free, no key) has market caps for the top 1000 too
  if (Object.keys(supply).length < 100) await coinpaprika(supply, ref, ids, names).catch(() => {});
  if (Object.keys(supply).length) {
    setCoinNames(names);
    mcapStore.set((s) => ({ supply: { ...s.supply, ...supply }, ref: { ...s.ref, ...ref }, ids: { ...s.ids, ...ids }, loaded: true }));
  } else if (!mcapStore.get().loaded) {
    // nothing from either: try again in a minute rather than in half an hour
    setTimeout(load, 60_000);
    return;
  }
  await loadMissing();
}

/** Circulating supply = market cap / price, for the 1000 biggest coins on CoinPaprika. */
async function coinpaprika(supply: Record<string, number>, ref: Record<string, number>, ids: Record<string, string>, names: Record<string, string>) {
  const res = await fetch('https://api.coinpaprika.com/v1/tickers?quotes=USD&limit=1000');
  if (!res.ok) return;
  const rows = (await res.json()) as { symbol: string; name: string; quotes?: { USD?: { market_cap?: number; price?: number } } }[];
  for (const r of rows) {
    const sym = r.symbol?.toUpperCase();
    const q = r.quotes?.USD;
    // the list is sorted by rank, so on a ticker clash the biggest coin wins
    if (!sym || sym in supply || !q?.market_cap || !q.price) continue;
    supply[sym] = q.market_cap / q.price;
    ref[sym] = q.price;
    ids[sym] = ''; // this price is CoinPaprika's coin, which may not be the one an older id was for
    names[sym] = r.name;
  }
}

let started = false;
export function startMcap(listedCoins: Listed = () => []) {
  if (started) return;
  started = true;
  listed = listedCoins;
  load();
  setInterval(load, REFRESH_MS);
  // new listings and coins the first pass couldn't reach (prices not in yet, rate limit)
  setInterval(() => mcapStore.get().loaded && loadMissing(), 3 * 60_000);
}

/** Binance quotes some small coins per 1000 / 10 000 / million units (1000PEPE, 1MBABYDOGE). */
export function baseOf(coin: Coin): { base: string; mult: number } {
  const m = coin.match(/^(1000000|10000|1000|1M)([A-Z].*)$/);
  if (!m) return { base: coin, mult: 1 };
  return { base: m[2], mult: unitMult(coin) };
}

/**
 * Market cap in USD from the live price, or null when it isn't known for sure: the coin's supply isn't
 * known, the source's coin with that ticker is a different one (its price doesn't match), or it isn't a
 * coin at all (a stock, index, commodity or currency perp has no crypto market cap).
 */
export function marketCap(supply: Record<string, number>, coin: Coin, price: number | undefined | null): number | null {
  if (!price) return null;
  if (meta(coin).asset !== 'crypto') return null;
  const { base, mult } = baseOf(coin);
  const sup = supply[base];
  if (!sup) return null;
  if (!samePrice(mcapStore.get().ref[base], price / mult)) return null;
  return (sup * price) / mult;
}

/**
 * Which coin on CoinGecko this is, or null unless it is known for sure: a ticker can belong to several
 * unrelated coins, so it only counts while the ticker and the price both agree with the exchange.
 */
export function geckoId(coin: Coin, price: number | undefined | null): string | null {
  if (!price || meta(coin).asset !== 'crypto') return null;
  const { base, mult } = baseOf(coin);
  const s = mcapStore.get();
  // tighter than for a market cap: this decides which contract address gets copied
  const r = (s.ref[base] ?? 0) / (price / mult);
  return (r > 0.8 && r < 1.25 && s.ids[base]) || null;
}
