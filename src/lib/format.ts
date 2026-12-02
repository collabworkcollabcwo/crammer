import { meta, unitMult, type Coin } from './symbols';

export function fmtPrice(coin: Coin, v: number | undefined | null): string {
  if (v == null || !isFinite(v)) return '—';
  const a = Math.abs(v);
  const known = meta(coin).priceDecimals;
  // tiny ratios (PEPE/BTC …): significant digits instead of a wall of zeros
  if (known == null && a > 0 && a < 0.001) {
    // 0.00000000005983 rather than 5.983e-11
    const dp = Math.min(20, Math.ceil(-Math.log10(a)) + 3);
    return v.toFixed(dp);
  }
  const d = known ?? (a >= 1000 ? 1 : a >= 10 ? 3 : a >= 0.1 ? 4 : 6);
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

/**
 * The price of ONE coin, for places that show the plain name: Binance quotes 1000PEPE per 1000 PEPE, so
 * next to "PEPE" the price must be divided by 1000 (with the extra decimals that needs).
 */
export function fmtCoinPrice(coin: Coin, v: number | undefined | null): string {
  const mult = unitMult(coin);
  if (mult === 1 || v == null || !isFinite(v)) return fmtPrice(coin, v);
  const d = (meta(coin).priceDecimals ?? 4) + Math.round(Math.log10(mult));
  return (v / mult).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: Math.min(20, d) });
}

export function fmtNum(v: number | undefined | null, d = 2): string {
  if (v == null || !isFinite(v)) return '—';
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

/** $1.23B / $45.6M / $789K */
export function fmtUsd(v: number | undefined | null, d = 1): string {
  if (v == null || !isFinite(v)) return '—';
  const a = Math.abs(v);
  const s = v < 0 ? '-' : '';
  if (a >= 1e12) return `${s}$${(a / 1e12).toFixed(d + 1)}T`;
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(d + 1)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(d)}M`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(d)}K`;
  return `${s}$${a.toFixed(0)}`;
}

export function fmtPct(v: number | undefined | null, d = 2, sign = true): string {
  if (v == null || !isFinite(v)) return '—';
  return `${sign && v > 0 ? '+' : ''}${v.toFixed(d)}%`;
}

const p2 = (n: number) => String(n).padStart(2, '0');

export function fmtTime(ms: number, withSec = true): string {
  const t = new Date(ms);
  return withSec ? `${p2(t.getHours())}:${p2(t.getMinutes())}:${p2(t.getSeconds())}` : `${p2(t.getHours())}:${p2(t.getMinutes())}`;
}

export function fmtDateTime(ms: number): string {
  const t = new Date(ms);
  return `${p2(t.getMonth() + 1)}/${p2(t.getDate())} ${p2(t.getHours())}:${p2(t.getMinutes())}`;
}

export function dirClass(v: number | undefined | null): string {
  if (v == null || !isFinite(v) || v === 0) return 'flat';
  return v > 0 ? 'up' : 'down';
}

export function arrow(v: number | undefined | null): string {
  if (v == null || !isFinite(v) || v === 0) return '■';
  return v > 0 ? '▲' : '▼';
}
