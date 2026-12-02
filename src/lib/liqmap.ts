/**
 * Liquidation heatmap — an estimate of where leveraged positions would get liquidated.
 *
 * Nobody publishes real liquidation prices, so (like CoinGlass, Hyblock, Bitcoin Counterflow) this is a
 * model built from open interest:
 *  - when open interest rises during a candle, that many new positions were opened — every contract has
 *    a long and a short side — at the prices actually traded (the candle's volume-weighted price, spread
 *    over its range);
 *  - the side that was aggressive (market orders, measured by taker buy vs sell volume) is mostly
 *    retail on high leverage; the passive side (limit orders: market makers, funds) on low leverage —
 *    so longs and shorts get their own leverage mix, and each position is liquidated at entry ∓ 1/leverage
 *    (less the exchange's maintenance margin for that coin, and never above its maximum leverage);
 *  - those levels pile up into bands; a band disappears once price trades through it (those positions
 *    are gone); when open interest falls every band shrinks in proportion, and old positions slowly
 *    fade (half of them closed after about a week), since traders close positions all the time.
 *
 * Open-interest history comes from Binance and Bybit (the two biggest markets, the ones a browser may
 * read). The totals are then scaled to the whole market with the open interest on OKX, Bitget and
 * Hyperliquid right now.
 */
import { binanceFetch, binancePaused } from './binanceGate';
import { bybitListLoaded, bybitSymbolFor, loadOkxContracts, okxBaseFor, unitMult, type Coin } from './symbols';

export type LiqRange = '24H' | '3D' | '7D' | '30D';
export const LIQ_RANGES: LiqRange[] = ['24H', '3D', '7D', '30D'];

const RANGE: Record<LiqRange, { binance: string; bybit: string; ms: number; show: number; fetch: number; pad: number }> = {
  '24H': { binance: '5m', bybit: '5min', ms: 300_000, show: 288, fetch: 576, pad: 0.045 },
  '3D': { binance: '15m', bybit: '15min', ms: 900_000, show: 288, fetch: 576, pad: 0.07 },
  '7D': { binance: '30m', bybit: '30min', ms: 1_800_000, show: 336, fetch: 672, pad: 0.09 },
  // Binance keeps 30 days of open-interest history
  '30D': { binance: '1h', bybit: '1h', ms: 3_600_000, show: 710, fetch: 710, pad: 0.11 },
};

/** the aggressive side (market orders, mostly retail) runs high leverage … */
const LEV_TAKER: [number, number][] = [
  [10, 0.12],
  [20, 0.2],
  [25, 0.2],
  [50, 0.26],
  [100, 0.22],
];
/** … the passive side (limit orders: market makers, funds) low leverage */
const LEV_MAKER: [number, number][] = [
  [3, 0.25],
  [5, 0.3],
  [10, 0.27],
  [20, 0.18],
];
/** half of the positions are closed again after about a week, even when open interest looks flat */
const HALF_LIFE_MS = 7 * 86_400_000;

/** Binance's lowest-tier maintenance margin and the highest leverage it allows, per coin */
function marginOf(coin: string): { mmr: number; maxLev: number } {
  if (coin === 'BTC') return { mmr: 0.004, maxLev: 125 };
  if (coin === 'ETH') return { mmr: 0.005, maxLev: 125 };
  if (['SOL', 'XRP', 'BNB', 'DOGE'].includes(coin)) return { mmr: 0.005, maxLev: 100 };
  return { mmr: 0.01, maxLev: 50 };
}
export const BUCKETS = 360;

export interface LiqCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** volume-weighted price: where the candle's trading actually happened */
  vwap: number;
  /** share of the volume that was aggressive buying (0…1) */
  buy: number;
}

export interface LiqMap {
  coin: Coin;
  range: LiqRange;
  candles: LiqCandle[]; // the shown ones
  stepMs: number;
  lo: number;
  hi: number;
  /** estimated USD that would be liquidated, per [column * BUCKETS + bucket], bucket 0 = lowest price */
  cells: Float32Array;
  /** the value that maps to full heat (a high percentile, so one hot spot doesn't wash out the rest) */
  norm: number;
  /** the whole market's open interest ÷ Binance + Bybit's */
  scale: number;
  sources: string[];
  updated: number;
}

const BIN = 'https://fapi.binance.com';
const BYBIT = 'https://api.bybit.com';

async function json<T>(url: string): Promise<T> {
  const r = await binanceFetch(url); // (passes non-Binance URLs straight through)
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json() as Promise<T>;
}

