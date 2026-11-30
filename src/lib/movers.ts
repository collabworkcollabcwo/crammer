/** Live top gainers / losers / biggest coins, from the all-market ticker stream. */
import type { Ticker } from './market';
import { marketCap } from './mcap';
import type { Coin } from './symbols';

/** Stablecoins and index products — never interesting as movers. */
export const NOT_MOVERS = new Set(['USDC', 'FDUSD', 'TUSD', 'USDP', 'BTCDOM', 'DEFI', 'USDE', 'XUSD', 'BFUSD']);
/** Ignore illiquid coins: a +80% move on $200K of volume isn't tradable. */
export const MOVER_MIN_VOL = 3_000_000;

export type MoverKind = 'gainers' | 'losers' | 'mcap' | 'volume';

export function topMovers(
  kind: MoverKind,
  tickers: Partial<Record<Coin, Ticker>>,
  crypto: Coin[],
  supply: Record<string, number>,
  n: number,
  skip: Coin[] = [],
  /** % change to rank gainers/losers by (defaults to the 24h change); null = not known yet */
  pctOf: (c: Coin) => number | null = (c) => tickers[c]?.chgPct ?? null,
): Coin[] {
  const skipSet = new Set(skip);
  const pool = crypto.filter((c) => {
    const t = tickers[c];
    return t && !skipSet.has(c) && !NOT_MOVERS.has(c) && t.quoteVol24 >= MOVER_MIN_VOL;
  });
  const score = (c: Coin): number => {
    const t = tickers[c]!;
    if (kind === 'gainers') return pctOf(c) ?? -Infinity;
    if (kind === 'losers') return -(pctOf(c) ?? Infinity);
    if (kind === 'volume') return t.quoteVol24;
    return marketCap(supply, c, t.last) ?? 0;
  };
  const list = kind === 'gainers' ? pool.filter((c) => (pctOf(c) ?? 0) > 0) : kind === 'losers' ? pool.filter((c) => (pctOf(c) ?? 0) < 0) : kind === 'mcap' ? pool.filter((c) => score(c) > 0) : pool;
  return list.sort((a, b) => score(b) - score(a)).slice(0, n);
}
