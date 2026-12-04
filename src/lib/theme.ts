export const UP = '#16c784';
export const DOWN = '#ea3943';
export const ACCENT = '#ffa028';
export const BG = '#0c0e12';
export const GRID = '#12151b';
export const BORDER = '#1c2129';
export const TEXT = '#c6ccd6';
export const MUTED = '#808a98';
export const EMA_COLORS = { 20: '#4ea1ff', 50: '#c792ea', 200: '#e5c07b' } as const;
export const MONO = '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace';

/** rgba() from a #rrggbb hex */
export function alpha(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/**
 * Local-time chart timestamps (lightweight-charts renders UTC).
 * The shift is one fixed number for the whole session. Following each timestamp's own daylight-saving
 * rule looks more exact, but at the autumn clock change it maps two candles onto the same hour (or
 * makes time run backwards on short timeframes) and the chart library rejects that data — the chart
 * then stops updating. The only cost: candles from before the last clock change read one hour off on the axis.
 */
const TZ_SHIFT_MS = -new Date().getTimezoneOffset() * 60_000;
export function toChartTime(ms: number) {
  return Math.floor((ms + TZ_SHIFT_MS) / 1000);
}
