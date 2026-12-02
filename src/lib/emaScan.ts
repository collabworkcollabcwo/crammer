/**
 * "Near the 200 EMA" scanner: for the most traded coins, how far the live price is from the
 * 200-period EMA of a chart timeframe (1H / 2H / 4H / 1D).
 *
 * The EMA is computed the same way the chart computes it (SMA of the first 200 closes as the seed,
 * then the usual recurrence) from 1000 candles, so the number matches the "EMA 200" label on the
 * chart. Only closed candles are stored; the forming candle is folded in live from the ticker
 * price, which is why the distance moves every second without re-downloading anything.
 * Every pass (15s) each coin's last few candles are fetched: closed ones roll the EMA forward, and the
 * forming one gives the live volume, compared with the coin's average candle (RVOL) to spot spikes.
 */
import { binanceFetch } from './binanceGate';
import { market } from './market';
import { NOT_MOVERS } from './movers';
import { createStore, useStore } from './store';
import { coinsStore, INTERVAL_MS, meta, type Coin } from './symbols';
import { LOOKBACK } from './volume';

export type EmaTf = '1h' | '2h' | '4h' | '1d';
export const EMA_TFS: EmaTf[] = ['1h', '2h', '4h', '1d'];
export const EMA_TF_LABEL: Record<EmaTf, string> = { '1h': '1H', '2h': '2H', '4h': '4H', '1d': '24H' };
export const EMA_PERIOD = 200;
/** how many coins are scanned: the most traded ones */
export const EMA_COINS = 100;

const K = 2 / (EMA_PERIOD + 1);
const HISTORY = 1000;
const BATCH = 20;

/** how many closed candles back "where was it before" looks */
export const TREND_BARS = 3;

interface Row {
  /** EMA at the last closed candle */
  ema: number;
  /** open time of the candle that is forming now */
  forming: number;
  /** close and EMA of the last few closed candles, oldest first */
  hist: { px: number; ema: number }[];
  /** $ volume of the last VOL_BARS closed candles */
  vols: number[];
  /** $ volume of the forming candle so far, and of the candle before it */
  liveVol: number;
  prevVol: number;
}
/** candles in the volume average: the same baseline the chart's RVOL uses, so both show the same number */
const VOL_BARS = (tf: EmaTf) => LOOKBACK[tf];
const rows: Record<EmaTf, Map<Coin, Row>> = { '1h': new Map(), '2h': new Map(), '4h': new Map(), '1d': new Map() };
/** coins without 200 closed candles on a timeframe yet (new listings) — not asked again this session */
const tooNew: Record<EmaTf, Set<Coin>> = { '1h': new Set(), '2h': new Set(), '4h': new Set(), '1d': new Set() };

export const emaStore = createStore({ version: 0, loading: false, loaded: 0, total: 0 });
export const useEmaProgress = () => useStore(emaStore, (s) => s);

