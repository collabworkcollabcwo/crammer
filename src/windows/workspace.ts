import { createStore } from '../lib/store';
import type { IndSpec } from '../lib/indicators';
import type { Coin, Interval } from '../lib/symbols';

export type WinKind = 'chart' | 'heatmap' | 'liq' | 'vol' | 'watch' | 'hl' | 'help';

export interface WinProps {
  coin?: Coin;
  interval?: Interval;
  tab?: string;
  /** chart indicators; undefined = defaults (EMA 20/50/200) */
  indicators?: IndSpec[];
}

export interface Win {
  id: string;
  kind: WinKind;
  props: WinProps;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  max?: boolean;
}

interface WorkspaceState {
  wins: Win[];
  focused: string | null;
  z: number;
}

const LS_KEY = 'term.workspace.v1';

export const workspace = createStore<WorkspaceState>({ wins: [], focused: null, z: 1 });

/** Workspace pixel size — set by the Workspace component. */
let area = { w: 1400, h: 800 };
let areaKnown = false;
export function setArea(w: number, h: number) {
  const prev = area;
  const had = areaKnown;
  area = { w, h };
  areaKnown = true;
  // the browser window changed size → the whole layout scales with it
  if (had && (prev.w !== w || prev.h !== h)) rescale(prev);
  clampWindows();
}

/**
 * The layout as the user last arranged it, with the workspace size it was arranged for.
 * Scaling always starts from this snapshot (never from an already-scaled layout), so shrinking the
 * browser and growing it back restores the exact arrangement instead of drifting.
 */
let base: { area: { w: number; h: number }; geom: Map<string, { x: number; y: number; w: number; h: number }> } | null = null;
let scaling = false;

/** Scale every window from the workspace size it was laid out for to the current one. */
function rescale(from: { w: number; h: number }) {
  if (from.w < 200 || from.h < 150 || area.w < 200 || area.h < 150) return;
  if (!base) base = { area: from, geom: new Map(workspace.get().wins.map((w) => [w.id, { x: w.x, y: w.y, w: w.w, h: w.h }])) };
  const snap = base;
  const sx = area.w / snap.area.w;
  const sy = area.h / snap.area.h;
  scaling = true;
  workspace.set((st) => ({
    wins: st.wins.map((win) => {
      const g = snap.geom.get(win.id);
      if (!g || win.max) return win;
      const [mw, mh] = MIN[win.kind];
      return { ...win, x: Math.round(g.x * sx), y: Math.round(g.y * sy), w: Math.max(mw, Math.round(g.w * sx)), h: Math.max(mh, Math.round(g.h * sy)) };
    }),
  }));
  scaling = false;
}

/**
 * Keep every window fully on screen. A layout saved on a bigger screen (or a smaller browser window)
 * would otherwise leave parts of windows — like a bottom toolbar — out of reach.
 */
function clampWindows() {
  if (area.w < 200 || area.h < 150) return;
  const { wins } = workspace.get();
  let changed = false;
  const next = wins.map((win) => {
    if (win.max) return win;
    const w = Math.min(win.w, area.w);
    const h = Math.min(win.h, area.h);
    const x = Math.max(0, Math.min(win.x, area.w - w));
    const y = Math.max(0, Math.min(win.y, area.h - h));
    if (w === win.w && h === win.h && x === win.x && y === win.y) return win;
    changed = true;
    return { ...win, x, y, w, h };
  });
  if (changed) {
    scaling = true;
    workspace.set({ wins: next });
    scaling = false;
  }
}
export function getArea() {
  return area;
}

const DEFAULT_SIZE: Record<WinKind, [number, number]> = {
  chart: [760, 480],
  heatmap: [760, 330],
  liq: [460, 420],
  vol: [560, 420],
  watch: [680, 220],
  hl: [620, 380],
  help: [620, 520],
};

const MIN: Record<WinKind, [number, number]> = {
  chart: [360, 240],
  heatmap: [420, 200],
  liq: [320, 220],
  vol: [420, 260],
  watch: [420, 150],
  hl: [420, 240],
  help: [380, 280],
};
export const minSize = (k: WinKind) => MIN[k];

let seq = 0;
const newId = () => `w${Date.now().toString(36)}${(seq++).toString(36)}`;

function save() {
  const { wins } = workspace.get();
  // remember the workspace size too, so the layout can be scaled onto a different screen
  localStorage.setItem(LS_KEY, JSON.stringify({ area, wins }));
}
workspace.subscribe(() => {
  // the user moved / opened / closed something → that becomes the new arrangement to scale from
  if (!scaling) base = null;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 300);
});
let saveTimer: ReturnType<typeof setTimeout> | undefined;

export function openWindow(kind: WinKind, props: WinProps = {}, geom?: Partial<Pick<Win, 'x' | 'y' | 'w' | 'h'>>) {
  const s = workspace.get();
  // singletons: focus instead of duplicating
  if (kind !== 'chart') {
    const existing = s.wins.find((w) => w.kind === kind);
    if (existing) {
      if (props.tab || props.coin) updateWindow(existing.id, { props: { ...existing.props, ...props } });
      focusWindow(existing.id);
      return existing.id;
    }
  } else {
    const same = s.wins.find((w) => w.kind === 'chart' && w.props.coin === props.coin && (!props.interval || w.props.interval === props.interval));
    if (same) {
      focusWindow(same.id);
      return same.id;
    }
  }
  const [dw, dh] = DEFAULT_SIZE[kind];
  const w = Math.min(geom?.w ?? dw, area.w);
  const h = Math.min(geom?.h ?? dh, area.h);
  // cascade from the top-left, stepping 28px per open window
  const n = s.wins.length % 10;
  const x = geom?.x ?? Math.max(0, Math.min(area.w - w, 40 + n * 28));
  const y = geom?.y ?? Math.max(0, Math.min(area.h - h, 20 + n * 28));
  const id = newId();
  const z = s.z + 1;
  workspace.set({ wins: [...s.wins, { id, kind, props, x, y, w, h, z }], focused: id, z });
  return id;
}

