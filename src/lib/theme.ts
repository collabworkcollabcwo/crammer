export const UP = '#16c784';
export const DOWN = '#ea3943';
export const ACCENT = '#ffa028';
export const BG = '#0b0d10';
export const GRID = '#151a21';
export const BORDER = '#232a33';
export const TEXT = '#c9d1dc';
export const MUTED = '#7d8796';
export const EMA_COLORS = { 20: '#4ea1ff', 50: '#c792ea', 200: '#e5c07b' } as const;
export const MONO = '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace';

/** rgba() from a #rrggbb hex */
export function alpha(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** Local-time chart timestamps (lightweight-charts renders UTC). */
export function toChartTime(ms: number) {
  return Math.floor((ms - new Date(ms).getTimezoneOffset() * 60_000) / 1000);
}
