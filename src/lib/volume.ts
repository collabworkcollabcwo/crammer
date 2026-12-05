/**
 * Volume benchmark — "good volume vs bad volume".
 *
 * RVOL (relative volume) = this bar's USD volume ÷ average USD volume of the previous N bars.
 * The current (unfinished) bar is projected to a full bar by elapsed time so it's comparable.
 *
 * Verdicts:
 *   HEAVY       RVOL ≥ 2.0 and flow agrees with price → strong conviction (good)
 *   GOOD        RVOL ≥ 1.3 and flow agrees with price → move is backed by participation (good)
 *   NORMAL      0.7 – 1.3 → nothing special
 *   THIN        RVOL < 0.7 → move on little participation, easy to fade (bad)
 *   ABSORPTION  RVOL ≥ 1.3 but candle barely moved → someone is absorbing the flow (warning)
 *   DIVERGENT   RVOL ≥ 1.3 but aggressive buyers/sellers fight the candle direction (warning)
 */
import type { Candle } from './binance';
import { INTERVAL_MS, type Interval } from './symbols';

export const LOOKBACK: Record<Interval, number> = {
  '1s': 60,
  '15s': 120,
  '1m': 240,
  '3m': 160,
  '5m': 288,
  '15m': 96,
  '30m': 48,
  '1h': 24,
  '2h': 24,
  '4h': 42,
  '6h': 28,
  '8h': 21,
  '12h': 14,
  '1d': 30,
  '3d': 10,
  '1w': 12,
  '1M': 12,
};
export const LOOKBACK_LABEL: Record<Interval, string> = {
  '1s': 'prior 60s',
  '15s': 'prior 30m',
  '1m': 'prior 4h',
  '3m': 'prior 8h',
  '5m': 'prior 24h',
  '15m': 'prior 24h',
  '30m': 'prior 24h',
  '1h': 'prior 24h',
  '2h': 'prior 48h',
  '4h': 'prior 7d',
  '6h': 'prior 7d',
  '8h': 'prior 7d',
  '12h': 'prior 7d',
  '1d': 'prior 30d',
  '3d': 'prior 30d',
  '1w': 'prior 12w',
  '1M': 'prior 12 months',
};

export type Verdict = 'heavy' | 'good' | 'normal' | 'thin' | 'absorb' | 'diverge';
export type Tone = 'good' | 'neutral' | 'warn' | 'bad';

export const VERDICT_INFO: Record<Verdict, { label: string; icon: string; tone: Tone; help: string }> = {
  heavy: { label: 'HEAVY', icon: '✔✔', tone: 'good', help: 'Volume ≥ 2× normal and taker flow agrees with the candle — strong conviction behind the move (▲ buyers / ▼ sellers).' },
  good: { label: 'GOOD', icon: '✔', tone: 'good', help: 'Volume ≥ 1.3× normal and flow agrees — the move is backed by real participation (▲ buyers / ▼ sellers).' },
  normal: { label: 'NORMAL', icon: '–', tone: 'neutral', help: 'Volume within 0.7–1.3× of normal.' },
  thin: { label: 'THIN', icon: '✖', tone: 'bad', help: 'Volume < 0.7× normal — move lacks participation and fades easily.' },
  absorb: { label: 'ABSORPTION', icon: '!', tone: 'warn', help: 'High volume but price barely moved — passive orders are absorbing the flow. Watch for a reversal.' },
  diverge: { label: 'DIVERGENT', icon: '!', tone: 'warn', help: 'High volume but aggressive buyers/sellers are on the opposite side of the candle.' },
};

export interface VolStat {
  time: number;
  rvol: number;
  quoteVolume: number; // projected for partial bars
  rawQuoteVolume: number;
  avgQuoteVolume: number;
  movePct: number;
  takerBuyPct: number; // 0..100, NaN when the exchange doesn't report aggressive buying
  verdict: Verdict;
  partial: boolean;
}

/** Compute RVOL + verdict for every candle that has a full lookback window behind it. */
export function volumeStats(candles: Candle[], interval: Interval, lookback = LOOKBACK[interval]): VolStat[] {
  const out: VolStat[] = [];
  const now = Date.now();
  const span = INTERVAL_MS[interval];
  let volSum = 0;
  let bodySum = 0;
  const body = (c: Candle) => Math.abs(c.close - c.open) / c.open;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    // markets without volume (calculated ones like DXY, some indexes) get no verdict at all
    if (i >= lookback && volSum > 0) {
      const avgVol = volSum / lookback;
      const avgBody = bodySum / lookback;
      const partial = !c.closed;
      const elapsed = partial ? Math.max(0.08, Math.min(1, (now - c.time) / span)) : 1;
      const qv = c.quoteVolume / elapsed;
      const rvol = avgVol > 0 ? qv / avgVol : 0;
      const movePct = ((c.close - c.open) / c.open) * 100;
      const takerBuyPct = c.quoteVolume > 0 && Number.isFinite(c.takerBuyQuote) ? (c.takerBuyQuote / c.quoteVolume) * 100 : c.quoteVolume > 0 ? NaN : 50;
      out.push({
        time: c.time,
        rvol,
        quoteVolume: qv,
        rawQuoteVolume: c.quoteVolume,
        avgQuoteVolume: avgVol,
        movePct,
        takerBuyPct,
        verdict: classify(rvol, movePct, avgBody * 100, takerBuyPct, elapsed),
        partial,
      });
      volSum -= candles[i - lookback].quoteVolume;
      bodySum -= body(candles[i - lookback]);
    }
    // this bar joins the baseline for the bars after it
    volSum += c.quoteVolume;
    bodySum += body(c);
  }
  return out;
}

/** Visual class for a verdict: confirmed volume takes the candle's direction color. */
export type VisualTone = 'up' | 'down' | 'warn' | 'neutral' | 'thin';
export function verdictTone(s: Pick<VolStat, 'verdict' | 'movePct'>): VisualTone {
  const t = VERDICT_INFO[s.verdict].tone;
  if (t === 'good') return s.movePct >= 0 ? 'up' : 'down';
  if (t === 'bad') return 'thin';
  return t;
}

/** Badge text, e.g. "✔✔ HEAVY ▼" */
export function verdictText(s: Pick<VolStat, 'verdict' | 'movePct'>) {
  const v = VERDICT_INFO[s.verdict];
  const dir = v.tone === 'good' ? (s.movePct >= 0 ? ' ▲' : ' ▼') : '';
  return `${v.icon} ${v.label}${dir}`;
}

export function classify(rvol: number, movePct: number, avgBodyPct: number, takerBuyPct: number, elapsed = 1): Verdict {
  if (rvol < 0.7) return 'thin';
  if (rvol >= 1.3) {
    // a candle that's only started hasn't had time to move: judge "barely moved" from halfway on
    if (elapsed >= 0.5 && Math.abs(movePct) < avgBodyPct * 0.35) return 'absorb';
    // unknown taker flow (Bybit / Hyperliquid) can't be checked against the candle
    if (Number.isFinite(takerBuyPct)) {
      const flowUp = takerBuyPct >= 50;
      const priceUp = movePct >= 0;
      if (flowUp !== priceUp && Math.abs(takerBuyPct - 50) > 2) return 'diverge';
    }
    return rvol >= 2 ? 'heavy' : 'good';
  }
  return 'normal';
}