export function closeWindow(id: string) {
  workspace.set((s) => {
    const wins = s.wins.filter((w) => w.id !== id);
    const top = wins.reduce<Win | null>((a, b) => (!a || b.z > a.z ? b : a), null);
    return { wins, focused: s.focused === id ? (top?.id ?? null) : s.focused };
  });
}

export function closeAll() {
  workspace.set({ wins: [], focused: null });
}

export function focusWindow(id: string) {
  workspace.set((s) => {
    if (s.focused === id && s.wins.find((w) => w.id === id)?.z === s.z) return {};
    const z = s.z + 1;
    return { focused: id, z, wins: s.wins.map((w) => (w.id === id ? { ...w, z } : w)) };
  });
}

export function updateWindow(id: string, patch: Partial<Omit<Win, 'id'>>) {
  workspace.set((s) => ({ wins: s.wins.map((w) => (w.id === id ? { ...w, ...patch } : w)) }));
}

export function setWinProps(id: string, props: WinProps) {
  workspace.set((s) => ({ wins: s.wins.map((w) => (w.id === id ? { ...w, props: { ...w.props, ...props } } : w)) }));
}

/**
 * Show a coin: retarget the current chart (focused, else most recent) instead of
 * opening another window. newWindow (shift-click / "SOL NEW") opens a separate chart.
 */
export function showChart(coin: Coin, interval?: Interval, newWindow = false) {
  const target = newWindow ? undefined : activeChart();
  if (!target) {
    return openWindow('chart', { coin, interval: interval ?? '1h' });
  }
  setWinProps(target.id, interval ? { coin, interval } : { coin });
  focusWindow(target.id);
  return target.id;
}

/** The focused chart, or else the most recently focused chart. */
export function activeChart(coin?: Coin): Win | undefined {
  const s = workspace.get();
  const charts = s.wins.filter((w) => w.kind === 'chart' && (!coin || w.props.coin === coin));
  return charts.find((w) => w.id === s.focused) ?? charts.sort((a, b) => b.z - a.z)[0];
}

export function focusedWindow(): Win | undefined {
  const s = workspace.get();
  return s.wins.find((w) => w.id === s.focused);
}

/** Arrange every window in an even grid. */
export function tileWindows() {
  const { wins } = workspace.get();
  const n = wins.length;
  if (!n) return;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const gap = 4;
  const cw = Math.floor((area.w - gap * (cols + 1)) / cols);
  const ch = Math.floor((area.h - gap * (rows + 1)) / rows);
  const sorted = [...wins].sort((a, b) => a.y - b.y || a.x - b.x);
  workspace.set({
    wins: sorted.map((w, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      // last row stretches to fill
      const inRow = r === rows - 1 ? n - cols * (rows - 1) : cols;
      const rw = Math.floor((area.w - gap * (inRow + 1)) / inRow);
      return { ...w, max: false, x: gap + c * ((r === rows - 1 ? rw : cw) + gap), y: gap + r * (ch + gap), w: r === rows - 1 ? rw : cw, h: ch };
    }),
  });
}

/** The default trading layout. */
export function resetLayout() {
  const { w: W, h: H } = area;
  const g = 4;
  const lw = Math.round(W * 0.6);
  const rw = W - lw - g * 3;
  const topH = Math.round(H * 0.62);
  const botH = H - topH - g * 3;
  const watchH = Math.min(210, Math.round(topH * 0.4));
  closeAll();
  workspace.set({ z: 1 });
  openWindow('chart', { coin: 'BTC', interval: '1h' }, { x: g, y: g, w: lw, h: topH });
  openWindow('watch', {}, { x: lw + g * 2, y: g, w: rw, h: watchH });
  openWindow('liq', {}, { x: lw + g * 2, y: watchH + g * 2, w: rw, h: topH - watchH - g });
  openWindow('heatmap', { tab: 'gainers' }, { x: g, y: topH + g * 2, w: lw, h: botH });
  openWindow('vol', {}, { x: lw + g * 2, y: topH + g * 2, w: rw, h: botH });
}

/** Restore the saved layout, or build the default one. */
export function restoreWorkspace() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    // older saves were a bare list of windows
    const wins: Win[] = Array.isArray(parsed) ? parsed : (parsed.wins ?? []);
    const savedArea: { w: number; h: number } | null = Array.isArray(parsed) ? null : (parsed.area ?? null);
    if (wins.length) {
      const z = Math.max(...wins.map((w) => w.z));
      const top = wins.find((w) => w.z === z);
      workspace.set({ wins, z, focused: top?.id ?? null });
      if (savedArea) rescale(savedArea);
      clampWindows();
      return;
    }
  } catch {
    /* fall through */
  }
  resetLayout();
}
