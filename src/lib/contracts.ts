/**
 * Contract addresses ("CA"): where a coin's token lives on its home chain — what gets pasted into a
 * wallet, a DEX or a trading bot. A chain's own currency (BTC, ETH, SOL, BNB) has none.
 *
 * Copying the wrong address means buying the wrong token, so a coin only gets one when it is known for
 * sure which coin it is:
 *  - most come from a list built into the app (scripts/contracts.mjs: same ticker AND same price as on
 *    the exchange on the day it was built);
 *  - while the app runs, the market-cap lookup knows which coin a ticker is right now (again by price).
 *    If that disagrees with the list (a ticker reused for another coin), the coin gets no address;
 *  - a coin the list doesn't have (a new listing) is looked up once on CoinGecko and remembered.
 */
import { useEffect } from 'react';
import { baseOf, geckoId, mcapStore } from './mcap';
import { createStore, useStore } from './store';
import { isPair, meta, type Coin } from './symbols';

export interface Contract {
  /** the chain's name, e.g. "Solana" */
  chain: string;
  address: string;
}

/** ticker → [CoinGecko id] (no contract: it is a chain's own coin) or [id, chain id, address] */
type ListEntry = [string] | [string, string, string];
interface BuiltIn {
  chains: Record<string, string>;
  coins: Record<string, ListEntry>;
}
/** what a lookup found for a ticker: which coin it was, and its contract if it has one */
interface Looked {
  id: string;
  chain?: string;
  address?: string;
  at: number;
}

const KEY = 'cram.contracts.v1';
/** a found contract is kept this long before it is checked again (it is still used meanwhile) */
const KEEP_MS = 30 * 86_400_000;
/** "has none" is checked again sooner: a new coin's contract can be added to CoinGecko a little later */
const NONE_MS = 86_400_000;

function restore(): Record<string, Looked> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

const store = createStore<{ list: BuiltIn | null; listDone: boolean; looked: Record<string, Looked>; turn: number }>({ list: null, listDone: false, looked: restore(), turn: 0 });

let listAsked = false;
/** the built-in list is its own small file, fetched the first time a contract is wanted */
function loadList() {
  if (listAsked) return;
  listAsked = true;
  import('../data/contracts.json')
    .then((m) => store.set({ list: m.default as unknown as BuiltIn, listDone: true }))
    .catch(() => store.set({ listDone: true }));
}

const chainName = (list: BuiltIn | null, id: string) =>
  list?.chains[id] ??
  id
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

/** What is known right now, and (ask) the coin to look up when that isn't enough. */
function resolve(coin: Coin, price: number | null | undefined): { ca: Contract | null; ask?: string } {
  if (!coin || isPair(coin) || meta(coin).asset !== 'crypto') return { ca: null };
  const { list, listDone, looked } = store.get();
  const { base } = baseOf(coin);
  /** which coin this ticker is today, when the price confirms it */
  const id = geckoId(coin, price);
  const built = list?.coins[base];
  if (built) {
    // the list and today's lookup must not name two different coins (a ticker reused for a new coin,
    // or two coins sharing it): then neither is trusted and there is nothing to copy
    if (id && built[0] !== id) return { ca: null };
    return { ca: built.length === 3 ? { chain: chainName(list, built[1]), address: built[2] } : null };
  }
  const seen = looked[base];
  if (seen && (!id || seen.id === id)) {
    const stale = Date.now() - seen.at > (seen.address ? KEEP_MS : NONE_MS);
    return { ca: seen.address && seen.chain ? { chain: chainName(list, seen.chain), address: seen.address } : null, ask: stale && id ? id : undefined };
  }
  // not in the list: ask, once the list has had its chance to arrive
  return { ca: null, ask: id && listDone ? id : undefined };
}

/**
 * Some "addresses" on CoinGecko are not contracts: a Cosmos coin seen from another chain (ibc/…) or its
 * unit name (uusd), an inscription on Bitcoin, a chain's built-in system address, NEO's own two assets.
 * (The same test is in scripts/contracts.mjs, which builds the list.)
 */
const notContract = (chain: string, a: string) => /^ibc\//.test(a) || /^u[a-z]{2,}$/.test(a) || /^0x0{30,}/.test(a) || chain === 'ordinals' || (chain === 'neo' && !a.startsWith('0x'));

const asking = new Set<string>();
let quietUntil = 0;
/** One look at CoinGecko's page for the coin: its home chain and its address there. */
async function lookUp(base: string, id: string) {
  if (asking.has(id) || Date.now() < quietUntil) return;
  asking.add(id);
  /** it didn't answer: whoever is showing the coin asks again in a while */
  const later = (ms: number) => {
    quietUntil = Date.now() + ms;
    setTimeout(() => store.set((s) => ({ turn: s.turn + 1 })), ms + 500);
  };
  try {
    const res = await fetch(`https://api.coingecko.com/api/v3/coins/${encodeURIComponent(id)}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`);
    if (res.status === 429 || res.status >= 500) return later(90_000);
    let entry: Looked = { id, at: Date.now() };
    if (res.ok) {
      const d = (await res.json()) as { asset_platform_id?: string | null; contract_address?: string; platforms?: Record<string, string> };
      const chain = d.asset_platform_id;
      const address = chain ? d.contract_address || d.platforms?.[chain] : undefined;
      // a chain's own coin is "on" its own chain (SUI on sui): that is not a contract to paste anywhere
      if (chain && address && chain !== id && !notContract(chain, address)) entry = { id, chain, address, at: Date.now() };
    }
    const looked = { ...store.get().looked, [base]: entry };
    store.set({ looked });
    try {
      localStorage.setItem(KEY, JSON.stringify(looked));
    } catch {
      /* storage full or switched off: it is asked again next time */
    }
  } catch {
    later(30_000);
  } finally {
    asking.delete(id);
  }
}

/** The coin's contract, if it has one and it is known (for the right-click menu; nothing is looked up). */
export function contractOf(coin: Coin, price?: number | null): Contract | null {
  loadList();
  return resolve(coin, price).ca;
}

/** The coin's contract for something on screen: null until known, and for coins that have none. */
export function useContract(coin: Coin, price?: number | null): Contract | null {
  // anything new here (the list arrived, a lookup came back, it is time to ask again) is a reason to look again
  const state = useStore(store, (s) => s);
  // which coin a ticker is arrives with the market caps
  useStore(mcapStore, (s) => s.ids);
  useEffect(loadList, []);
  const { ca, ask } = resolve(coin, price);
  useEffect(() => {
    if (ask) lookUp(baseOf(coin).base, ask);
  }, [ask, coin, state]);
  return ca;
}

/** Put text on the clipboard; false when the browser wouldn't. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* not allowed here (an in-app browser, a page that isn't focused): the old way below */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    // 16px: a phone doesn't zoom in on it
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
