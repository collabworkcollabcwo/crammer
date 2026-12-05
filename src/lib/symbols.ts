import { binanceFetch } from './binanceGate';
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
  src: 'binance' | 'bybit' | 'hyperliquid' | 'spot' | 'synthetic';
  /** crypto, or a tokenized stock / ETF / commodity (traded as a perpetual on the exchange) */
  asset: 'crypto' | 'stock' | 'commodity' | 'index' | 'forex';
}

export const ASSET_LABEL: Record<CoinMeta['asset'], string> = { crypto: '', stock: 'Stock', commodity: 'Commodity', index: 'Index', forex: 'FX' };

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

/** Currencies with a live market on Binance spot (USDT ≈ USD there, 24/7). */
// Binance spot quotes these against USDT (≈ the dollar, but it trades a little off $1): named as such
const SPOT_FX: { id: Coin; symbol: string; name: string; words: string }[] = [
  { id: 'USDTRY', symbol: 'USDTTRY', name: 'Tether (USDT) / Turkish lira', words: 'TRY LIRA TURKEY' },
  { id: 'USDARS', symbol: 'USDTARS', name: 'Tether (USDT) / Argentine peso', words: 'ARS PESO ARGENTINA' },
  { id: 'USDMXN', symbol: 'USDTMXN', name: 'Tether (USDT) / Mexican peso', words: 'MXN PESO MEXICO' },
  { id: 'USDZAR', symbol: 'USDTZAR', name: 'Tether (USDT) / South African rand', words: 'ZAR RAND SOUTH AFRICA' },
  { id: 'USDIDR', symbol: 'USDTIDR', name: 'Tether (USDT) / Indonesian rupiah', words: 'IDR RUPIAH INDONESIA' },
  { id: 'USDCOP', symbol: 'USDTCOP', name: 'Tether (USDT) / Colombian peso', words: 'COP PESO COLOMBIA' },
  { id: 'USDTHB', symbol: 'USDTTHB', name: 'Tether (USDT) / Thai baht', words: 'THB BAHT THAILAND' },
  { id: 'USDKZT', symbol: 'USDTKZT', name: 'Tether (USDT) / Kazakh tenge', words: 'KZT TENGE KAZAKHSTAN' },
  { id: 'USDAED', symbol: 'USDTAED', name: 'Tether (USDT) / UAE dirham', words: 'AED DIRHAM UAE DUBAI EMIRATES' },
];
const spotSymbols = new Set<string>();
/** a Binance spot market (live currencies), as stored in a coin's `binance` field */
export const isSpotSymbol = (symbol: string) => spotSymbols.has(symbol);

