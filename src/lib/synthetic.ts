/**
 * Markets no exchange lists, calculated here from ones that are live:
 *  - DXY, the US dollar index, from its official formula over six currencies. EUR, JPY and GBP (75% of the
 *    weight) are live Bybit FX perps; CAD, SEK and CHF are the ECB's daily reference rates.
 *  - BTC.D, ALT.D (everything but Bitcoin), USDT.D, USDC.D: share of the whole crypto market cap.
 *    The total is CoinPaprika's global figure, moved live with the prices of the 25 biggest coins;
 *    the stablecoin market-cap history comes from CoinGecko (DefiLlama's API can't be read from a browser).
 *  - Currencies with no live market (CAD, CHF, AUD…): the ECB's daily reference rates (1D / 1W charts).
 */
import { fetchKlines, registerSynthetic, type Candle } from './binance';
import { market, type Ticker } from './market';
import { mcapStore } from './mcap';
import { coinsStore, INTERVAL_LABEL, INTERVAL_MS, meta, type Coin, type Interval } from './symbols';

const DAY = 86_400_000;
const isDaily = (i: Interval) => i === '1d' || i === '1w';

/* ---------------- ECB daily reference rates (Frankfurter, free) ---------------- */

/** USD → currency, by day (ms at 00:00 UTC), oldest first */
type Series = { t: number[]; v: number[] };
const ecbCache = new Map<string, Promise<Series>>();

