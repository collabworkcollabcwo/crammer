/**
 * % change and $ volume over short windows (5m / 15m / 1h / 4h) for every liquid coin.
 *
 * Binance only streams 24h numbers for all markets, so for shorter windows we keep our own history
 * per coin, seeded from klines: 1m bars for the last hour and a half and 5m bars for the last ~4 hours.
 * Prices are then extended with a live sample every 15 seconds from the ticker stream; volumes are
 * refreshed from klines once a minute while a volume view is open.
 * Loading starts with the app (ensureChanges), so switching a map to 5m / 1H / 4H is instant.
 */
import { binanceFetch } from './binanceGate';
import { market, type Ticker } from './market';
import { MOVER_MIN_VOL, NOT_MOVERS } from './movers';
import { createStore, useStore } from './store';
import { coinsStore, getMyCoins, meta, type Coin } from './symbols';

export type ChangeTf = '5m' | '15m' | '1h' | '4h' | '24h';
export const CHANGE_TFS: ChangeTf[] = ['5m', '15m', '1h', '4h', '24h'];
export const CHANGE_TF_LABEL: Record<ChangeTf, string> = { '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '24h': '24H' };
const TF_MS: Record<Exclude<ChangeTf, '24h'>, number> = { '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000 };
/** % move that gets the full color on the map, per window */
export const CHANGE_CAP: Record<ChangeTf, number> = { '5m': 3, '15m': 5, '1h': 8, '4h': 15, '24h': 40 };

type BarKind = '1m' | '5m';
/** which bars a window is summed from, and how many of them */
const VOL_SRC: Record<Exclude<ChangeTf, '24h'>, [BarKind, number]> = { '5m': ['1m', 5], '15m': ['1m', 15], '1h': ['5m', 12], '4h': ['5m', 48] };
// 99 is the most bars Binance gives for the price of one request, so the last hour and a half is known to the minute
const BAR_LIMIT: Record<BarKind, number> = { '1m': 99, '5m': 50 };

interface Bars {
  t: number[]; // bar open time, ascending
  o: number[]; // open price
  q: number[]; // $ traded
  b: number[]; // $ bought by takers (aggressive buyers)
}
interface Series {
  t: number[]; // price points, ascending ms
  p: number[];
  bars: Partial<Record<BarKind, Bars>>;
}
const series = new Map<Coin, Series>();

export const changesStore = createStore({ loaded: 0, total: 0, loading: false, version: 0 });
export const useChangesProgress = () => useStore(changesStore, (s) => s);

const KEEP_MS = 4 * 3_600_000 + 20 * 60_000;
const SAMPLE_MS = 15_000;
const BATCH = 40; // Binance serves these over one multiplexed connection, so wide batches are cheap

/**
 * How much older than the wanted moment a remembered price may be and still stand in for it: the history
 * has a point every 15 seconds to a minute for the last hour and a half and every 5 minutes before that.
 * Anything older is a hole (the app was asleep or in the background, nothing was recorded): the change is
 * then unknown until the history is filled again. It must never be measured from before the hole, which
 * would show, say, a 3-hour move under "1H".
 */
const REF_SLACK: Record<Exclude<ChangeTf, '24h'>, number> = { '5m': 75_000, '15m': 75_000, '1h': 75_000, '4h': 6 * 60_000 };
/** two remembered prices this close together are joined by a straight line */
const JOIN_MS = 6 * 60_000;

/** The price at a moment: between two remembered prices it is read off the line joining them. */
function priceAt(s: Series, t: number, slack: number): number | null {
  if (!s.t.length || s.t[0] > t) return null;
  let lo = 0;
  let hi = s.t.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (s.t[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  const t0 = s.t[lo];
  const t1 = s.t[lo + 1];
  // "1H" measured from the last 5-minute mark before that moment would really be a 60 to 65 minute move
  if (t1 > t0 && t1 - t0 <= JOIN_MS) return s.p[lo] + ((s.p[lo + 1] - s.p[lo]) * (t - t0)) / (t1 - t0);
  return t - t0 > slack ? null : s.p[lo];
}

/** % change of a coin over a window; null while its history hasn't loaded. */
export function changePct(coin: Coin, tf: ChangeTf, ticker: Ticker | undefined): number | null {
  if (!ticker) return null;
  if (tf === '24h') return ticker.chgPct;
  const s = series.get(coin);
  if (!s) return null;
  const ref = priceAt(s, Date.now() - TF_MS[tf], REF_SLACK[tf]);
  return ref ? (ticker.last / ref - 1) * 100 : null;
}

/** $ traded over a window (and how much of it was aggressive buying); null while loading. */
export function volumeOver(coin: Coin, tf: ChangeTf, ticker: Ticker | undefined): { usd: number; buy: number | null } | null {
  if (tf === '24h') return ticker ? { usd: ticker.quoteVol24, buy: null } : null;
  const [kind, n] = VOL_SRC[tf];
  const bars = series.get(coin)?.bars[kind];
  if (!bars || !bars.q.length) return null;
  const len = bars.q.length;
  let usd = 0;
  let buy = 0;
  for (let i = Math.max(0, len - n); i < len; i++) {
    usd += bars.q[i];
    buy += bars.b[i];
  }
  // the newest bar is still running, so n bars only cover (n − 1 + how far it is) bar-lengths: add the
  // part of the bar before them that still falls inside the window
  const barMs = kind === '1m' ? 60_000 : 300_000;
  const done = Math.min(1, Math.max(0, (Date.now() - bars.t[len - 1]) / barMs));
  const before = len - n - 1;
  if (before >= 0 && done < 1) {
    usd += bars.q[before] * (1 - done);
    buy += bars.b[before] * (1 - done);
  }
  return { usd, buy };
}

async function fetchBars(symbol: string, kind: BarKind): Promise<Bars> {
  const res = await binanceFetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${kind}&limit=${BAR_LIMIT[kind]}`, undefined, true);
  if (!res.ok) throw new Error(String(res.status));
  const rows = (await res.json()) as (string | number)[][];
  return { t: rows.map((r) => +r[0]), o: rows.map((r) => +r[1]), q: rows.map((r) => +r[7]), b: rows.map((r) => +r[10]) };
}

async function loadCoin(coin: Coin) {
  const sym = meta(coin).binance;
  const [m5, m1] = await Promise.all([fetchBars(sym, '5m'), fetchBars(sym, '1m')]);
  // price points: 5m opens for the older part, 1m opens for the last hour and a half
  const cut = m1.t.length ? m1.t[0] : Infinity;
  const t: number[] = [];
  const p: number[] = [];
  m5.t.forEach((x, i) => {
    if (x < cut) {
      t.push(x);
      p.push(m5.o[i]);
    }
  });
  m1.t.forEach((x, i) => {
    t.push(x);
    p.push(m1.o[i]);
  });
  series.set(coin, { t, p, bars: { '1m': m1, '5m': m5 } });
}

function wanted(): Coin[] {
  const tickers = market.get().tickers;
  const vol = (c: Coin) => tickers[c]?.quoteVol24 ?? 0;
  // the watchlist's own coins always, however little they trade: their % is shown whatever the window
  const mine = new Set(getMyCoins());
  return coinsStore
    .get()
    .searchable.filter((c) => meta(c).src === 'binance' && !series.has(c) && (mine.has(c) ? !!tickers[c] : !NOT_MOVERS.has(c) && vol(c) >= MOVER_MIN_VOL))
    .sort((a, b) => vol(b) - vol(a));
}

/** Run `job` over coins in small parallel batches; stops early if a whole batch fails (rate limit). */
async function inBatches(coins: Coin[], job: (c: Coin) => Promise<void>, onBatch: (ok: number) => void) {
  for (let i = 0; i < coins.length; i += BATCH) {
    const results = await Promise.allSettled(coins.slice(i, i + BATCH).map(job));
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    onBatch(ok);
    if (ok === 0) break;
  }
}

let busy = false;
async function backfill() {
  if (busy) return;
  const todo = wanted();
  if (!todo.length) return;
  busy = true;
  changesStore.set((s) => ({ loading: true, total: s.loaded + todo.length }));
  await inBatches(todo, loadCoin, (ok) => changesStore.set((s) => ({ loaded: s.loaded + ok, version: s.version + 1 })));
  busy = false;
  changesStore.set({ loading: false });
}

/**
 * Fill the history again after a hole. One shorter than the one-minute bars reach back only needs those;
 * a longer one is loaded from scratch. The watchlist's coins go first.
 */
async function refill(holeMs: number) {
  if (busy || !series.size) return;
  busy = true;
  changesStore.set({ loading: true });
  const tickers = market.get().tickers;
  const mine = new Set(getMyCoins());
  const vol = (c: Coin) => tickers[c]?.quoteVol24 ?? 0;
  const coins = [...series.keys()].sort((a, b) => +mine.has(b) - +mine.has(a) || vol(b) - vol(a));
  const patch = async (coin: Coin) => {
    const m1 = await fetchBars(meta(coin).binance, '1m');
    const s = series.get(coin);
    if (!s || !m1.t.length) return;
    const keep = s.t.findIndex((x) => x >= m1.t[0]);
    const n = keep < 0 ? s.t.length : keep;
    s.t = s.t.slice(0, n).concat(m1.t);
    s.p = s.p.slice(0, n).concat(m1.o);
    s.bars['1m'] = m1;
  };
  await inBatches(coins, holeMs < 90 * 60_000 ? patch : loadCoin, () => changesStore.set((s) => ({ version: s.version + 1 })));
  busy = false;
  changesStore.set({ loading: false });
}

let lastSample = 0;
let holeToFill = 0;
function sample() {
  const now = Date.now();
  // the timer stood still (phone asleep, app in the background): nothing was recorded meanwhile.
  // A hidden browser tab still ticks about once a minute, which is no hole.
  const hole = lastSample ? now - lastSample : 0;
  lastSample = now;
  if (hole > 100_000) holeToFill = Math.max(holeToFill, hole);
  if (holeToFill && !busy) {
    refill(holeToFill);
    holeToFill = 0;
  }
  const tickers = market.get().tickers;
  for (const [coin, s] of series) {
    const t = tickers[coin];
    if (!t) continue;
    s.t.push(now);
    s.p.push(t.last);
    // drop history older than the longest window
    let drop = 0;
    while (drop < s.t.length - 1 && s.t[drop + 1] < now - KEEP_MS) drop++;
    if (drop) {
      s.t.splice(0, drop);
      s.p.splice(0, drop);
    }
  }
}

let started = false;
/** Call when a short window is needed. Safe to call repeatedly. */
export function ensureChanges() {
  if (started) return;
  started = true;
  backfill();
  setInterval(sample, SAMPLE_MS);
  // pick up coins that appear later (new listings, or volume crossing the threshold) and retry failures
  setInterval(backfill, 3 * 60_000);
  // on a cold start the coin list / first tickers may not be in yet → retry until something loads
  const retry = setInterval(() => {
    if (series.size || busy) clearInterval(retry);
    else backfill();
  }, 400);
}

let refreshing = false;
async function refreshVolumes(kind: BarKind) {
  if (refreshing || busy || !series.size) return;
  refreshing = true;
  await inBatches(
    [...series.keys()],
    async (coin) => {
      const bars = await fetchBars(meta(coin).binance, kind);
      const s = series.get(coin);
      if (s) s.bars[kind] = bars;
    },
    () => changesStore.set((s) => ({ version: s.version + 1 })),
  );
  refreshing = false;
}

/** Keep a window's volumes fresh (now, then every `everyMs`) while a view that shows them is open. Returns a stop function. */
export function keepVolumesFresh(tf: ChangeTf, everyMs = 60_000): () => void {
  if (tf === '24h') return () => {};
  ensureChanges();
  const kind = VOL_SRC[tf][0];
  // right away (the bars from the first load can be old), then every `everyMs` (one request per coin each
  // time — views that only show volume in a tooltip use a slower pace, to stay well inside Binance's limits)
  refreshVolumes(kind);
  const timer = setInterval(() => refreshVolumes(kind), everyMs);
  return () => clearInterval(timer);
}
