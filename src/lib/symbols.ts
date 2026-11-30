import { createStore, useStore } from './store';

/** Base asset of a Binance USDT perpetual, e.g. "BTC", "DOGE", "1000PEPE". */
export type Coin = string;

export interface CoinMeta {
  coin: Coin;
  name: string;
  binance: string; // USDⓈ-M perp symbol
  bybit: string;
  okx: string; // instId
  okxCtVal: number; // OKX contract size in coin
  hl: string; // Hyperliquid coin name
  priceDecimals: number | null; // null = not known yet, guess from price
  /** liquidation size (USD) that counts as "big" for this coin */
  bigLiq: number;
}

const KNOWN: Record<string, { name: string; bigLiq: number; priceDecimals?: number }> = {
  BTC: { name: 'Bitcoin', bigLiq: 250_000, priceDecimals: 1 },
  ETH: { name: 'Ethereum', bigLiq: 100_000, priceDecimals: 2 },
  SOL: { name: 'Solana', bigLiq: 50_000, priceDecimals: 3 },
  XRP: { name: 'XRP', bigLiq: 50_000 },
  BNB: { name: 'BNB', bigLiq: 50_000 },
  DOGE: { name: 'Dogecoin', bigLiq: 50_000 },
  HYPE: { name: 'Hyperliquid', bigLiq: 50_000 },
  SUI: { name: 'Sui', bigLiq: 25_000 },
  ADA: { name: 'Cardano', bigLiq: 25_000 },
  AVAX: { name: 'Avalanche', bigLiq: 25_000 },
  LINK: { name: 'Chainlink', bigLiq: 25_000 },
  LTC: { name: 'Litecoin', bigLiq: 25_000 },
  BCH: { name: 'Bitcoin Cash', bigLiq: 25_000 },
  TRX: { name: 'Tron', bigLiq: 25_000 },
  TON: { name: 'Toncoin', bigLiq: 25_000 },
  DOT: { name: 'Polkadot', bigLiq: 25_000 },
};

const DEFAULT_COINS: Coin[] = ['BTC', 'ETH', 'SOL'];
const LS_KEY = 'term.coins.v1';

/** Every tradable Binance USDT perp, filled by loadUniverse(). */
const universe = new Map<Coin, CoinMeta>();
const okxCtVal = new Map<Coin, number>();

function synth(coin: Coin, decimals: number | null = null): CoinMeta {
  const k = KNOWN[coin];
  return {
    coin,
    name: k?.name ?? coin,
    binance: `${coin}USDT`,
    bybit: `${coin}USDT`,
    okx: `${coin}-USDT-SWAP`,
    okxCtVal: okxCtVal.get(coin) ?? 1,
    hl: coin,
    priceDecimals: k?.priceDecimals ?? decimals,
    bigLiq: k?.bigLiq ?? 25_000,
  };
}

/** Full coin names from CoinGecko ("DOGE" -> "Dogecoin"), filled in by mcap.ts. */
const extraNames: Record<string, string> = {};
export function setCoinNames(names: Record<string, string>) {
  Object.assign(extraNames, names);
}

/** "ETH/BTC" — one coin priced in another. Built from the two USDT perps, so every pair exists. */
export const isPair = (c: Coin) => c.includes('/');
export function pairParts(c: Coin): [Coin, Coin] | null {
  const i = c.indexOf('/');
  return i > 0 && i < c.length - 1 ? [c.slice(0, i), c.slice(i + 1)] : null;
}

export function meta(coin: Coin): CoinMeta {
  const pp = pairParts(coin);
  if (pp) return { ...synth(pp[0]), coin, name: `${meta(pp[0]).name} priced in ${pp[1]}`, priceDecimals: null, bigLiq: Infinity };
  const m = universe.get(coin) ?? synth(coin);
  if (m.name === coin) {
    const n = extraNames[coin.replace(/^(1000000|1000|1M)/, '')];
    if (n) m.name = n;
  }
  const ct = okxCtVal.get(coin);
  if (ct != null && m.okxCtVal !== ct) m.okxCtVal = ct;
  return m;
}

