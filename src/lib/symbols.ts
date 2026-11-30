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
  /** where prices and candles come from: Binance futures, or Bybit for coins Binance doesn't list */
  src: 'binance' | 'bybit' | 'hyperliquid';
  /** crypto, or a tokenized stock / ETF / commodity (traded as a perpetual on the exchange) */
  asset: 'crypto' | 'stock' | 'commodity' | 'index';
}

export const ASSET_LABEL: Record<CoinMeta['asset'], string> = { crypto: '', stock: 'Stock', commodity: 'Commodity', index: 'Index' };

/**
 * Stock indexes. No big exchange lists them as perpetuals, but Hyperliquid's stock markets (trade.xyz) do,
 * live 24/7. Only the ones with real trading are listed. (Nobody lists the Dow Jones.)
 */
const HL_INDEXES: { id: Coin; hl: string; name: string }[] = [
  { id: 'SP500', hl: 'xyz:SP500', name: 'S&P 500 index' },
  { id: 'NASDAQ100', hl: 'xyz:XYZ100', name: 'Nasdaq 100 index' },
  { id: 'NIKKEI225', hl: 'xyz:JP225', name: 'Nikkei 225 index (Japan)' },
  { id: 'KOSPI200', hl: 'xyz:KR200', name: 'KOSPI 200 index (Korea)' },
];
const hlSymbols = new Set<string>();
/** the symbol of a Hyperliquid market ("xyz:SP500"), as stored in a coin's `binance` field */
export const isHlSymbol = (symbol: string) => hlSymbols.has(symbol);

/** Plain words people search with → extra words a market answers to. */
const KEYWORDS: Record<string, string> = {
  XAU: 'GOLD',
  XAG: 'SILVER',
  XPT: 'PLATINUM',
  XPD: 'PALLADIUM',
  CL: 'OIL CRUDE WTI',
  BZ: 'BRENT OIL CRUDE',
  NATGAS: 'GAS NATURAL GAS',
  COPPER: 'COPPER',
  SP500: 'S&P 500 S&P500 SP 500 SPX US500 STANDARD POORS',
  SPY: 'S&P 500 S&P500 SP500 SPX US500',
  SPXL: 'S&P 500 3X',
  NASDAQ100: 'NASDAQ NASDAQ 100 NDX US100 TECH 100',
  QQQ: 'NASDAQ NASDAQ 100 NDX US100',
  TQQQ: 'NASDAQ 3X',
  SQQQ: 'NASDAQ SHORT 3X',
  IWM: 'RUSSELL RUSSELL 2000 SMALL CAPS US2000',
  NIKKEI225: 'NIKKEI JAPAN JP225 N225',
  KOSPI200: 'KOSPI KOREA KR200',
  GDX: 'GOLD MINERS',
};
/** A plain word typed on its own → the market it means, when no coin has that name. */
const ALIASES: Record<string, Coin> = {
  GOLD: 'XAU',
  SILVER: 'XAG',
  PLATINUM: 'XPT',
  PALLADIUM: 'XPD',
  OIL: 'CL',
  CRUDE: 'CL',
  WTI: 'CL',
  BRENT: 'BZ',
  NATGAS: 'NATGAS',
  NATURALGAS: 'NATGAS',
  GOLDMINERS: 'GDX',
  RUSSELL2000: 'IWM',
  NASDAQ: 'NASDAQ100',
  NDX: 'NASDAQ100',
  US100: 'NASDAQ100',
  'S&P500': 'SP500',
  'S&P': 'SP500',
  US500: 'SP500',
  RUSSELL: 'IWM',
  NIKKEI: 'NIKKEI225',
  KOSPI: 'KOSPI200',
};

/**
 * How well a market matches what was typed (0 = not at all): 3 the exact ticker or word, 2 starts with it,
 * 1 somewhere in its name or words. "gold", "silver", "nasdaq", "s&p 500", "pepe" all find theirs.
 */
export function searchRank(c: Coin, query: string): number {
  const q = query.trim().toUpperCase();
  if (!q) return 1;
  const pn = plainName(c);
  if (c === q || pn === q || ALIASES[q.replace(/\s+/g, '')] === c) return 3;
  const words = `${meta(c).name.toUpperCase()} ${KEYWORDS[c] ?? ''}`;
  if (c.startsWith(q) || pn.startsWith(q) || (KEYWORDS[c] ?? '').split(' ').some((w) => w.startsWith(q)) || (q.length >= 3 && ` ${words} `.includes(` ${q}`))) return 2;
  if (q.length >= 2 && (c.includes(q) || words.includes(q))) return 1;
  return 0;
}