function ecbSeries(cur: string): Promise<Series> {
  let p = ecbCache.get(cur);
  if (!p) {
    p = fetch(`https://api.frankfurter.dev/v1/1999-01-04..?base=USD&symbols=${cur}`)
      .then((r) => r.json())
      .then((j: { rates: Record<string, Record<string, number>> }) => {
        const days = Object.keys(j.rates).sort();
        return { t: days.map((d) => Date.parse(`${d}T00:00:00Z`)), v: days.map((d) => j.rates[d][cur]) };
      });
    p.catch(() => ecbCache.delete(cur));
    ecbCache.set(cur, p);
    // new rates are published once a day
    setTimeout(() => ecbCache.delete(cur), 3 * 3_600_000);
  }
  return p;
}
const at = (s: Series, t: number) => {
  let lo = 0;
  let hi = s.t.length - 1;
  if (!s.t.length || t < s.t[0]) return s.v[0];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (s.t[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return s.v[lo];
};

/** Daily candles from a daily value series (open = the previous day's value), weekly when asked. */
function dailyCandles(times: number[], values: number[], interval: Interval, limit: number, endTime?: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < times.length; i++) {
    const close = values[i];
    const open = i ? values[i - 1] : close;
    const time = interval === '1w' ? weekStart(times[i]) : times[i];
    const last = out[out.length - 1];
    if (last && last.time === time) {
      last.close = close;
      last.high = Math.max(last.high, close);
      last.low = Math.min(last.low, close);
    } else out.push({ time, open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 0, quoteVolume: 0, takerBuyQuote: 0, trades: 0, closed: true });
  }
  const end = endTime ?? Infinity;
  const kept = out.filter((c) => c.time <= end);
  return kept.slice(Math.max(0, kept.length - limit));
}
// Binance weeks start on Monday 00:00 UTC
const weekStart = (t: number) => t - ((new Date(t).getUTCDay() + 6) % 7) * DAY;

/** ECB currencies: the price shown is USD in that currency, except for the "per USD" ones (EUR, GBP, AUD, NZD). */
export const ECB_CURRENCIES: { id: Coin; cur: string; name: string; inverse: boolean; words: string }[] = [
  { id: 'USDCAD', cur: 'CAD', name: 'US dollar / Canadian dollar', inverse: false, words: 'CAD CANADIAN DOLLAR LOONIE CANADA' },
  { id: 'USDCHF', cur: 'CHF', name: 'US dollar / Swiss franc', inverse: false, words: 'CHF SWISS FRANC SWISSY' },
  { id: 'AUDUSD', cur: 'AUD', name: 'Australian dollar / US dollar', inverse: true, words: 'AUD AUSSIE AUSTRALIAN DOLLAR' },
  { id: 'NZDUSD', cur: 'NZD', name: 'New Zealand dollar / US dollar', inverse: true, words: 'NZD KIWI NEW ZEALAND DOLLAR' },
  { id: 'USDCNY', cur: 'CNY', name: 'US dollar / Chinese yuan', inverse: false, words: 'CNY YUAN RENMINBI RMB CHINA' },
  { id: 'USDHKD', cur: 'HKD', name: 'US dollar / Hong Kong dollar', inverse: false, words: 'HKD HONG KONG DOLLAR' },
  { id: 'USDSGD', cur: 'SGD', name: 'US dollar / Singapore dollar', inverse: false, words: 'SGD SINGAPORE DOLLAR' },
  { id: 'USDKRW', cur: 'KRW', name: 'US dollar / South Korean won', inverse: false, words: 'KRW WON KOREA' },
  { id: 'USDINR', cur: 'INR', name: 'US dollar / Indian rupee', inverse: false, words: 'INR RUPEE INDIA' },
  { id: 'USDSEK', cur: 'SEK', name: 'US dollar / Swedish krona', inverse: false, words: 'SEK KRONA SWEDEN' },
  { id: 'USDNOK', cur: 'NOK', name: 'US dollar / Norwegian krone', inverse: false, words: 'NOK KRONE NORWAY' },
  { id: 'USDDKK', cur: 'DKK', name: 'US dollar / Danish krone', inverse: false, words: 'DKK KRONE DENMARK' },
  { id: 'USDPLN', cur: 'PLN', name: 'US dollar / Polish zloty', inverse: false, words: 'PLN ZLOTY POLAND' },
  { id: 'USDCZK', cur: 'CZK', name: 'US dollar / Czech koruna', inverse: false, words: 'CZK KORUNA CZECH' },
  { id: 'USDHUF', cur: 'HUF', name: 'US dollar / Hungarian forint', inverse: false, words: 'HUF FORINT HUNGARY' },
  { id: 'USDRON', cur: 'RON', name: 'US dollar / Romanian leu', inverse: false, words: 'RON LEU ROMANIA' },
  { id: 'USDILS', cur: 'ILS', name: 'US dollar / Israeli shekel', inverse: false, words: 'ILS SHEKEL ISRAEL' },
  { id: 'USDPHP', cur: 'PHP', name: 'US dollar / Philippine peso', inverse: false, words: 'PHP PESO PHILIPPINES' },
  { id: 'USDMYR', cur: 'MYR', name: 'US dollar / Malaysian ringgit', inverse: false, words: 'MYR RINGGIT MALAYSIA' },
  { id: 'USDISK', cur: 'ISK', name: 'US dollar / Icelandic krona', inverse: false, words: 'ISK KRONA ICELAND' },
];

function registerEcb() {
  for (const c of ECB_CURRENCIES) {
    registerSynthetic(`ECB:${c.id}`, {
      fetch: async (interval, limit, endTime) => {
        if (!isDaily(interval)) throw new Error(`${c.id} only has daily reference rates (ECB) — pick 1D or 1W`);
        const s = await ecbSeries(c.cur);
        return dailyCandles(s.t, c.inverse ? s.v.map((x) => 1 / x) : s.v, interval, limit, endTime);
      },
      // a new rate once a day: nothing to stream
      stream: () => () => {},
    });
  }
}

/* ---------------- DXY ---------------- */

const DXY_W = { EUR: -0.576, JPY: 0.136, GBP: -0.119, CAD: 0.091, SEK: 0.042, CHF: 0.036 };
/** official formula; every input as "USD per … / … per USD" like the index uses (EURUSD, USDJPY, GBPUSD, USDCAD, USDSEK, USDCHF) */
const dxy = (eurusd: number, usdjpy: number, gbpusd: number, usdcad: number, usdsek: number, usdchf: number) =>
  50.14348112 * eurusd ** DXY_W.EUR * usdjpy ** DXY_W.JPY * gbpusd ** DXY_W.GBP * usdcad ** DXY_W.CAD * usdsek ** DXY_W.SEK * usdchf ** DXY_W.CHF;

/** the live FX perps DXY is built on (Bybit) — their INDEX price: the real FX rate. Their trading price is
 *  quoted in USDT, which sits a little off $1 and put DXY ~0.2% too low. */
const FX_LIVE = { EUR: 'EURUSDUSDT', JPY: 'USDJPYUSDT', GBP: 'GBPUSDUSDT' };
const BYBIT_IV: Partial<Record<Interval, string>> = { '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '2h': '120', '4h': '240', '6h': '360', '12h': '720' };

/** Bybit index-price candles (the underlying FX rate, not the USDT-quoted perp) */
async function fetchIndexKlines(symbol: string, interval: Interval, limit: number, endTime?: number): Promise<Candle[]> {
  const iv = BYBIT_IV[interval];
  if (!iv) throw new Error(`${INTERVAL_LABEL[interval]} candles aren’t available for DXY — pick another timeframe`);
  const q = new URLSearchParams({ category: 'linear', symbol, interval: iv, limit: String(Math.min(1000, limit)) });
  if (endTime) q.set('end', String(endTime));
  const j = await (await fetch(`https://api.bybit.com/v5/market/index-price-kline?${q}`)).json();
  const rows: string[][] = j.result?.list ?? [];
  const step = INTERVAL_MS[interval];
  return rows.reverse().map((r) => ({ time: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: 0, quoteVolume: 0, takerBuyQuote: 0, trades: 0, closed: +r[0] + step <= Date.now() }));
}

async function dxyFetch(interval: Interval, limit: number, endTime?: number): Promise<Candle[]> {
  const [cad, sek, chf] = await Promise.all([ecbSeries('CAD'), ecbSeries('SEK'), ecbSeries('CHF')]);
  if (isDaily(interval)) {
    // the whole history from the ECB's daily rates of all six currencies
    const [eur, jpy, gbp] = await Promise.all([ecbSeries('EUR'), ecbSeries('JPY'), ecbSeries('GBP')]);
    const vals = eur.t.map((t, i) => dxy(1 / eur.v[i], at(jpy, t), 1 / at(gbp, t), at(cad, t), at(sek, t), at(chf, t)));
    const out = dailyCandles(eur.t, vals, interval, limit, endTime);
    // today: the live value (EUR / JPY / GBP from the market)
    const now = liveDxy();
    const last = out[out.length - 1];
    if (now && last && !endTime) {
      const today = interval === '1w' ? weekStart(Math.floor(Date.now() / DAY) * DAY) : Math.floor(Date.now() / DAY) * DAY;
      if (last.time === today) Object.assign(last, { close: now, high: Math.max(last.high, now), low: Math.min(last.low, now), closed: false });
      else out.push({ time: today, open: last.close, high: Math.max(last.close, now), low: Math.min(last.close, now), close: now, volume: 0, quoteVolume: 0, takerBuyQuote: 0, trades: 0, closed: false });
    }
    return out;
  }
  // intraday: the live FX candles, with CAD / SEK / CHF at their daily rate
  const [e, j, g] = await Promise.all([fetchIndexKlines(FX_LIVE.EUR, interval, limit, endTime), fetchIndexKlines(FX_LIVE.JPY, interval, limit, endTime), fetchIndexKlines(FX_LIVE.GBP, interval, limit, endTime)]);
  const jm = new Map(j.map((c) => [c.time, c]));
  const gm = new Map(g.map((c) => [c.time, c]));
  const out: Candle[] = [];
  for (const ec of e) {
    const jc = jm.get(ec.time);
    const gc = gm.get(ec.time);
    if (!jc || !gc) continue;
    out.push(dxyCandle(ec, jc, gc, at(cad, ec.time), at(sek, ec.time), at(chf, ec.time)));
  }
  return out;
}
/** DXY falls when EUR / GBP rise and rises with USDJPY, so its high comes from the EUR / GBP lows and the JPY high */
function dxyCandle(e: Candle, j: Candle, g: Candle, cad: number, sek: number, chf: number): Candle {
  return {
    time: e.time,
    open: dxy(e.open, j.open, g.open, cad, sek, chf),
    close: dxy(e.close, j.close, g.close, cad, sek, chf),
    high: dxy(e.low, j.high, g.low, cad, sek, chf),
    low: dxy(e.high, j.low, g.high, cad, sek, chf),
    volume: 0,
    quoteVolume: 0,
    takerBuyQuote: 0,
    trades: 0,
    closed: e.closed && j.closed && g.closed,
  };
}

let fxDaily: { cad: number; sek: number; chf: number } | null = null;
function liveDxy(): number | null {
  // the perps' index price (the real FX rate), their USDT-quoted price only as a fallback
  const { funding: f, tickers: t } = market.get();
  const e = f.EURUSD?.index || t.EURUSD?.last;
  const j = f.USDJPY?.index || t.USDJPY?.last;
  const g = f.GBPUSD?.index || t.GBPUSD?.last;
  if (!e || !j || !g || !fxDaily) return null;
  return dxy(e, j, g, fxDaily.cad, fxDaily.sek, fxDaily.chf);
}

function dxyStream(interval: Interval, onCandle: (c: Candle) => void): () => void {
  if (isDaily(interval)) {
    // daily / weekly: the forming candle follows the live value
    const timer = setInterval(() => {
      const now = liveDxy();
      if (!now) return;
      const day = Math.floor(Date.now() / DAY) * DAY;
      const time = interval === '1w' ? weekStart(day) : day;
      onCandle({ time, open: now, high: now, low: now, close: now, volume: 0, quoteVolume: 0, takerBuyQuote: 0, trades: 0, closed: false, merge: true });
    }, 1000);
    return () => clearInterval(timer);
  }
  // intraday: the forming candle follows the live value (the index prices have no candle stream)
  const step = INTERVAL_MS[interval];
  const timer = setInterval(() => {
    const now = liveDxy();
    if (!now) return;
    const time = Math.floor(Date.now() / step) * step;
    onCandle({ time, open: now, high: now, low: now, close: now, volume: 0, quoteVolume: 0, takerBuyQuote: 0, trades: 0, closed: false, merge: true });
  }, 1000);
  return () => clearInterval(timer);
}

/* ---------------- dominance: BTC, alts, USDT, USDC ---------------- */

type DomKind = 'btc' | 'alt' | 'stable';
const DOMS: { id: Coin; kind: DomKind; paprika?: string; cg?: string }[] = [
  { id: 'BTC.D', kind: 'btc' },
  { id: 'ALT.D', kind: 'alt' },
  { id: 'USDT.D', kind: 'stable', paprika: 'usdt-tether', cg: 'tether' },
  { id: 'USDC.D', kind: 'stable', paprika: 'usdc-usd-coin', cg: 'usd-coin' },
];
/** the coins whose prices move the total market cap between CoinPaprika's updates */
const BASKET = 25;

interface Ref {
  total: number; // whole crypto market cap, USD (CoinPaprika)
  basketAtRef: number; // Σ supply × price of the basket when `total` was read
  basket: { coin: Coin; supply: number }[];
  stable: Record<string, number>; // stablecoin market caps now
  stableTotal: number; // USDT + USDC market cap now (the bulk of all stablecoins)
}
let ref: Ref | null = null;

function basketNow(b: Ref['basket'], px: (c: Coin) => number | undefined): number | null {
  let s = 0;
  for (const { coin, supply } of b) {
    const p = px(coin);
    if (!p) return null;
    s += supply * p;
  }
  return s;
}

async function refreshRef() {
  try {
    const stables = DOMS.filter((d) => d.paprika);
    const [g, ...st] = await Promise.all([
      fetch('https://api.coinpaprika.com/v1/global').then((r) => r.json()),
      ...stables.map((d) => fetch(`https://api.coinpaprika.com/v1/tickers/${d.paprika}`).then((r) => r.json())),
    ]);
    const supply = mcapStore.get().supply;
    const tickers = market.get().tickers;
    // the biggest coins with a live Binance price and a known supply (stablecoins left out)
    const basket = coinsStore
      .get()
      .all.filter((c) => meta(c).src === 'binance' && supply[c] && tickers[c] && !/^(USDT|USDC|FDUSD|DAI|USDE)$/.test(c))
      .map((c) => ({ coin: c, supply: supply[c] }))
      .sort((a, b) => b.supply * tickers[b.coin]!.last - a.supply * tickers[a.coin]!.last)
      .slice(0, BASKET);
    const now = basketNow(basket, (c) => tickers[c]?.last);
    if (!g.market_cap_usd || !now || !basket.some((b) => b.coin === 'BTC')) return;
    const stable = Object.fromEntries(stables.map((d, i) => [d.id, st[i]?.quotes?.USD?.market_cap ?? 0])) as Record<string, number>;
    ref = { total: g.market_cap_usd, basketAtRef: now, basket, stable, stableTotal: Object.values(stable).reduce((a, b) => a + b, 0) };
  } catch {
    /* next refresh */
  }
}

/** a stablecoin's market cap over the last year (CoinGecko, daily); older dates use the oldest value */
const capCache = new Map<string, Promise<Series | null>>();
function stableHistory(cg: string): Promise<Series | null> {
  let p = capCache.get(cg);
  if (!p) {
    p = fetch(`https://api.coingecko.com/api/v3/coins/${cg}/market_chart?vs_currency=usd&days=365&interval=daily`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { market_caps?: [number, number][] } | null) => (j?.market_caps?.length ? { t: j.market_caps.map((x) => x[0]), v: j.market_caps.map((x) => x[1]) } : null))
      .catch(() => null);
    // a miss (CoinGecko busy) is retried on the next chart load
    p.then((x) => x || capCache.delete(cg));
    capCache.set(cg, p);
  }
  return p;
}

/**
 * Whole market cap for a basket value: the basket moves the crypto part of CoinPaprika's total; the
 * stablecoins (≈ $1 each) don't move with prices, so they're added at their own value at that time.
 */
const totalOf = (r: Ref, basket: number, stables = r.stableTotal) => ((r.total - r.stableTotal) * basket) / r.basketAtRef + stables;
const btcSupply = (r: Ref) => r.basket.find((b) => b.coin === 'BTC')!.supply;

/** dominance in % */
function domValue(r: Ref, kind: DomKind, basket: number, btcPrice: number, stable: number, stablesAll = r.stableTotal): number {
  const total = totalOf(r, basket, stablesAll);
  if (kind === 'stable') return (stable / total) * 100;
  const btc = ((btcSupply(r) * btcPrice) / total) * 100;
  return kind === 'btc' ? btc : 100 - btc;
}

function liveDominance(d: (typeof DOMS)[number], field: 'last' | 'open24' = 'last'): number | null {
  if (!ref) return null;
  const t = market.get().tickers;
  const b = basketNow(ref.basket, (c) => t[c]?.[field]);
  const btc = t.BTC?.[field];
  return b && btc ? domValue(ref, d.kind, b, btc, ref.stable[d.id] ?? 0) : null;
}

async function waitRef(): Promise<Ref> {
  for (let i = 0; i < 40 && !ref; i++) {
    if (!ref) await refreshRef();
    if (!ref) await new Promise((r) => setTimeout(r, 1500));
  }
  if (!ref) throw new Error('Market caps are still loading — try again in a moment');
  return ref;
}

async function domFetch(d: (typeof DOMS)[number], interval: Interval, limit: number, endTime?: number): Promise<Candle[]> {
  const r = await waitRef();
  // every stablecoin's history (they're part of every dominance's total), and the basket's candles
  const stableDoms = DOMS.filter((x) => x.cg);
  const [hists, ks] = await Promise.all([
    Promise.all(stableDoms.map((x) => stableHistory(x.cg!))),
    Promise.all(r.basket.map((b) => fetchKlines(meta(b.coin).binance, interval, Math.min(limit, 1500), endTime).catch(() => [] as Candle[]))),
  ]);
  const hist = d.cg ? hists[stableDoms.findIndex((x) => x.id === d.id)] : null;
  /** USDT + USDC market cap at a time (today's where there's no history) */
  const stablesAt = (t: number) => stableDoms.reduce((sum, x, i) => sum + (hists[i] && t < Date.now() - DAY ? at(hists[i]!, t) : r.stable[x.id] ?? 0), 0);
  const maps = ks.map((k) => new Map(k.map((c) => [c.time, c])));
  const first = ks.map((k) => k[0]);
  const bi = r.basket.findIndex((b) => b.coin === 'BTC');
  const times = (ks[bi] ?? []).map((c) => c.time);
  const out: Candle[] = [];
  for (const t of times) {
    // a coin that wasn't listed yet counts at its first price, so it doesn't make the line jump
    const sum = { o: 0, c: 0, h: 0, l: 0 };
    r.basket.forEach((b, i) => {
      const k = maps[i].get(t) ?? first[i];
      if (!k) return;
      sum.o += b.supply * k.open;
      sum.c += b.supply * k.close;
      sum.h += b.supply * k.high;
      sum.l += b.supply * k.low;
    });
    const btc = maps[bi].get(t)!;
    const st = d.kind === 'stable' ? (hist && t < Date.now() - DAY ? at(hist, t) : r.stable[d.id] ?? 0) : 0;
    const all = stablesAt(t);
    const o = domValue(r, d.kind, sum.o, btc.open, st, all);
    const c = domValue(r, d.kind, sum.c, btc.close, st, all);
    // the extremes: the whole market at its low (stables / BTC share highest) and at its high
    const a1 = domValue(r, d.kind, sum.l, btc.high, st, all);
    const a2 = domValue(r, d.kind, sum.h, btc.low, st, all);
    out.push({ time: t, open: o, close: c, high: Math.max(o, c, Math.min(Math.max(a1, a2), Math.max(o, c) * 1.02)), low: Math.min(o, c, Math.max(Math.min(a1, a2), Math.min(o, c) * 0.98)), volume: 0, quoteVolume: 0, takerBuyQuote: 0, trades: 0, closed: t + INTERVAL_MS[interval] <= Date.now() });
  }
  return out;
}

function domStream(d: (typeof DOMS)[number], interval: Interval, onCandle: (c: Candle) => void): () => void {
  const step = INTERVAL_MS[interval];
  let cur: Candle | null = null;
  const timer = setInterval(() => {
    const v = liveDominance(d);
    if (v == null) return;
    const time = interval === '1w' ? weekStart(Math.floor(Date.now() / DAY) * DAY) : Math.floor(Date.now() / step) * step;
    if (!cur || cur.time !== time) cur = { time, open: v, high: v, low: v, close: v, volume: 0, quoteVolume: 0, takerBuyQuote: 0, trades: 0, closed: false };
    cur = { ...cur, close: v, high: Math.max(cur.high, v), low: Math.min(cur.low, v) };
    onCandle({ ...cur, merge: true });
  }, 1000);
  return () => clearInterval(timer);
}

/* ---------------- prices in the ticker store ---------------- */

/** each calculated market's highs / lows per minute over the last 24h (so the 24h range rolls off) */
const ranges = new Map<Coin, { t: number; hi: number; lo: number }[]>();
function note(coin: Coin, t: number, hi: number, lo: number) {
  const list = ranges.get(coin) ?? [];
  const m = Math.floor(t / 60_000) * 60_000;
  const lastB = list[list.length - 1];
  if (lastB && lastB.t === m) {
    lastB.hi = Math.max(lastB.hi, hi);
    lastB.lo = Math.min(lastB.lo, lo);
  } else list.push({ t: m, hi, lo });
  list.sort((a, b) => a.t - b.t);
  while (list.length && list[0].t < Date.now() - DAY) list.shift();
  ranges.set(coin, list);
}

function tick(coin: Coin, last: number | null, open: number | null) {
  if (last == null) return;
  note(coin, Date.now(), last, last);
  const list = ranges.get(coin)!;
  market.set((s) => {
    const prev = s.tickers[coin];
    const o = open ?? prev?.open24 ?? last;
    const t: Ticker = {
      last,
      open24: o,
      high24: Math.max(o, ...list.map((b) => b.hi)),
      low24: Math.min(o, ...list.map((b) => b.lo)),
      chgPct: o ? (last / o - 1) * 100 : 0,
      quoteVol24: 0,
      tick: prev ? (last > prev.last ? 1 : last < prev.last ? -1 : prev.tick) : 0,
      ts: Date.now(),
    };
    return { tickers: { ...s.tickers, [coin]: t } };
  });
}

/** DXY 24 hours ago (its 24h change is against this, not against an ECB fix that can be days old), and its
 *  hourly ranges over the last day — from the index-price candles */
async function loadDxyDay(): Promise<number | null> {
  if (!fxDaily) return null;
  const [e, j, g] = await Promise.all([fetchIndexKlines(FX_LIVE.EUR, '1h', 26), fetchIndexKlines(FX_LIVE.JPY, '1h', 26), fetchIndexKlines(FX_LIVE.GBP, '1h', 26)]);
  const jm = new Map(j.map((c) => [c.time, c]));
  const gm = new Map(g.map((c) => [c.time, c]));
  const fx = fxDaily;
  const hours = e.flatMap((ec) => {
    const jc = jm.get(ec.time);
    const gc = gm.get(ec.time);
    return jc && gc ? [dxyCandle(ec, jc, gc, fx.cad, fx.sek, fx.chf)] : [];
  });
  const since = Date.now() - DAY;
  for (const h of hours) if (h.time + 3_600_000 > since) note('DXY', h.time, h.high, h.low);
  const atStart = hours.find((h) => h.time <= since && h.time + 3_600_000 > since);
  return atStart ? atStart.open + ((atStart.close - atStart.open) * (since - atStart.time)) / 3_600_000 : null;
}

let started = false;
/** Register the calculated markets and keep their prices moving. */
export function startSynthetic() {
  if (started) return;
  started = true;
  registerEcb();
  registerSynthetic('SYN:DXY', { fetch: dxyFetch, stream: dxyStream });
  for (const d of DOMS) registerSynthetic(`SYN:${d.id}`, { fetch: (i, l, e) => domFetch(d, i, l, e), stream: (i, cb) => domStream(d, i, cb) });

  // daily rates: CAD / SEK / CHF for DXY, and each ECB currency's price (today vs the day before)
  const loadDaily = async () => {
    try {
      const [cad, sek, chf] = await Promise.all([ecbSeries('CAD'), ecbSeries('SEK'), ecbSeries('CHF')]);
      fxDaily = { cad: cad.v[cad.v.length - 1], sek: sek.v[sek.v.length - 1], chf: chf.v[chf.v.length - 1] };
      // DXY's 24h change: against DXY 24 hours ago
      dxyOpen = (await loadDxyDay().catch(() => null)) ?? dxyOpen;
      for (const c of ECB_CURRENCIES) {
        const s = await ecbSeries(c.cur);
        const k = s.v.length - 1;
        const f = (x: number) => (c.inverse ? 1 / x : x);
        tick(c.id, f(s.v[k]), f(s.v[k - 1] ?? s.v[k]));
      }
    } catch {
      setTimeout(loadDaily, 60_000);
    }
  };
  let dxyOpen: number | null = null;
  loadDaily();
  setInterval(loadDaily, 3 * 3_600_000);
  // the 24h-ago reference moves along: refresh it every 10 minutes
  setInterval(() => loadDxyDay().then((v) => v != null && (dxyOpen = v)).catch(() => {}), 10 * 60_000);

  // dominance: CoinPaprika's totals every 5 minutes, moved live in between
  const loadRef = async () => {
    await refreshRef();
  };
  const refTimer = setInterval(() => (mcapStore.get().loaded ? loadRef() : undefined), 5 * 60_000);
  const firstRef = setInterval(() => {
    if (!mcapStore.get().loaded || ref) return;
    loadRef().then(() => ref && clearInterval(firstRef));
  }, 2000);
  void refTimer;

  setInterval(() => {
    tick('DXY', liveDxy(), dxyOpen);
    // 24h change: the same market at its 24h-open prices
    for (const d of DOMS) tick(d.id, liveDominance(d), liveDominance(d, 'open24'));
  }, 1000);
}
