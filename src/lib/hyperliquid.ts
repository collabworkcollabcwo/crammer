/**
 * Hyperliquid — read-only market data for now.
 * Trading (API wallet, orders, positions) gets added in the next session;
 * keep all Hyperliquid calls in this file so that work has one home.
 */
import { meta, type Coin } from './symbols';

export const HL_INFO = 'https://api.hyperliquid.xyz/info';
export const HL_WS = 'wss://api.hyperliquid.xyz/ws';

export interface HlAsset {
  coin: Coin;
  mark: number;
  mid: number;
  oracle: number;
  prevDay: number;
  chgPct: number;
  funding: number; // hourly, fraction
  oiUsd: number;
  dayVolUsd: number;
  premium: number;
  maxLeverage: number;
}

/** Binance "1000PEPE" is "kPEPE" on Hyperliquid. */
function hlName(coin: Coin) {
  const m = meta(coin).hl;
  return m.startsWith('1000') ? `k${m.slice(4)}` : m;
}

async function info<T>(body: object): Promise<T> {
  const res = await fetch(HL_INFO, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`hyperliquid ${res.status}`);
  return res.json();
}

export async function fetchHlAssets(coins: Coin[]): Promise<HlAsset[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [hl, ctxs] = await info<[{ universe: any[] }, any[]]>({ type: 'metaAndAssetCtxs' });
  const out: HlAsset[] = [];
  for (const coin of coins) {
    const c = { coin, hl: hlName(coin) };
    const idx = hl.universe.findIndex((u) => u.name === c.hl && !u.isDelisted);
    if (idx < 0) continue;
    const x = ctxs[idx];
    const mark = +x.markPx;
    const prevDay = +x.prevDayPx;
    out.push({
      coin: c.coin,
      mark,
      mid: +(x.midPx ?? x.markPx),
      oracle: +x.oraclePx,
      prevDay,
      chgPct: prevDay ? ((mark - prevDay) / prevDay) * 100 : 0,
      funding: +x.funding,
      oiUsd: +x.openInterest * mark,
      dayVolUsd: +x.dayNtlVlm,
      premium: +x.premium,
      maxLeverage: hl.universe[idx].maxLeverage,
    });
  }
  return out;
}
