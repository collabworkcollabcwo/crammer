/**
 * Chart indicators: math, a search parser ("200 ema", "rsi", "sma50", "bollinger") and display metadata.
 */
import type { Candle } from './binance';

export type IndType = 'ema' | 'sma' | 'wma' | 'rsi' | 'bb' | 'macd' | 'vwap';

export interface IndSpec {
  id: string;
  type: IndType;
  period: number; // main length (BB 20, MACD fast 12, VWAP unused)
  color: string;
}

interface IndDef {
  name: string;
  full: string;
  keywords: string[];
  defaultPeriod: number;
  /** quick picks shown when searching without a number */
  presets: number[];
  /** drawn in its own pane under the price chart */
  pane: boolean;
  hasPeriod: boolean;
}

export const IND_DEFS: Record<IndType, IndDef> = {
  ema: { name: 'EMA', full: 'Exponential moving average', keywords: ['ema', 'exponential moving average', 'exponential', 'moving average'], defaultPeriod: 20, presets: [9, 20, 50, 100, 200], pane: false, hasPeriod: true },
  sma: { name: 'SMA', full: 'Simple moving average', keywords: ['sma', 'ma', 'simple moving average', 'simple', 'moving average'], defaultPeriod: 50, presets: [20, 50, 100, 200], pane: false, hasPeriod: true },
  wma: { name: 'WMA', full: 'Weighted moving average', keywords: ['wma', 'weighted moving average', 'weighted'], defaultPeriod: 20, presets: [20, 50], pane: false, hasPeriod: true },
  bb: { name: 'BB', full: 'Bollinger Bands (2σ)', keywords: ['bb', 'bollinger', 'bollinger bands', 'bands'], defaultPeriod: 20, presets: [20], pane: false, hasPeriod: true },
  vwap: { name: 'VWAP', full: 'Volume weighted average price (resets daily; weekly on 1D, monthly on 1W)', keywords: ['vwap', 'volume weighted average price', 'volume weighted'], defaultPeriod: 0, presets: [0], pane: false, hasPeriod: false },
  // RSI is offered as one thing, "RSI": the standard 14-period setting that everyone means by the name
  rsi: { name: 'RSI', full: 'Relative strength index (standard)', keywords: ['rsi', 'relative strength index', 'relative strength'], defaultPeriod: 14, presets: [14], pane: true, hasPeriod: false },
  macd: { name: 'MACD', full: 'MACD (12, 26, 9)', keywords: ['macd', 'moving average convergence divergence'], defaultPeriod: 12, presets: [12], pane: true, hasPeriod: false },
};

export const IND_ORDER: IndType[] = ['ema', 'sma', 'rsi', 'bb', 'vwap', 'macd', 'wma'];

export const PALETTE = ['#4ea1ff', '#c792ea', '#e5c07b', '#56d4dd', '#ff7ab6', '#a3e635', '#f97316', '#94a3b8'];

export function indLabel(s: Pick<IndSpec, 'type' | 'period'>) {
  const d = IND_DEFS[s.type];
  if (s.type === 'macd') return 'MACD 12 26 9';
  if (s.type === 'bb') return `BB ${s.period} 2`;
  return d.hasPeriod ? `${d.name} ${s.period}` : d.name;
}

let seq = 0;
export function makeSpec(type: IndType, period: number, existing: IndSpec[]): IndSpec {
  const used = new Set(existing.map((e) => e.color));
  const color = PALETTE.find((c) => !used.has(c)) ?? PALETTE[existing.length % PALETTE.length];
  return { id: `i${Date.now().toString(36)}${seq++}`, type, period: IND_DEFS[type].hasPeriod ? period : IND_DEFS[type].defaultPeriod, color };
}

/** Saved layouts may hold indicator types that were since removed — ignore those. */
export const knownSpecs = (list: IndSpec[]) => list.filter((x) => x.type in IND_DEFS);

const LS_DEFAULTS = 'term.ind.defaults.v1';

