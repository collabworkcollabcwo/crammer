/**
 * "Near the 200 EMA" scanner: for the most traded coins, how far the live price is from the
 * 200-period EMA of a chart timeframe (1H / 2H / 4H / 1D).
 *
 * The EMA is computed the same way the chart computes it (SMA of the first 200 closes as the seed,
 * then the usual recurrence) from 1000 candles, so the number matches the "EMA 200" label on the
 * chart. Only closed candles are stored; the forming candle is folded in live from the ticker
 * price, which is why the distance moves every second without re-downloading anything.
 * When a candle closes, each coin is rolled forward from its last few candles.
 */
import { market } from './market';
import { NOT_MOVERS } from './movers';
import { createStore, useStore } from './store';
import { coinsStore, INTERVAL_MS, meta, type Coin } from './symbols';

export type EmaTf = '1h' | '2h' | '4h' | '1d';
export const EMA_TFS: EmaTf[] = ['1h', '2h', '4h', '1d'];
export const EMA_TF_LABEL: Record<EmaTf, string> = { '1h': '1H', '2h': '2H', '4h': '4H', '1d': '24H' };
export const EMA_PERIOD = 200;
/** how many coins are scanned: the most traded ones */
export const EMA_COINS = 100;

const K = 2 / (EMA_PERIOD + 1);
const HISTORY = 1000;
const BATCH = 20;

interface Row {
  /** EMA at the last closed candle */
  ema: number;
  /** open time of the candle that is forming now */
  forming: number;
}
const rows: Record<EmaTf, Map<Coin, Row>> = { '1h': new Map(), '2h': new Map(), '4h': new Map(), '1d': new Map() };
/** coins without 200 closed candles on a timeframe yet (new listings) — not asked again this session */
const tooNew: Record<EmaTf, Set<Coin>> = { '1h': new Set(), '2h': new Set(), '4h': new Set(), '1d': new Set() };

export const emaStore = createStore({ version: 0, loading: false, loaded: 0, total: 0 });
export const useEmaProgress = () => useStore(emaStore, (s) => s);

interface K1 {
  open: number; // open time
  close: number; // close time
  px: number; // close price
}
async function klines(symbol: string, tf: EmaTf, limit: number): Promise<K1[]> {
  const res = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`);
  if (!res.ok) throw new Error(String(res.status));
  return ((await res.json()) as (string | number)[][]).map((r) => ({ open: +r[0], close: +r[6], px: +r[4] }));
}

async function loadCoin(coin: Coin, tf: EmaTf) {
  const now = Date.now();
  const closed = (await klines(meta(coin).binance, tf, HISTORY)).filter((k) => k.close < now);
  if (closed.length < EMA_PERIOD) {
    tooNew[tf].add(coin);
    rows[tf].delete(coin);
    return;
  }
  let ema = 0;
  for (let i = 0; i < EMA_PERIOD; i++) ema += closed[i].px;
  ema /= EMA_PERIOD;
  for (let i = EMA_PERIOD; i < closed.length; i++) ema = closed[i].px * K + ema * (1 - K);
  rows[tf].set(coin, { ema, forming: closed[closed.length - 1].open + INTERVAL_MS[tf] });
}

/** A candle closed since we last looked: fold it into the stored EMA. */
async function rollCoin(coin: Coin, tf: EmaTf) {
  const row = rows[tf].get(coin);
  if (!row) return loadCoin(coin, tf);
  const now = Date.now();
  for (const k of await klines(meta(coin).binance, tf, 5)) {
    if (k.open < row.forming || k.close >= now) continue;
    if (k.open !== row.forming) return loadCoin(coin, tf); // missed more than these few candles → start over
    row.ema = k.px * K + row.ema * (1 - K);
    row.forming = k.open + INTERVAL_MS[tf];
  }
}

function universe(): Coin[] {
  const tickers = market.get().tickers;
  return coinsStore
    .get()
    .all.filter((c) => tickers[c] && !NOT_MOVERS.has(c))
    .sort((a, b) => tickers[b]!.quoteVol24 - tickers[a]!.quoteVol24)
    .slice(0, EMA_COINS);
}

const busy = new Set<EmaTf>();
async function refresh(tf: EmaTf) {
  if (busy.has(tf)) return;
  const now = Date.now();
  const todo = universe().filter((c) => {
    if (tooNew[tf].has(c)) return false;
    const r = rows[tf].get(c);
    return !r || now >= r.forming + INTERVAL_MS[tf] + 3000; // nothing yet, or its forming candle has closed
  });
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

/** The live 200 EMA of a coin and how far the price is from it (in %, + = price above). */
export function emaGap(coin: Coin, tf: EmaTf, last: number | undefined): { ema: number; pct: number } | null {
  const r = rows[tf].get(coin);
  if (!r || !last) return null;
  const ema = last * K + r.ema * (1 - K);
  return { ema, pct: (last / ema - 1) * 100 };
}