/** Names for tokenized assets Bybit doesn't name for us. */
const TRADFI_NAMES: Record<string, string> = {
  XAU: 'Gold',
  XAG: 'Silver',
  XPT: 'Platinum',
  XPD: 'Palladium',
  CL: 'WTI crude oil',
  BZ: 'Brent crude oil',
  NATGAS: 'Natural gas',
  COPPER: 'Copper',
  HK0700: 'Tencent (HK 0700)',
  HK1810: 'Xiaomi (HK 1810)',
  HK0992: 'Lenovo (HK 0992)',
  SPY: 'S&P 500 ETF',
  QQQ: 'Nasdaq 100 ETF',
};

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

function synth(coin: Coin, decimals: number | null = null, src: CoinMeta['src'] = 'binance'): CoinMeta {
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
    src,
    asset: 'crypto',
  };
}

/*
 * Exchanges quote small coins per 1000 (1000PEPE), 10000 or a million (1000000BABYDOGE / 1MBABYDOGE).
 * Everywhere you can type the plain name (PEPE) and pairs are priced per real coin.
 */
const UNIT_RE = /^(1000000|10000|1000|1M)([A-Z].*)$/;
/** how many real coins one quoted unit is */
export function unitMult(coin: Coin): number {
  const m = coin.match(UNIT_RE);
  if (!m) return 1;
  return m[1] === '1000' ? 1e3 : m[1] === '10000' ? 1e4 : 1e6;
}
/** "1000PEPE" → "PEPE" (when that name leads back to it) */
export function plainName(coin: Coin): string {
  const m = coin.match(UNIT_RE);
  return m && resolveCoin(m[2]) === coin ? m[2] : coin;
}
/** What the user typed → the coin id: "PEPE" → "1000PEPE"; null if no such coin. */
export function resolveCoin(s: string): Coin | null {
  const c = s.toUpperCase();
  if (!universe.size) return DEFAULT_COINS.includes(c) || getMyCoins().includes(c) ? c : null;
  if (universe.has(c)) return c;
  for (const p of ['1000', '1000000', '10000', '1M']) if (universe.has(p + c)) return p + c;
  const alias = ALIASES[c];
  return alias && universe.has(alias) ? alias : null;
}
/** price of A in B, per real coin: multiply the raw ratio of the two quotes by this */
export function pairScale(c: Coin): number {
  const pp = pairParts(c);
  return pp ? unitMult(pp[1]) / unitMult(pp[0]) : 1;
}

/** Bybit symbols of coins that only Bybit lists (read by the candle loader). */
const bybitOnly = new Set<string>();
export const isBybitSymbol = (symbol: string) => bybitOnly.has(symbol);
export const isBinanceCoin = (c: Coin) => meta(c).src === 'binance';

/** Full coin names from CoinGecko ("DOGE" -> "Dogecoin"), filled in by mcap.ts. */
const extraNames: Record<string, string> = {};
export function setCoinNames(names: Record<string, string>) {
  Object.assign(extraNames, names);
}

/** "ETH/BTC" — one coin priced in another. Built from the two USDT perps, so every pair exists. */
export const isPair = (c: Coin) => c.includes('/');
export function pairParts(c: Coin): [Coin, Coin] | null {
  const i = c.indexOf('/');
  if (i <= 0 || i >= c.length - 1) return null;
  const a = c.slice(0, i);
  const b = c.slice(i + 1);
  return [resolveCoin(a) ?? a, resolveCoin(b) ?? b];
}

export function meta(coin: Coin): CoinMeta {
  const pp = pairParts(coin);
  if (pp) return { ...meta(pp[0]), coin, name: `${meta(pp[0]).name} priced in ${plainName(pp[1])}`, priceDecimals: null, bigLiq: Infinity };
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

export const coinsStore = createStore({
  myCoins: loadMyCoins(),
  /** every crypto coin */
  all: [...DEFAULT_COINS] as Coin[],
  /** tokenized stocks, ETFs and commodities */
  stocks: [] as Coin[],
  /** crypto + stocks: what the searches offer */
  searchable: [...DEFAULT_COINS] as Coin[],
  loaded: false,
});

export const getMyCoins = () => coinsStore.get().myCoins;
export const useMyCoins = () => useStore(coinsStore, (s) => s.myCoins);
export const useAllCoins = () => useStore(coinsStore, (s) => s.all);
export const useStocks = () => useStore(coinsStore, (s) => s.stocks);
export const useSearchable = () => useStore(coinsStore, (s) => s.searchable);
const publishUniverse = () => {
  const keys = [...universe.keys()];
  const all = keys.filter((c) => universe.get(c)!.asset === 'crypto');
  const stocks = keys.filter((c) => universe.get(c)!.asset !== 'crypto');
  coinsStore.set({ all, stocks, searchable: [...all, ...stocks], loaded: true });
};
/** Bybit symbol → our id (a Bybit stock can be stored under a cleaner name: AMDSTOCK → AMD) */
const bybitCoin = new Map<string, Coin>();
export const coinOfBybitSymbol = (symbol: string): Coin | null => bybitCoin.get(symbol) ?? null;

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
  return resolveCoin(s) !== null;
}