interface K1 {
  open: number; // open time
  close: number; // close time
  px: number; // close price
  q: number; // $ volume
}
async function klines(symbol: string, tf: EmaTf, limit: number): Promise<K1[]> {
  const res = await binanceFetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`, undefined, true);
  if (!res.ok) throw new Error(String(res.status));
  return ((await res.json()) as (string | number)[][]).map((r) => ({ open: +r[0], close: +r[6], px: +r[4], q: +r[7] }));
}

async function loadCoin(coin: Coin, tf: EmaTf) {
  const now = Date.now();
  const all = await klines(meta(coin).binance, tf, HISTORY);
  const closed = all.filter((k) => k.close < now);
  const forming = all.find((k) => k.close >= now);
  if (closed.length < EMA_PERIOD) {
    tooNew[tf].add(coin);
    rows[tf].delete(coin);
    return;
  }
  let ema = 0;
  for (let i = 0; i < EMA_PERIOD; i++) ema += closed[i].px;
  ema /= EMA_PERIOD;
  const hist: Row['hist'] = [];
  for (let i = EMA_PERIOD; i < closed.length; i++) {
    ema = closed[i].px * K + ema * (1 - K);
    if (i >= closed.length - TREND_BARS) hist.push({ px: closed[i].px, ema });
  }
  rows[tf].set(coin, {
    ema,
    forming: closed[closed.length - 1].open + INTERVAL_MS[tf],
    hist,
    vols: closed.slice(-VOL_BARS(tf)).map((k) => k.q),
    liveVol: forming?.q ?? 0,
    prevVol: closed[closed.length - 1].q,
  });
}

/** Fold in candles that closed since we last looked, and take the forming candle's volume. */
async function rollCoin(coin: Coin, tf: EmaTf) {
  const row = rows[tf].get(coin);
  if (!row) return loadCoin(coin, tf);
  const now = Date.now();
  for (const k of await klines(meta(coin).binance, tf, 5)) {
    if (k.close >= now) {
      row.liveVol = k.q;
      continue;
    }
    if (k.open < row.forming) continue;
    if (k.open !== row.forming) return loadCoin(coin, tf); // missed more than these few candles → start over
    row.ema = k.px * K + row.ema * (1 - K);
    row.forming = k.open + INTERVAL_MS[tf];
    row.hist = [...row.hist, { px: k.px, ema: row.ema }].slice(-TREND_BARS);
    row.vols = [...row.vols, k.q].slice(-VOL_BARS(tf));
    row.prevVol = k.q;
    row.liveVol = 0;
  }
}

function universe(): Coin[] {
  const tickers = market.get().tickers;
  return coinsStore
    .get()
    .all.filter((c) => tickers[c] && !NOT_MOVERS.has(c) && meta(c).src === 'binance')
    .sort((a, b) => tickers[b]!.quoteVol24 - tickers[a]!.quoteVol24)
    .slice(0, EMA_COINS);
}

const busy = new Set<EmaTf>();
async function refresh(tf: EmaTf) {
  if (busy.has(tf)) return;
  const now = Date.now();
  // every coin, every pass: live volume needs the forming candle (1 request per coin, cheap)
  const todo = universe().filter((c) => !tooNew[tf].has(c));
  void now;
  if (!todo.length) return;
  busy.add(tf);
  const first = rows[tf].size === 0;
  if (first) emaStore.set({ loading: true, loaded: 0, total: todo.length });
  for (let i = 0; i < todo.length; i += BATCH) {
    const res = await Promise.allSettled(todo.slice(i, i + BATCH).map((c) => rollCoin(c, tf)));
    const ok = res.filter((r) => r.status === 'fulfilled').length;
    emaStore.set((s) => ({ version: s.version + 1, loaded: first ? s.loaded + ok : s.loaded }));
    if (ok === 0) break; // rate-limited or offline — the next pass tries again
  }
  if (first) emaStore.set({ loading: false });
  busy.delete(tf);
}

/** Keep a timeframe loaded and rolling while a view shows it. Returns a stop function. */
export function watchEma(tf: EmaTf): () => void {
  refresh(tf);
  const timer = setInterval(() => refresh(tf), 15_000);
  return () => clearInterval(timer);
}

/** Coins that have a 200 EMA on this timeframe. */
export const emaCoins = (tf: EmaTf): Coin[] => [...rows[tf].keys()];

/**
 * Where a coin stands against its 200 EMA:
 * - approach: same side as a few candles ago, but closer → about to test the EMA
 * - crossed:  on the other side than a few candles ago → just broke through
 * - away:     moving away from it
 */
export type EmaState = 'approach' | 'crossed' | 'away';

/** The live 200 EMA of a coin, how far the price is from it (in %, + = price above) and which way it's heading. */
export function emaGap(coin: Coin, tf: EmaTf, last: number | undefined): { ema: number; pct: number; prevPct: number | null; state: EmaState; rvol: number } | null {
  const r = rows[tf].get(coin);
  if (!r || !last) return null;
  const ema = last * K + r.ema * (1 - K);
  const pct = (last / ema - 1) * 100;
  const h = r.hist[0];
  const prevPct = h ? (h.px / h.ema - 1) * 100 : null;
  const state: EmaState = prevPct == null ? 'away' : Math.sign(prevPct) !== Math.sign(pct) ? 'crossed' : Math.abs(pct) < Math.abs(prevPct) ? 'approach' : 'away';
  // volume vs the average candle: the forming candle projected to a full candle (from 15% in, so
  // the first seconds don't exaggerate), or the candle that just closed — whichever is bigger
  const avg = r.vols.length ? r.vols.reduce((a, b) => a + b, 0) / r.vols.length : 0;
  // the running candle projected to a full one — exactly like the chart's RVOL (volume.ts)
  const elapsed = Math.min(1, Math.max(0.08, (Date.now() - r.forming) / INTERVAL_MS[tf]));
  const rvol = avg > 0 ? r.liveVol / elapsed / avg : 0;
  return { ema, pct, prevPct, state, rvol };
}
