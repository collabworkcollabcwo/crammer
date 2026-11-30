/**
 * "Liquidations on chart" settings, shared between the Liquidations window (controls)
 * and every chart (drawing). Saved in localStorage.
 */
import { createStore, useStore } from './store';

export interface LiqOverlayState {
  /** draw every liquidation ≥ minUsd on the charts */
  showAll: boolean;
  minUsd: number;
  /** individually picked liquidation ids — drawn even when showAll is off */
  pinned: string[];
}

export const LIQ_LINE_SIZES = [100_000, 250_000, 500_000, 1_000_000];
/** "all" mode draws at most this many (the biggest) per chart */
export const LIQ_LINES_ALL_MAX = 30;
/** only liquidations this big can be put on a chart */
export const LIQ_LINE_MIN = LIQ_LINE_SIZES[0];

const LS_KEY = 'term.liqoverlay.v1';
const DEFAULTS: LiqOverlayState = { showAll: false, minUsd: LIQ_LINE_MIN, pinned: [] };

function load(): LiqOverlayState {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) ?? '{}');
    return { showAll: !!raw.showAll, minUsd: LIQ_LINE_SIZES.includes(raw.minUsd) ? raw.minUsd : DEFAULTS.minUsd, pinned: Array.isArray(raw.pinned) ? raw.pinned : [] };
  } catch {
    return DEFAULTS;
  }
}

export const liqOverlay = createStore<LiqOverlayState>(load());
liqOverlay.subscribe(() => localStorage.setItem(LS_KEY, JSON.stringify(liqOverlay.get())));

export const useLiqOverlay = () => useStore(liqOverlay, (s) => s);

export function togglePin(id: string) {
  liqOverlay.set((s) => ({ pinned: s.pinned.includes(id) ? s.pinned.filter((x) => x !== id) : [...s.pinned, id].slice(-60) }));
}