/** Calculated markets (see synthetic.ts) and the ECB's daily currencies. */
const SYNTHETIC: { id: Coin; symbol: string; name: string; asset: CoinMeta['asset']; words: string }[] = [
  { id: 'DXY', symbol: 'SYN:DXY', name: 'US dollar index (DXY)', asset: 'index', words: 'DXY DOLLAR INDEX USD INDEX US DOLLAR' },
  { id: 'BTC.D', symbol: 'SYN:BTC.D', name: 'Bitcoin dominance', asset: 'index', words: 'BTC DOMINANCE BTCD BITCOIN DOMINANCE' },
  { id: 'ALT.D', symbol: 'SYN:ALT.D', name: 'Altcoin dominance (all but Bitcoin)', asset: 'index', words: 'ALT DOMINANCE ALTD ALTCOIN DOMINANCE ALTS' },
  { id: 'USDT.D', symbol: 'SYN:USDT.D', name: 'USDT dominance', asset: 'index', words: 'USDT DOMINANCE USDTD TETHER DOMINANCE STABLECOIN' },
  { id: 'USDC.D', symbol: 'SYN:USDC.D', name: 'USDC dominance', asset: 'index', words: 'USDC DOMINANCE USDCD USD DOMINANCE STABLECOIN' },
];
const ECB_LIST: { id: Coin; name: string; words: string }[] = [
  { id: 'USDCAD', name: 'US dollar / Canadian dollar', words: 'CAD CANADIAN DOLLAR LOONIE CANADA' },
  { id: 'USDCHF', name: 'US dollar / Swiss franc', words: 'CHF SWISS FRANC SWISSY' },
  { id: 'AUDUSD', name: 'Australian dollar / US dollar', words: 'AUD AUSSIE AUSTRALIAN DOLLAR' },
  { id: 'NZDUSD', name: 'New Zealand dollar / US dollar', words: 'NZD KIWI NEW ZEALAND DOLLAR' },
  { id: 'USDCNY', name: 'US dollar / Chinese yuan', words: 'CNY YUAN RENMINBI RMB CHINA' },
  { id: 'USDHKD', name: 'US dollar / Hong Kong dollar', words: 'HKD HONG KONG DOLLAR' },
  { id: 'USDSGD', name: 'US dollar / Singapore dollar', words: 'SGD SINGAPORE DOLLAR' },
  { id: 'USDKRW', name: 'US dollar / South Korean won', words: 'KRW WON KOREA' },
  { id: 'USDINR', name: 'US dollar / Indian rupee', words: 'INR RUPEE INDIA' },
  { id: 'USDSEK', name: 'US dollar / Swedish krona', words: 'SEK KRONA SWEDEN' },
  { id: 'USDNOK', name: 'US dollar / Norwegian krone', words: 'NOK KRONE NORWAY' },
  { id: 'USDDKK', name: 'US dollar / Danish krone', words: 'DKK KRONE DENMARK' },
  { id: 'USDPLN', name: 'US dollar / Polish zloty', words: 'PLN ZLOTY POLAND' },
  { id: 'USDCZK', name: 'US dollar / Czech koruna', words: 'CZK KORUNA CZECH' },
  { id: 'USDHUF', name: 'US dollar / Hungarian forint', words: 'HUF FORINT HUNGARY' },
  { id: 'USDRON', name: 'US dollar / Romanian leu', words: 'RON LEU ROMANIA' },
  { id: 'USDILS', name: 'US dollar / Israeli shekel', words: 'ILS SHEKEL ISRAEL' },
  { id: 'USDPHP', name: 'US dollar / Philippine peso', words: 'PHP PESO PHILIPPINES' },
  { id: 'USDMYR', name: 'US dollar / Malaysian ringgit', words: 'MYR RINGGIT MALAYSIA' },
  { id: 'USDISK', name: 'US dollar / Icelandic krona', words: 'ISK KRONA ICELAND' },
];
const syntheticSymbols = new Set<string>();
export const isSyntheticSymbol = (symbol: string) => syntheticSymbols.has(symbol);
/** ECB currencies: daily rates only */
export const isDailyOnly = (coin: Coin) => meta(coin).binance.startsWith('ECB:');
/** the symbol of a Hyperliquid market ("xyz:SP500"), as stored in a coin's `binance` field */
export const isHlSymbol = (symbol: string) => hlSymbols.has(symbol);

/** search words of currencies and calculated markets */
const EXTRA_WORDS = new Map<Coin, string>();
const FX_NAMES: Record<string, string> = { EURUSD: 'Euro / US dollar', GBPUSD: 'British pound / US dollar', USDJPY: 'US dollar / Japanese yen', USDBRL: 'US dollar / Brazilian real' };