function loadMyCoins(): Coin[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) ?? 'null');
    if (Array.isArray(raw) && raw.length) return raw.filter((x) => typeof x === 'string');
  } catch {
    /* default */
  }
  return [...DEFAULT_COINS];
}

export const coinsStore = createStore({ myCoins: loadMyCoins(), all: [...DEFAULT_COINS] as Coin[], loaded: false });

export const getMyCoins = () => coinsStore.get().myCoins;
export const useMyCoins = () => useStore(coinsStore, (s) => s.myCoins);
export const useAllCoins = () => useStore(coinsStore, (s) => s.all);

function saveMyCoins(list: Coin[]) {
  coinsStore.set({ myCoins: list });
  localStorage.setItem(LS_KEY, JSON.stringify(list));
}
export function addMyCoin(c: Coin) {
  const list = getMyCoins();
  if (!list.includes(c)) saveMyCoins([...list, c]);
}
export function removeMyCoin(c: Coin) {
  const list = getMyCoins();
  if (list.length > 1) saveMyCoins(list.filter((x) => x !== c));
}

export function isCoin(s: string): boolean {
  const c = s.toUpperCase();
  return universe.size ? universe.has(c) : DEFAULT_COINS.includes(c) || getMyCoins().includes(c);
}

/** Load all Binance USDT perps (and OKX contract sizes for liquidation math). */
export async function loadUniverse() {
  try {
    const res = await fetch('https://fapi.binance.com/fapi/v1/exchangeInfo');
    const j = await res.json();
    for (const s of j.symbols ?? []) {
      // crypto only: Binance also lists stocks/commodities (NVDA, XAU…) under other contract types
      if (s.contractType !== 'PERPETUAL' || s.quoteAsset !== 'USDT' || s.status !== 'TRADING' || s.underlyingType !== 'COIN') continue;
      const tick: string | undefined = s.filters?.find((f: { filterType: string }) => f.filterType === 'PRICE_FILTER')?.tickSize;
      const dec = tick ? (tick.replace(/0+$/, '').split('.')[1] ?? '').length : null;
      universe.set(s.baseAsset, synth(s.baseAsset, dec));
    }
    coinsStore.set({ all: [...universe.keys()], loaded: true });
  } catch {
    /* keep defaults */
  }
  try {
    const res = await fetch('https://www.okx.com/api/v5/public/instruments?instType=SWAP');
    const j = await res.json();
    for (const i of j.data ?? []) {
      if (typeof i.instId === 'string' && i.instId.endsWith('-USDT-SWAP')) okxCtVal.set(i.instId.replace('-USDT-SWAP', ''), +i.ctVal);
    }
  } catch {
    /* OKX sizes fall back to 1 */
  }
}

export type Interval = '1s' | '1m' | '5m' | '15m' | '1h' | '2h' | '4h' | '1d' | '1w';
export const INTERVALS: Interval[] = ['1s', '1m', '5m', '15m', '1h', '2h', '4h', '1d', '1w'];
export const INTERVAL_MS: Record<Interval, number> = {
  '1s': 1_000,
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
  '1w': 604_800_000,
};
export const INTERVAL_LABEL: Record<Interval, string> = { '1s': '1s', '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '2h': '2H', '4h': '4H', '1d': '1D', '1w': '1W' };

/** 1s candles only exist on Binance spot, not on USDⓈ-M futures. */
export const isSpotInterval = (i: Interval) => i === '1s';

/** Parse user timeframe input like "1S", "15", "15m", "1h", "H", "4H", "D", "W" */
export function parseInterval(s: string): Interval | null {
  const t = s.trim().toLowerCase();
  const map: Record<string, Interval> = {
    '1s': '1s', s: '1s', sec: '1s',
    '1': '1m', '1m': '1m',
    '5': '5m', '5m': '5m',
    '15': '15m', '15m': '15m',
    '60': '1h', '1h': '1h', h: '1h',
    '120': '2h', '2h': '2h',
    '240': '4h', '4h': '4h',
    d: '1d', '1d': '1d',
    w: '1w', '1w': '1w',
  };
  return map[t] ?? null;
}