/** Load all Binance USDT perps (and OKX contract sizes for liquidation math). */
export async function loadUniverse() {
  try {
    const res = await fetch('https://fapi.binance.com/fapi/v1/exchangeInfo');
    const j = await res.json();
    for (const s of j.symbols ?? []) {
      if (s.quoteAsset !== 'USDT' || s.status !== 'TRADING') continue;
      const crypto = s.contractType === 'PERPETUAL' && s.underlyingType === 'COIN';
      // tokenized stocks (US, Hong Kong, Korea, China) and commodities (gold, oil…)
      const tradfi = s.contractType === 'TRADIFI_PERPETUAL' && /EQUITY|COMMODITY/.test(s.underlyingType ?? '');
      if (!crypto && !tradfi) continue;
      const tick: string | undefined = s.filters?.find((f: { filterType: string }) => f.filterType === 'PRICE_FILTER')?.tickSize;
      const dec = tick ? (tick.replace(/0+$/, '').split('.')[1] ?? '').length : null;
      const m = synth(s.baseAsset, dec);
      if (tradfi) {
        m.asset = s.underlyingType === 'COMMODITY' ? 'commodity' : 'stock';
        m.name = TRADFI_NAMES[s.baseAsset] ?? s.baseAsset;
      }
      universe.set(s.baseAsset, m);
    }
    publishUniverse();
  } catch {
    /* keep defaults */
  }
  // coins only Bybit lists (CRO, MNT, OKB…); its stocks, ETFs and forex are left out
  try {
    const res = await fetch('https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000');
    const j = await res.json();
    const skip = new Set(['ETHBTC', 'USDE', 'USD1', 'RLUSD', 'USDC']);
    for (const s of j.result?.list ?? []) {
      const base: string = s.baseCoin;
      if (s.quoteCoin !== 'USDT' || s.status !== 'Trading' || s.contractType !== 'LinearPerpetual') continue;
      const type: string = s.symbolType ?? '';
      if (type === 'stock' || type === 'ETF' || type === 'commodity') {
        // a stock Binance also lists keeps Binance's feed; Bybit just gives it its full name
        const plain = base.replace(/STOCK$/, '');
        const known = universe.get(base) ?? universe.get(plain);
        if (known) {
          if (known.asset !== 'crypto' && known.name === known.coin && s.fullName) known.name = s.fullName;
          continue;
        }
        const id = universe.has(plain) || !plain ? base : plain;
        universe.set(id, { ...synth(id, s.priceScale != null ? +s.priceScale : null, 'bybit'), binance: s.symbol, bybit: s.symbol, asset: type === 'commodity' ? 'commodity' : 'stock', name: s.fullName || base });
        bybitOnly.add(s.symbol);
        bybitCoin.set(s.symbol, id);
        continue;
      }
      if (type !== '' && type !== 'innovation') continue;
      if (!base || skip.has(base) || /\d{3,}$/.test(base) || universe.has(base)) continue;
      // the same coin under another unit name (Binance 1MBABYDOGE vs Bybit 1000000BABYDOGE)
      const m = base.match(UNIT_RE);
      if (m && resolveCoin(m[2])) continue;
      if (!m && resolveCoin(base)) continue;
      universe.set(base, { ...synth(base, s.priceScale != null ? +s.priceScale : null, 'bybit'), name: s.fullName && s.fullName !== base ? s.fullName : base });
      bybitOnly.add(s.symbol);
      bybitCoin.set(s.symbol, base);
    }
    publishUniverse();
  } catch {
    /* Binance coins only */
  }
  // stock indexes from Hyperliquid
  for (const ix of HL_INDEXES) {
    if (universe.has(ix.id)) continue;
    universe.set(ix.id, { ...synth(ix.id, null, 'hyperliquid'), binance: ix.hl, bybit: ix.hl, hl: ix.hl, asset: 'index', name: ix.name, bigLiq: Infinity });
    hlSymbols.add(ix.hl);
  }
  publishUniverse();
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