/** Plain words people search with → extra words a market answers to. */
const KEYWORDS: Record<string, string> = {
  EURUSD: 'EUR EURO EURUSD',
  GBPUSD: 'GBP POUND STERLING CABLE BRITISH',
  USDJPY: 'JPY YEN JAPAN',
  USDBRL: 'BRL REAL BRAZIL',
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
  EUR: 'EURUSD',
  EURO: 'EURUSD',
  GBP: 'GBPUSD',
  POUND: 'GBPUSD',
  JPY: 'USDJPY',
  YEN: 'USDJPY',
  USDTD: 'USDT.D',
  BTCD: 'BTC.D',
  ALTD: 'ALT.D',
  USDCD: 'USDC.D',
  DOLLARINDEX: 'DXY',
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
  const words = `${meta(c).name.toUpperCase()} ${KEYWORDS[c] ?? EXTRA_WORDS.get(c) ?? ''}`;
  if (c.startsWith(q) || pn.startsWith(q) || (KEYWORDS[c] ?? EXTRA_WORDS.get(c) ?? '').split(' ').some((w) => w.startsWith(q)) || (q.length >= 3 && ` ${words} `.includes(` ${q}`))) return 2;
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
/** every USDT perpetual Bybit lists right now */
const bybitLinear = new Set<string>();
/** Bybit contracts on stocks, ETFs, commodities and currencies — never a crypto coin's, even with the same name */
const bybitNonCrypto = new Set<string>();
/** a crypto perp Bybit lists under exactly this name (BTCUSDT…) — the stand-in when Binance is busy */
export const bybitHas = (symbol: string) => bybitLinear.has(symbol) && !bybitNonCrypto.has(symbol);
/** whether Bybit's list of contracts has loaded yet */
export const bybitListLoaded = () => bybitLinear.size > 0;
/**
 * The coin's perpetual on Bybit, under Bybit's own name (Binance 1000SHIB is SHIB1000USDT there), or null
 * when Bybit doesn't list it. Bybit refuses a whole subscription if any one name in it doesn't exist.
 */
export function bybitSymbolFor(coin: Coin): string | null {
  const m = meta(coin);
  if (m.src === 'bybit') return bybitLinear.has(m.bybit) || !bybitLinear.size ? m.bybit : null;
  if (m.src !== 'binance' || m.asset !== 'crypto') return null;
  const unit = coin.match(UNIT_RE);
  const tries = unit ? [`${coin}USDT`, `${unit[2]}${unit[1] === '1M' ? '1000000' : unit[1]}USDT`, `${unit[1] === '1M' ? '1000000' : unit[1]}${unit[2]}USDT`] : [`${coin}USDT`];
  return tries.find((t) => bybitLinear.has(t) && !bybitNonCrypto.has(t)) ?? null;
}

function saveMyCoins(list: Coin[]) {
  coinsStore.set({ myCoins: list });
  localStorage.setItem(LS_KEY, JSON.stringify(list));
}
export function addMyCoin(c: Coin) {
  const list = getMyCoins();
  if (!list.includes(c)) saveMyCoins([...list, c]);
}
/** Put a coin at another spot in my list (watchlist drag and drop). */
export function moveMyCoin(c: Coin, to: number) {
  const list = getMyCoins().filter((x) => x !== c);
  if (list.length === getMyCoins().length) return;
  list.splice(Math.max(0, Math.min(list.length, to)), 0, c);
  if (list.join() !== getMyCoins().join()) saveMyCoins(list);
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
    const res = await binanceFetch('https://fapi.binance.com/fapi/v1/exchangeInfo');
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
      bybitLinear.add(s.symbol);
      const type: string = s.symbolType ?? '';
      if (type === 'stock' || type === 'ETF' || type === 'commodity' || type === 'forex') {
        bybitNonCrypto.add(s.symbol);
        // a stock Binance also lists keeps Binance's feed; Bybit just gives it its full name
        const plain = base.replace(/STOCK$/, '');
        const known = universe.get(base) ?? universe.get(plain);
        if (known && known.asset !== 'crypto') {
          if (known.name === known.coin && s.fullName) known.name = s.fullName;
          continue;
        }
        // a crypto coin already has the plain ticker (C, CVX, FORM, ON): the stock gets its own name
        const id = plain && !universe.has(plain) ? plain : !universe.has(base) ? base : `${plain}STOCK`;
        if (universe.has(id)) continue;
        universe.set(id, { ...synth(id, s.priceScale != null ? +s.priceScale : null, 'bybit'), binance: s.symbol, bybit: s.symbol, asset: type === 'commodity' ? 'commodity' : type === 'forex' ? 'forex' : 'stock', name: type === 'forex' ? FX_NAMES[id] ?? s.fullName ?? base : s.fullName || base });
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
  // currencies: live on Binance spot; calculated markets (DXY, dominance); the ECB's daily currencies
  for (const f of SPOT_FX) {
    if (universe.has(f.id)) continue;
    universe.set(f.id, { ...synth(f.id, null, 'spot'), binance: f.symbol, bybit: f.symbol, asset: 'forex', name: f.name, bigLiq: Infinity });
    spotSymbols.add(f.symbol);
    EXTRA_WORDS.set(f.id, f.words);
  }
  for (const x of SYNTHETIC) {
    universe.set(x.id, { ...synth(x.id, null, 'synthetic'), binance: x.symbol, bybit: x.symbol, asset: x.asset, name: x.name, bigLiq: Infinity, priceDecimals: x.id === 'DXY' ? 3 : 3 });
    syntheticSymbols.add(x.symbol);
    EXTRA_WORDS.set(x.id, x.words);
  }
  for (const f of ECB_LIST) {
    if (universe.has(f.id)) continue;
    universe.set(f.id, { ...synth(f.id, null, 'synthetic'), binance: `ECB:${f.id}`, bybit: `ECB:${f.id}`, asset: 'forex', name: `${f.name} (daily rate)`, bigLiq: Infinity });
    syntheticSymbols.add(`ECB:${f.id}`);
    EXTRA_WORDS.set(f.id, f.words);
  }
  // stock indexes from Hyperliquid
  for (const ix of HL_INDEXES) {
    if (universe.has(ix.id)) continue;
    universe.set(ix.id, { ...synth(ix.id, null, 'hyperliquid'), binance: ix.hl, bybit: ix.hl, hl: ix.hl, asset: 'index', name: ix.name, bigLiq: Infinity });
    hlSymbols.add(ix.hl);
  }
  publishUniverse();
  await loadOkxContracts();
}

let okxLoading: Promise<void> | null = null;
/**
 * OKX contract sizes (one BTC contract is 0.01 BTC, not 1). Liquidations and anything else measured in
 * OKX contracts must wait for these — counted with a guessed size of 1 they come out up to 100× too big.
 */
export function loadOkxContracts(): Promise<void> {
  okxLoading ??= (async () => {
    for (let attempt = 0; attempt < 5 && !okxCtVal.size; attempt++) {
      try {
        const res = await fetch('https://www.okx.com/api/v5/public/instruments?instType=SWAP');
        const j = await res.json();
        for (const i of j.data ?? []) {
          if (typeof i.instId === 'string' && i.instId.endsWith('-USDT-SWAP') && +i.ctVal > 0) okxCtVal.set(i.instId.replace('-USDT-SWAP', ''), +i.ctVal);
        }
      } catch {
        await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
      }
    }
  })();
  return okxLoading;
}
/** an OKX contract's size in coins (by OKX's base name), or null while unknown (never a guess) */
export const okxContractSize = (okxBase: string): number | null => okxCtVal.get(okxBase) ?? null;
/**
 * The coin's OKX perpetual: OKX's base name and how many real coins one of our quoted units is — OKX lists
 * PEPE, BONK, SHIB… per single coin where Binance quotes 1000PEPE. Null when OKX doesn't list it.
 */
export function okxBaseFor(coin: Coin): { base: string; mult: number } | null {
  if (okxCtVal.has(coin)) return { base: coin, mult: 1 };
  const m = coin.match(UNIT_RE);
  return m && okxCtVal.has(m[2]) ? { base: m[2], mult: unitMult(coin) } : null;
}
/** the coin an OKX base name belongs to here ("PEPE" → "1000PEPE"), or null */
export function coinForOkxBase(base: string): Coin | null {
  for (const c of [base, `1000${base}`, `10000${base}`, `1000000${base}`, `1M${base}`]) if (universe.has(c) && okxBaseFor(c)?.base === base) return c;
  return null;
}

/**
 * Chart timeframes: every one Binance has, plus 15s (which Binance doesn't have: it is put together
 * from 1s candles).
 */
export type Interval = '1s' | '15s' | '1m' | '3m' | '5m' | '15m' | '30m' | '1h' | '2h' | '4h' | '6h' | '8h' | '12h' | '1d' | '3d' | '1w' | '1M';
export const INTERVALS: Interval[] = ['1s', '15s', '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'];
/** the ones always in a chart window's title bar; the others open from the button after them */
export const MAIN_INTERVALS: Interval[] = ['1s', '15s', '1m', '5m', '15m', '1h', '2h', '4h', '1d', '1w'];
/** the full list as the timeframe menu groups it */
export const INTERVAL_GROUPS: { name: string; list: Interval[] }[] = [
  { name: 'Seconds', list: ['1s', '15s'] },
  { name: 'Minutes', list: ['1m', '3m', '5m', '15m', '30m'] },
  { name: 'Hours', list: ['1h', '2h', '4h', '6h', '8h', '12h'] },
  { name: 'Days', list: ['1d', '3d', '1w', '1M'] },
];
export const INTERVAL_MS: Record<Interval, number> = {
  '1s': 1_000,
  '15s': 15_000,
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '6h': 21_600_000,
  '8h': 28_800_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
  '3d': 259_200_000,
  '1w': 604_800_000,
  // a month isn't one length; 30 days is close enough for what this is used for (how far along a candle is)
  '1M': 2_592_000_000,
};
export const INTERVAL_LABEL: Record<Interval, string> = {
  '1s': '1s',
  '15s': '15s',
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1H',
  '2h': '2H',
  '4h': '4H',
  '6h': '6H',
  '8h': '8H',
  '12h': '12H',
  '1d': '1D',
  '3d': '3D',
  '1w': '1W',
  '1M': '1M',
};

/** The seconds timeframes. They only exist on Binance spot (1s; 15s is made from it), not on USDⓈ-M futures. */
export const isSpotInterval = (i: Interval) => i === '1s' || i === '15s';

/** Parse user timeframe input like "1S", "15S", "15", "15m", "1h", "H", "4H", "D", "W", "MO" */
export function parseInterval(s: string): Interval | null {
  const t = s.trim().toLowerCase();
  const map: Record<string, Interval> = {
    '1s': '1s', s: '1s', sec: '1s',
    '15s': '15s', '15sec': '15s',
    '1': '1m', '1m': '1m',
    '3': '3m', '3m': '3m',
    '5': '5m', '5m': '5m',
    '15': '15m', '15m': '15m',
    '30': '30m', '30m': '30m',
    '60': '1h', '1h': '1h', h: '1h',
    '120': '2h', '2h': '2h',
    '240': '4h', '4h': '4h',
    '360': '6h', '6h': '6h',
    '480': '8h', '8h': '8h',
    '720': '12h', '12h': '12h',
    d: '1d', '1d': '1d',
    '3d': '3d',
    w: '1w', '1w': '1w',
    // "1M" typed in capitals still means one minute here, as it always has: a month is MO
    mo: '1M', '1mo': '1M', month: '1M', '1month': '1M',
  };
  return map[t] ?? null;
}