async function binanceKlines(sym: string, interval: string, count: number): Promise<LiqCandle[]> {
  const out: LiqCandle[] = [];
  let end: number | undefined;
  while (out.length < count) {
    const limit = Math.min(1500, count - out.length);
    const rows = await json<(string | number)[][]>(`${BIN}/fapi/v1/klines?symbol=${sym}&interval=${interval}&limit=${limit}${end ? `&endTime=${end}` : ''}`);
    if (!rows.length) break;
    out.unshift(
      ...rows.map((k) => {
        const [open, high, low, close, vol, qv, takerQv] = [+k[1], +k[2], +k[3], +k[4], +k[5], +k[7], +k[10]];
        const vwap = vol > 0 && qv > 0 ? Math.min(high, Math.max(low, qv / vol)) : (high + low + close) / 3;
        return { time: +k[0], open, high, low, close, vwap, buy: qv > 0 ? Math.min(1, Math.max(0, takerQv / qv)) : 0.5 };
      }),
    );
    end = +rows[0][0] - 1;
    if (rows.length < limit) break;
  }
  return out;
}

/** Bybit candles in the same shape (used while Binance is busy): no taker split, so buying counts as even */
async function bybitKlines(sym: string, interval: string, count: number): Promise<LiqCandle[]> {
  const iv = ({ '5min': '5', '15min': '15', '30min': '30', '1h': '60' } as Record<string, string>)[interval];
  const out: LiqCandle[] = [];
  let end: number | undefined;
  while (out.length < count) {
    const limit = Math.min(1000, count - out.length);
    const r = await json<{ result: { list: string[][] } }>(`${BYBIT}/v5/market/kline?category=linear&symbol=${sym}&interval=${iv}&limit=${limit}${end ? `&end=${end}` : ''}`);
    const rows = r.result?.list ?? [];
    if (!rows.length) break;
    const batch = rows.reverse().map((k) => {
      const [open, high, low, close, vol, turnover] = [+k[1], +k[2], +k[3], +k[4], +k[5], +k[6]];
      const vwap = vol > 0 && turnover > 0 ? Math.min(high, Math.max(low, turnover / vol)) : (high + low + close) / 3;
      return { time: +k[0], open, high, low, close, vwap, buy: 0.5 };
    });
    out.unshift(...batch);
    end = batch[0].time - 1;
    if (rows.length < limit) break;
  }
  return out;
}

/** open interest in coins, by timestamp */
async function binanceOI(sym: string, period: string, count: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  let end: number | undefined;
  while (out.size < count) {
    const rows = await json<{ sumOpenInterest: string; timestamp: number }[]>(
      `${BIN}/futures/data/openInterestHist?symbol=${sym}&period=${period}&limit=500${end ? `&endTime=${end}` : ''}`,
    );
    if (!rows.length) break;
    for (const r of rows) out.set(+r.timestamp, +r.sumOpenInterest);
    end = Math.min(...rows.map((r) => +r.timestamp)) - 1;
    if (rows.length < 500) break;
  }
  return out;
}

async function bybitOI(sym: string, interval: string, count: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  let cursor = '';
  for (let page = 0; page < 8 && out.size < count; page++) {
    const r = await json<{ retCode: number; result: { list: { openInterest: string; singleOpenInterest?: string; timestamp: string }[]; nextPageCursor?: string } }>(
      `${BYBIT}/v5/market/open-interest?category=linear&symbol=${sym}&intervalTime=${interval}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
    if (r.retCode !== 0 || !r.result.list.length) break;
    // Bybit's openInterest now counts both sides of every contract; singleOpenInterest is one side, like
    // every other exchange reports it (counting both would double Bybit's share)
    for (const x of r.result.list) out.set(+x.timestamp, +(x.singleOpenInterest ?? x.openInterest));
    cursor = r.result.nextPageCursor ?? '';
    if (!cursor) break;
  }
  return out;
}

/** open interest in USD right now on the exchanges without a usable history (0 when one can't be read).
 *  `price` is per quoted unit (per 1000 PEPE for 1000PEPE); those exchanges list PEPE per single coin. */
async function otherOIUsd(coin: string, price: number): Promise<{ usd: number; names: string[] }> {
  const names: string[] = [];
  await loadOkxContracts();
  const okx = okxBaseFor(coin);
  const mult = unitMult(coin);
  const plain = mult > 1 ? (coin.match(/^(?:1000000|10000|1000|1M)(.+)$/)?.[1] ?? coin) : coin;
  // Hyperliquid names 1000-unit coins with a k: kPEPE, kBONK, kSHIB
  const hlName = mult === 1000 ? `k${plain}` : coin;
  const parts = await Promise.all([
    okx
      ? json<{ data: { oiUsd: string }[] }>(`https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${okx.base}-USDT-SWAP`)
          .then((r) => (+r.data?.[0]?.oiUsd || 0) && (names.push('OKX'), +r.data[0].oiUsd))
          .catch(() => 0)
      : Promise.resolve(0),
    json<{ data: { openInterestList: { size: string }[] } }>(`https://api.bitget.com/api/v2/mix/market/open-interest?symbol=${plain}USDT&productType=usdt-futures`)
      .then((r) => {
        // size is in single coins
        const v = (+(r.data?.openInterestList?.[0]?.size ?? 0) * price) / mult;
        if (v) names.push('Bitget');
        return v;
      })
      .catch(() => 0),
    fetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'metaAndAssetCtxs' }) })
      .then((r) => r.json())
      .then(([meta, ctxs]: [{ universe: { name: string }[] }, { openInterest: string; markPx: string }[]]) => {
        const i = meta.universe.findIndex((u) => u.name === hlName);
        const v = i >= 0 ? +ctxs[i].openInterest * +ctxs[i].markPx : 0;
        if (v) names.push('Hyperliquid');
        return v;
      })
      .catch(() => 0),
  ]);
  return { usd: parts.reduce((a, b) => a + (b || 0), 0), names };
}

