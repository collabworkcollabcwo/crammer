/**
 * Market caps. Binance doesn't publish them, so circulating supply comes from CoinGecko's
 * free public API (no key) and market cap = supply × live Binance price.
 */
import { createStore, useStore } from './store';
import { setCoinNames, type Coin } from './symbols';

interface McapState {
  /** circulating supply by ticker, e.g. { BTC: 20117925 } */
  supply: Record<string, number>;
  loaded: boolean;
}

export const mcapStore = createStore<McapState>({ supply: {}, loaded: false });
export const useSupply = () => useStore(mcapStore, (s) => s.supply);

const PAGES = 2; // top 500 coins
const REFRESH_MS = 30 * 60_000;

async function load() {
  const supply: Record<string, number> = {};
  const names: Record<string, string> = {};
  for (let page = 1; page <= PAGES; page++) {
    try {
      const res = await fetch(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${page}`);
      if (!res.ok) break; // rate-limited — keep what we have and try again next refresh
      const rows = (await res.json()) as { symbol: string; name: string; circulating_supply: number | null; market_cap: number | null; current_price: number | null }[];
      for (const r of rows) {
        const sym = r.symbol?.toUpperCase();
        // the list is sorted by market cap, so on a ticker clash the biggest coin wins
        if (!sym || sym in supply) continue;
        const sup = r.circulating_supply || (r.market_cap && r.current_price ? r.market_cap / r.current_price : 0);
        if (sup > 0) {
          supply[sym] = sup;
          names[sym] = r.name;
        }
      }
    } catch {
      break;
    }
    await new Promise((r) => setTimeout(r, 1500)); // be gentle with the free tier
  }
  if (Object.keys(supply).length) {
    setCoinNames(names);
    mcapStore.set((s) => ({ supply: { ...s.supply, ...supply }, loaded: true }));
  }
}

let started = false;
export function startMcap() {
  if (started) return;
  started = true;
  load();
  setInterval(load, REFRESH_MS);
}

/** Binance quotes some small coins per 1000 / per million units (1000PEPE, 1MBABYDOGE). */
function baseOf(coin: Coin): { base: string; mult: number } {
  const m = coin.match(/^(1000000|1000|1M)(.+)$/);
  if (!m) return { base: coin, mult: 1 };
  return { base: m[2], mult: m[1] === '1000' ? 1e3 : 1e6 };
}

/** Market cap in USD from the live price, or null when the coin's supply isn't known. */
export function marketCap(supply: Record<string, number>, coin: Coin, price: number | undefined | null): number | null {
  if (!price) return null;
  const { base, mult } = baseOf(coin);
  const sup = supply[base];
  return sup ? (sup * price) / mult : null;
}
