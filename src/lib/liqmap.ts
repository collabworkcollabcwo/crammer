/**
 * Liquidation heatmap — an estimate of where leveraged positions would get liquidated.
 *
 * Nobody publishes real liquidation prices, so (like CoinGlass, Hyblock, Bitcoin Counterflow) this is a
 * model built from open interest:
 *  - when open interest rises during a candle, that many new positions were opened around its price —
 *    every contract has a long and a short side;
 *  - spread over the leverage traders typically use (5× … 100×), each new long would be liquidated a
 *    known distance below that price and each short the same distance above;
 *  - those levels pile up into bands; a band disappears once price trades through it (those positions
 *    are gone), and when open interest falls, every band shrinks in proportion (positions closed).
 *
 * Open-interest history comes from Binance and Bybit (the two biggest markets, the ones a browser may
 * read). The totals are then scaled to the whole market with the open interest on OKX, Bitget and
 * Hyperliquid right now.
 */
import type { Coin } from './symbols';

export type LiqRange = '24H' | '3D' | '7D' | '30D';
export const LIQ_RANGES: LiqRange[] = ['24H', '3D', '7D', '30D'];

const RANGE: Record<LiqRange, { binance: string; bybit: string; ms: number; show: number; fetch: number; pad: number }> = {
  '24H': { binance: '5m', bybit: '5min', ms: 300_000, show: 288, fetch: 576, pad: 0.045 },
  '3D': { binance: '15m', bybit: '15min', ms: 900_000, show: 288, fetch: 576, pad: 0.07 },
  '7D': { binance: '30m', bybit: '30min', ms: 1_800_000, show: 336, fetch: 672, pad: 0.09 },
  // Binance keeps 30 days of open-interest history
  '30D': { binance: '1h', bybit: '1h', ms: 3_600_000, show: 710, fetch: 710, pad: 0.11 },
};

/** the leverage traders open with, and how much of the open interest each takes */
const LEVERAGE: [number, number][] = [
  [5, 0.08],
  [10, 0.22],
  [20, 0.22],
  [25, 0.18],
  [50, 0.18],
  [100, 0.12],
];
/** maintenance margin: positions are closed a little before the full 1/leverage move */
const MMR = 0.004;
export const BUCKETS = 360;

export interface LiqCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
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
  const r = await fetch(url);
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
    out.unshift(...rows.map((k) => ({ time: +k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4] })));
    end = +rows[0][0] - 1;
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
    const r = await json<{ retCode: number; result: { list: { openInterest: string; timestamp: string }[]; nextPageCursor?: string } }>(
      `${BYBIT}/v5/market/open-interest?category=linear&symbol=${sym}&intervalTime=${interval}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
    if (r.retCode !== 0 || !r.result.list.length) break;
    for (const x of r.result.list) out.set(+x.timestamp, +x.openInterest);
    cursor = r.result.nextPageCursor ?? '';
    if (!cursor) break;
  }
  return out;
}

/** open interest in USD right now on the exchanges without a usable history (0 when one can't be read) */
async function otherOIUsd(coin: string, price: number): Promise<{ usd: number; names: string[] }> {
  const names: string[] = [];
  const parts = await Promise.all([
    json<{ data: { oiUsd: string }[] }>(`https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${coin}-USDT-SWAP`)
      .then((r) => (+r.data?.[0]?.oiUsd || 0) && (names.push('OKX'), +r.data[0].oiUsd))
      .catch(() => 0),
    json<{ data: { openInterestList: { size: string }[] } }>(`https://api.bitget.com/api/v2/mix/market/open-interest?symbol=${coin}USDT&productType=usdt-futures`)
      .then((r) => {
        const v = +(r.data?.openInterestList?.[0]?.size ?? 0) * price;
        if (v) names.push('Bitget');
        return v;
      })
      .catch(() => 0),
    fetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'metaAndAssetCtxs' }) })
      .then((r) => r.json())
      .then(([meta, ctxs]: [{ universe: { name: string }[] }, { openInterest: string; markPx: string }[]]) => {
        const i = meta.universe.findIndex((u) => u.name === coin);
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
  const [candles, bin, byb] = await Promise.all([
    binanceKlines(sym, R.binance, R.fetch),
    binanceOI(sym, R.binance, R.fetch).catch(() => new Map<number, number>()),
    bybitOI(sym, R.bybit, R.fetch).catch(() => new Map<number, number>()),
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
    const px = (c.high + c.low + c.close) / 3;
    if (dQty > 0) {
      // new positions: a long and a short side, liquidated below / above
      const usd = dQty * px * scale;
      for (const [lev, w] of LEVERAGE) {
        deposit(px * (1 - 1 / lev + MMR), usd * w);
        deposit(px * (1 + 1 / lev - MMR), usd * w);
      }
    } else if (dQty < 0 && prevQty > 0) {
      // positions closed: every band shrinks in proportion
      const keep = Math.max(0, 1 - -dQty / prevQty);
      for (let k = 0; k < BUCKETS; k++) active[k] *= keep;
    }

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