const cache = new Map<string, LiqMap>();
const FRESH = 4 * 60_000;
export const cachedLiqMap = (coin: Coin, range: LiqRange) => cache.get(`${coin}|${range}`) ?? null;

/** Build (or reuse, if it is less than 4 minutes old) the heatmap for a coin. */
export async function buildLiqMap(coin: Coin, range: LiqRange): Promise<LiqMap> {
  const key = `${coin}|${range}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.updated < FRESH) return hit;

  const R = RANGE[range];
  const sym = `${coin}USDT`;
  // Bybit's own name for the coin (before its list has loaded: the usual name, a miss just returns nothing)
  const bySym = bybitSymbolFor(coin) ?? (bybitListLoaded() ? null : sym);
  // Binance busy (it asked to wait): build from Bybit alone right away instead of waiting
  const binBusy = binancePaused('futures') && !!bySym;
  const [candles, bin, byb] = await Promise.all([
    binBusy ? bybitKlines(bySym!, R.bybit, R.fetch) : binanceKlines(sym, R.binance, R.fetch).catch((e) => (bySym ? bybitKlines(bySym, R.bybit, R.fetch) : Promise.reject(e))),
    binBusy ? Promise.resolve(new Map<number, number>()) : binanceOI(sym, R.binance, R.fetch).catch(() => new Map<number, number>()),
    bySym ? bybitOI(bySym, R.bybit, R.fetch).catch(() => new Map<number, number>()) : Promise.resolve(new Map<number, number>()),
  ]);
  if (candles.length < 20) throw new Error(`No futures data for ${coin}`);
  if (!bin.size && !byb.size) throw new Error(`No open-interest history for ${coin}`);
  const sources = [bin.size ? 'Binance' : '', byb.size ? 'Bybit' : ''].filter(Boolean);

  // scale Binance + Bybit up to the whole market (open interest on the other big venues right now)
  const last = candles[candles.length - 1];
  const latest = (m: Map<number, number>) => (m.size ? m.get(Math.max(...m.keys()))! : 0);
  const baseUsd = (latest(bin) + latest(byb)) * last.close;
  const others = await otherOIUsd(coin, last.close);
  const scale = baseUsd > 0 ? Math.min(3, 1 + others.usd / baseUsd) : 1;
  sources.push(...others.names);

  // the price window: what was traded, plus room for the levels around it
  const shown = candles.slice(-R.show);
  let minL = Infinity;
  let maxH = -Infinity;
  for (const c of shown) {
    minL = Math.min(minL, c.low);
    maxH = Math.max(maxH, c.high);
  }
  const lo = minL * (1 - R.pad);
  const hi = maxH * (1 + R.pad);
  const span = hi - lo;
  const bucketOf = (p: number) => ((p - lo) / span) * BUCKETS - 0.5;

  const active = new Float64Array(BUCKETS);
  const deposit = (price: number, usd: number) => {
    const f = bucketOf(price);
    const i = Math.floor(f);
    const t = f - i;
    if (i >= 0 && i < BUCKETS) active[i] += usd * (1 - t);
    if (i + 1 >= 0 && i + 1 < BUCKETS) active[i + 1] += usd * t;
  };

  const firstShown = candles.length - shown.length;
  const { mmr, maxLev } = marginOf(coin);
  const fade = Math.pow(0.5, R.ms / HALF_LIFE_MS);
  const cells = new Float32Array(shown.length * BUCKETS);
  const oiAt = (m: Map<number, number>, t: number) => m.get(t);

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    // 1) the change in open interest during this candle, in coins (summed over the venues that have both ends)
    let dQty = 0;
    let prevQty = 0;
    for (const m of [bin, byb]) {
      const s = oiAt(m, c.time);
      const e = oiAt(m, c.time + R.ms);
      if (s == null || e == null) continue;
      dQty += e - s;
      prevQty += s;
    }
    if (dQty > 0) {
      // new positions — a long and a short side — entered where the candle actually traded
      const usd = dQty * c.vwap * scale;
      const entries: [number, number][] = [
        [c.vwap, 0.5],
        [(c.vwap + c.low) / 2, 0.25],
        [(c.vwap + c.high) / 2, 0.25],
      ];
      for (const [side, takerShare] of [
        [1, c.buy], // longs: aggressive when buyers hit the asks
        [-1, 1 - c.buy], // shorts: aggressive when sellers hit the bids
      ] as const) {
        for (const [profile, share] of [
          [LEV_TAKER, takerShare],
          [LEV_MAKER, 1 - takerShare],
        ] as const) {
          for (const [lev0, w] of profile) {
            const lev = Math.min(lev0, maxLev);
            const dist = 1 / lev - mmr;
            if (dist <= 0) continue;
            for (const [entry, ew] of entries) deposit(entry * (1 - side * dist), usd * share * w * ew);
          }
        }
      }
    } else if (dQty < 0 && prevQty > 0) {
      // positions closed: every band shrinks in proportion
      const keep = Math.max(0, 1 - -dQty / prevQty);
      for (let k = 0; k < BUCKETS; k++) active[k] *= keep;
    }
    // and traders close positions all the time, even when the totals look flat
    for (let k = 0; k < BUCKETS; k++) active[k] *= fade;

    // 2) price traded through these levels during the candle: those positions are liquidated — including
    //    any opened in this same candle whose level the candle already reached
    const a = Math.max(0, Math.ceil(bucketOf(c.low)));
    const b = Math.min(BUCKETS - 1, Math.floor(bucketOf(c.high)));
    for (let k = a; k <= b; k++) active[k] = 0;

    // 3) remember this moment, softened a touch across neighbouring prices — but never inside the
    //    candle's own range, so a candle never sits on a band it has already gone through
    if (i >= firstShown) {
      const col = (i - firstShown) * BUCKETS;
      for (let k = 0; k < BUCKETS; k++) {
        cells[col + k] = k >= a && k <= b ? 0 : (active[k] * 4 + (active[k - 1] ?? 0) + (active[k + 1] ?? 0)) / 6;
      }
    }
  }

  // full heat at the 99.5th percentile of what is there
  const sample: number[] = [];
  const stride = Math.max(1, Math.floor(cells.length / 40_000));
  for (let i = 0; i < cells.length; i += stride) if (cells[i] > 0) sample.push(cells[i]);
  sample.sort((x, y) => x - y);
  const norm = sample.length ? sample[Math.floor(sample.length * 0.995)] || sample[sample.length - 1] : 1;

  const map: LiqMap = { coin, range, candles: shown, stepMs: R.ms, lo, hi, cells, norm, scale, sources, updated: Date.now() };
  cache.set(key, map);
  return map;
}

/** Current (last column) clusters: the biggest band above and below a price, with the USD around it. */
export function magnets(m: LiqMap, price: number) {
  const n = m.candles.length - 1;
  const col = n * BUCKETS;
  const priceOf = (k: number) => m.lo + ((k + 0.5) / BUCKETS) * (m.hi - m.lo);
  let up = { k: -1, v: 0 };
  let dn = { k: -1, v: 0 };
  let above = 0;
  let below = 0;
  for (let k = 0; k < BUCKETS; k++) {
    const v = m.cells[col + k];
    if (priceOf(k) > price) {
      above += v;
      if (v > up.v) up = { k, v };
    } else {
      below += v;
      if (v > dn.v) dn = { k, v };
    }
  }
  const around = (k: number) => {
    let s = 0;
    for (let j = Math.max(0, k - 3); j <= Math.min(BUCKETS - 1, k + 3); j++) s += m.cells[col + j];
    return s;
  };
  return {
    above,
    below,
    up: up.k >= 0 ? { price: priceOf(up.k), usd: around(up.k) } : null,
    down: dn.k >= 0 ? { price: priceOf(dn.k), usd: around(dn.k) } : null,
  };
}
