import { createStore } from '../lib/store';

export type FullMapMode = 'crypto' | 'stocks';

/** The whole screen as one heatmap (top bar: Crypto map / Stock map). null = the normal screen. */
export const fullMap = createStore<{ mode: FullMapMode | null }>({ mode: null });
export const toggleFullMap = (mode: FullMapMode) => fullMap.set((s) => ({ mode: s.mode === mode ? null : mode }));
/** back to the normal screen — whatever was asked for next must not open hidden behind the map */
export const closeFullMap = () => fullMap.get().mode && fullMap.set({ mode: null });