/** Indicators a new chart opens with: the set the user saved, else EMA 20 / 50 / 200. */
export const DEFAULT_INDICATORS = (): IndSpec[] => {
  try {
    const saved = JSON.parse(localStorage.getItem(LS_DEFAULTS) ?? 'null');
    if (Array.isArray(saved)) {
      const out: IndSpec[] = [];
      for (const x of saved) if (x && x.type in IND_DEFS) out.push({ ...makeSpec(x.type, +x.period || IND_DEFS[x.type as IndType].defaultPeriod, out), color: typeof x.color === 'string' ? x.color : makeSpec(x.type, 1, out).color });
      return out;
    }
  } catch {
    /* fall back to the built-in set */
  }
  const out: IndSpec[] = [];
  for (const p of [20, 50, 200]) out.push(makeSpec('ema', p, out));
  return out;
};

/** Make this set (types, lengths, colours) what every new chart opens with. An empty list = no indicators. */
export function saveDefaultIndicators(specs: IndSpec[]) {
  localStorage.setItem(LS_DEFAULTS, JSON.stringify(specs.map(({ type, period, color }) => ({ type, period, color }))));
}
export function resetDefaultIndicators() {
  localStorage.removeItem(LS_DEFAULTS);
}

export interface IndSuggestion {
  type: IndType;
  period: number;
  label: string;
  desc: string;
}

/**
 * "200ema", "ema 200", "50 sma", "simple moving average 100", "rsi", "bollinger" → suggestions.
 * Returns [] when the text doesn't mention an indicator.
 */
export function searchIndicators(query: string): IndSuggestion[] {
  const q = query.toLowerCase().trim();
  if (!q) return IND_ORDER.map((t) => sugg(t, IND_DEFS[t].defaultPeriod));
  const num = q.match(/\d+/)?.[0];
  const period = num ? Math.max(1, Math.min(1000, parseInt(num, 10))) : null;
  const words = q.replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim();
  const out: IndSuggestion[] = [];
  for (const t of IND_ORDER) {
    const d = IND_DEFS[t];
    const hit = !words || d.keywords.some((k) => k === words || k.startsWith(words) || (words.length >= 3 && k.includes(words)));
    if (!hit) continue;
    if (period && d.hasPeriod) out.push(sugg(t, period));
    else if (!words) continue; // a bare number only matters with a name
    else d.presets.forEach((p) => out.push(sugg(t, p)));
  }
  // exact acronym first ("ma" → SMA before EMA)
  return out.sort((a, b) => Number(IND_DEFS[b.type].keywords[0] === words) - Number(IND_DEFS[a.type].keywords[0] === words)).slice(0, 10);
}

function sugg(type: IndType, period: number): IndSuggestion {
  return { type, period, label: indLabel({ type, period }), desc: IND_DEFS[type].full };
}

/** True if the text names an indicator (used by the command line). */
export function looksLikeIndicator(text: string) {
  const words = text.toLowerCase().replace(/\d+/g, ' ').trim().split(/\s+/);
  return words.some((w) => IND_ORDER.some((t) => IND_DEFS[t].keywords[0] === w || (t === 'bb' && w === 'bollinger')));
}

/* ---------------- math ---------------- */

type Series = (number | null)[];

export function sma(v: number[], n: number): Series {
  const out: Series = [];
  let sum = 0;
  for (let i = 0; i < v.length; i++) {
    sum += v[i];
    if (i >= n) sum -= v[i - n];
    out.push(i >= n - 1 ? sum / n : null);
  }
  return out;
}

export function ema(v: number[], n: number): Series {
  const k = 2 / (n + 1);
  const out: Series = [];
  let prev = 0;
  let sum = 0;
  for (let i = 0; i < v.length; i++) {
    if (i < n - 1) {
      sum += v[i];
      out.push(null);
    } else if (i === n - 1) {
      prev = (sum + v[i]) / n;
      out.push(prev);
    } else {
      prev = v[i] * k + prev * (1 - k);
      out.push(prev);
    }
  }
  return out;
}

function emaOfSeries(v: Series, n: number): Series {
  const start = v.findIndex((x) => x != null);
  if (start < 0) return v.map(() => null);
  const tail = ema(v.slice(start) as number[], n);
  return [...Array(start).fill(null), ...tail];
}

export function wma(v: number[], n: number): Series {
  const denom = (n * (n + 1)) / 2;
  return v.map((_, i) => {
    if (i < n - 1) return null;
    let s = 0;
    for (let j = 0; j < n; j++) s += v[i - j] * (n - j);
    return s / denom;
  });
}

export function rsi(v: number[], n: number): Series {
  const out: Series = [null];
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < v.length; i++) {
    const ch = v[i] - v[i - 1];
    const g = Math.max(0, ch);
    const l = Math.max(0, -ch);
    if (i <= n) {
      gain += g;
      loss += l;
      if (i < n) {
        out.push(null);
        continue;
      }
      gain /= n;
      loss /= n;
    } else {
      gain = (gain * (n - 1) + g) / n;
      loss = (loss * (n - 1) + l) / n;
    }
    out.push(loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
  }
  return out;
}

export function bollinger(v: number[], n: number, k = 2) {
  const mid = sma(v, n);
  const upper: Series = [];
  const lower: Series = [];
  for (let i = 0; i < v.length; i++) {
    const m = mid[i];
    if (m == null) {
      upper.push(null);
      lower.push(null);
      continue;
    }
    let ss = 0;
    for (let j = i - n + 1; j <= i; j++) ss += (v[j] - m) ** 2;
    const sd = Math.sqrt(ss / n);
    upper.push(m + k * sd);
    lower.push(m - k * sd);
  }
  return { mid, upper, lower };
}

export function macd(v: number[], fast = 12, slow = 26, signal = 9) {
  const f = ema(v, fast);
  const s = ema(v, slow);
  const line: Series = v.map((_, i) => (f[i] != null && s[i] != null ? f[i]! - s[i]! : null));
  const sig = emaOfSeries(line, signal);
  const hist: Series = line.map((x, i) => (x != null && sig[i] != null ? x - sig[i]! : null));
  return { line, sig, hist };
}

/** VWAP anchored to each UTC day (or the whole range on daily+ candles). */
/** which VWAP period a candle belongs to: the UTC day on intraday charts, the week (from Monday) on daily
 *  candles, the month on weekly candles — like TradingView's anchors */
function vwapAnchor(t: number, stepMs: number): number {
  if (stepMs < 86_400_000) return Math.floor(t / 86_400_000);
  if (stepMs < 7 * 86_400_000) return Math.floor((Math.floor(t / 86_400_000) + 3) / 7); // day 0 was a Thursday
  const d = new Date(t);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}

/**
 * Volume-weighted average price: typical price (high + low + close) / 3 weighted by volume, restarting at
 * every period. Nothing is drawn for a period the loaded candles don't cover from its start (it would
 * be a different number), and nothing on 1-second candles (a whole day can't be loaded).
 */
export function vwap(cs: Candle[]): Series {
  if (cs.length < 2) return cs.map(() => null);
  const step = cs[1].time - cs[0].time;
  if (step < 60_000) return cs.map(() => null);
  const out: Series = [];
  let pv = 0;
  let vol = 0;
  let cur: number | null = null;
  // the first period counts only if the loaded candles begin exactly at its start
  let whole = vwapAnchor(cs[0].time - step, step) !== vwapAnchor(cs[0].time, step);
  for (const c of cs) {
    const a = vwapAnchor(c.time, step);
    if (a !== cur) {
      if (cur !== null) whole = true;
      cur = a;
      pv = 0;
      vol = 0;
    }
    const tp = (c.high + c.low + c.close) / 3;
    pv += tp * c.volume;
    vol += c.volume;
    out.push(whole && vol > 0 ? pv / vol : null);
  }
  return out;
}

/** Output lines for an indicator; each line is aligned to the candles. */
export function computeIndicator(spec: IndSpec, cs: Candle[]): { lines: Series[]; hist?: Series } {
  const closes = cs.map((c) => c.close);
  switch (spec.type) {
    case 'ema':
      return { lines: [ema(closes, spec.period)] };
    case 'sma':
      return { lines: [sma(closes, spec.period)] };
    case 'wma':
      return { lines: [wma(closes, spec.period)] };
    case 'rsi':
      // always the standard 14, even on a chart saved back when other lengths were offered
      return { lines: [rsi(closes, IND_DEFS.rsi.defaultPeriod)] };
    case 'bb': {
      const b = bollinger(closes, spec.period);
      return { lines: [b.mid, b.upper, b.lower] };
    }
    case 'macd': {
      const m = macd(closes);
      return { lines: [m.line, m.sig], hist: m.hist };
    }
    case 'vwap':
      return { lines: [vwap(cs)] };
  }
}
