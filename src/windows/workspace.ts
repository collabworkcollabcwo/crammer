import { createStore } from '../lib/store';
import type { IndSpec } from '../lib/indicators';
import type { Coin, Interval } from '../lib/symbols';

export type WinKind = 'chart' | 'heatmap' | 'liq' | 'liqmap' | 'vol' | 'watch' | 'hl' | 'paper' | 'help';

export interface WinProps {
  coin?: Coin;
  interval?: Interval;
  /** chart: candles, Heikin Ashi, line… (lib/chartStyle.ts); candles when not set */
  chartType?: string;
  tab?: string;
  /** chart indicators; undefined = defaults (EMA 20/50/200) */
  indicators?: IndSpec[];
  /** bumped by "reset this window" so a chart re-centres even when nothing else changed */
  resetKey?: number;
  /** chart drawings per coin, as saved by the drawing library (JSON) */
  drawings?: Record<string, string>;
  /** drawings hidden on this chart */
  drawHidden?: boolean;
  /** About panel beside the chart (opened with its button) */
  about?: boolean;
  /** stock charts: premarket / after-hours shaded (the "Sessions" button) */
  sessions?: boolean;
}

export const KIND_LABEL: Record<WinKind, string> = { chart: 'Chart', heatmap: 'Heatmap', vol: 'Volume benchmark', liq: 'Liquidations', liqmap: 'Liq heatmap', watch: 'Watchlist', hl: 'Hyperliquid', paper: 'Paper trading', help: 'Help' };
export const KINDS = Object.keys(KIND_LABEL) as WinKind[];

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
  /** minimized into the top bar (dragged onto it, or its – button); clicking it there brings it back */
  min?: boolean;
  /** how the window was before "reset this window" — pressing reset again brings this back */
  stash?: { x: number; y: number; w: number; h: number; max?: boolean; props: WinProps };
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
      // Shrinking goes below a window's usual smallest size (that limit is for resizing by hand): holding
      // a window at it while its neighbours keep shrinking would push it on top of them.
      return { ...win, x: Math.round(g.x * sx), y: Math.round(g.y * sy), w: Math.max(SCALE_FLOOR[0], Math.round(g.w * sx)), h: Math.max(SCALE_FLOOR[1], Math.round(g.h * sy)) };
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
  liqmap: [940, 540],
  vol: [560, 420],
  watch: [680, 220],
  hl: [620, 380],
  paper: [1100, 430],
  help: [620, 520],
};

const MIN: Record<WinKind, [number, number]> = {
  chart: [360, 240],
  heatmap: [420, 200],
  liq: [320, 220],
  liqmap: [480, 300],
  vol: [420, 260],
  watch: [420, 150],
  hl: [420, 240],
  paper: [340, 260],
  help: [380, 280],
};
export const minSize = (k: WinKind) => MIN[k];
/** the smallest a window gets when the whole layout shrinks with the browser window */
const SCALE_FLOOR: [number, number] = [150, 84];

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
  record();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 300);
});
let saveTimer: ReturnType<typeof setTimeout> | undefined;

/* ---------------- undo / redo ---------------- */

/**
 * Every change the user makes to the windows (move, resize, open, close, another coin or timeframe,
 * an indicator…) is one step that Ctrl+Z takes back. Bringing a window to the front is not a step,
 * and neither is the layout following the browser's size.
 */
const HISTORY_MAX = 100;
let undoStack: Win[][] = [];
let redoStack: Win[][] = [];
/** > 0 while changes must not become undo steps (undo itself, or inside one grouped action) */
let quiet = 0;
const keyOf = (wins: Win[]) => JSON.stringify(wins.map((w) => ({ ...w, z: 0 })));
let seen: { wins: Win[]; key: string } = { wins: [], key: keyOf([]) };
export const history = createStore({ undo: 0, redo: 0 });
const publishHistory = () => {
  const h = history.get();
  if (h.undo !== undoStack.length || h.redo !== redoStack.length) history.set({ undo: undoStack.length, redo: redoStack.length });
};

function record() {
  const cur = workspace.get().wins;
  if (cur === seen.wins) return;
  const key = keyOf(cur);
  if (key !== seen.key && !quiet && !scaling) {
    undoStack.push(seen.wins);
    if (undoStack.length > HISTORY_MAX) undoStack.shift();
    redoStack = [];
    publishHistory();
  }
  seen = { wins: cur, key };
}

/** Several changes that should undo as one (e.g. the default layout). */
function grouped(fn: () => void) {
  const before = seen;
  quiet++;
  try {
    fn();
  } finally {
    quiet--;
  }
  if (seen.key !== before.key) {
    undoStack.push(before.wins);
    if (undoStack.length > HISTORY_MAX) undoStack.shift();
    redoStack = [];
    publishHistory();
  }
}

function travel(from: Win[][], to: Win[][]): boolean {
  const target = from.pop();
  if (!target) return false;
  const s = workspace.get();
  to.push(s.wins);
  quiet++;
  const top = target.reduce<Win | null>((a, b) => (!a || b.z > a.z ? b : a), null);
  workspace.set({ wins: target, z: Math.max(s.z, ...target.map((w) => w.z)), focused: target.some((w) => w.id === s.focused) ? s.focused : (top?.id ?? null) });
  quiet--;
  clampWindows(); // the step may have been taken on a bigger screen
  publishHistory();
  return true;
}
export const undo = () => travel(undoStack, redoStack);
export const redo = () => travel(redoStack, undoStack);

export function openWindow(kind: WinKind, props: WinProps = {}, geom?: Partial<Pick<Win, 'x' | 'y' | 'w' | 'h'>>, alwaysNew = false) {
  const s = workspace.get();
  // commands and buttons focus the window that is already there; duplicating, pasting and
  // "open in a new chart" ask for another one on purpose
  if (alwaysNew) {
    /* fall through to creating it */
  } else if (kind !== 'chart') {
    const existing = s.wins.find((w) => w.kind === kind);
    if (existing) {
      if (props.tab || props.coin) updateWindow(existing.id, { props: { ...existing.props, ...props } });
      focusWindow(existing.id);
      flashWindow(existing.id);
      return existing.id;
    }
  } else {
    const same = s.wins.find((w) => w.kind === 'chart' && w.props.coin === props.coin && (!props.interval || w.props.interval === props.interval));
    if (same) {
      focusWindow(same.id);
      return same.id;
    }
  }
  // paper trading opens along the bottom, under the chart, where a trading panel belongs (it stays wherever it is moved to)
  if (kind === 'paper' && !geom) geom = defaultGeom(kind);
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

/* ---------------- copy / paste, change type, reset one window ---------------- */

let clip: { kind: WinKind; props: WinProps; w: number; h: number } | null = null;
export const hasClip = () => clip !== null;

export function copyWindow(id: string): Win | undefined {
  const win = workspace.get().wins.find((w) => w.id === id);
  if (win) clip = { kind: win.kind, props: structuredClone(win.props), w: win.w, h: win.h };
  return win;
}
export function cutWindow(id: string) {
  const win = copyWindow(id);
  if (win) closeWindow(id);
  return win;
}
/** A copy of the copied window, placed a step down-right of where the original is (or at `at`). */
export function pasteWindow(at?: { x: number; y: number }) {
  if (!clip) return undefined;
  const { wins, focused } = workspace.get();
  const near = wins.find((w) => w.id === focused);
  const w = Math.min(clip.w, area.w);
  const h = Math.min(clip.h, area.h);
  const x = at ? at.x : near ? near.x + 28 : undefined;
  const y = at ? at.y : near ? near.y + 28 : undefined;
  return openWindow(clip.kind, structuredClone(clip.props), { w, h, x: x == null ? undefined : Math.max(0, Math.min(area.w - w, x)), y: y == null ? undefined : Math.max(0, Math.min(area.h - h, y)) }, true);
}
export function duplicateWindow(id: string) {
  const keep = clip;
  const win = copyWindow(id);
  if (win) {
    focusWindow(id);
    grouped(() => pasteWindow());
  }
  clip = keep; // duplicating doesn't overwrite what the user copied
}

/** What a window shows when it is first opened. */
function defaultProps(kind: WinKind, coin?: Coin): WinProps {
  if (kind === 'chart') return { coin: coin ?? 'BTC', interval: '1h' };
  if (kind === 'heatmap') return { tab: 'gainers' };
  if (kind === 'liqmap') return { coin: coin ?? 'BTC', tab: '3D' };
  return {};
}

/** Turn a window into another kind, in place: same spot, same size. */
export function setWinKind(id: string, kind: WinKind) {
  const chartCoin = activeChart()?.props.coin;
  workspace.set((s) => ({
    wins: s.wins.map((win) => {
      if (win.id !== id || win.kind === kind) return win;
      const [mw, mh] = MIN[kind];
      return { ...win, kind, props: defaultProps(kind, win.props.coin ?? chartCoin), w: Math.max(win.w, mw), h: Math.max(win.h, mh), stash: undefined };
    }),
  }));
  clampWindows();
}

/** Where a window of this kind sits in the default layout. */
function defaultGeom(kind: WinKind): { x: number; y: number; w: number; h: number } {
  const { w: W, h: H } = area;
  const g = 4;
  const lw = Math.round(W * 0.6);
  const rw = W - lw - g * 3;
  const topH = Math.round(H * 0.62);
  const botH = H - topH - g * 3;
  const watchH = Math.min(210, Math.round(topH * 0.4));
  if (kind === 'chart') return { x: g, y: g, w: lw, h: topH };
  if (kind === 'watch') return { x: lw + g * 2, y: g, w: rw, h: watchH };
  if (kind === 'liq') return { x: lw + g * 2, y: watchH + g * 2, w: rw, h: topH - watchH - g };
  if (kind === 'heatmap') return { x: g, y: topH + g * 2, w: lw, h: botH };
  if (kind === 'vol') return { x: lw + g * 2, y: topH + g * 2, w: rw, h: botH };
  if (kind === 'paper') {
    // along the bottom of the screen, tall enough for the order form
    // (on a wide screen the form lies in three columns and needs less height: more of the chart stays in view)
    const h = Math.min(H - g * 2, Math.max(botH, W - g * 2 >= 1388 ? 334 : DEFAULT_SIZE.paper[1]));
    return { x: g, y: H - h - g, w: W - g * 2, h };
  }
  // not part of the default layout: default size, centred
  const w = Math.min(DEFAULT_SIZE[kind][0], W);
  const h = Math.min(DEFAULT_SIZE[kind][1], H);
  return { x: Math.round((W - w) / 2), y: Math.round((H - h) / 2), w, h };
}

const sameProps = (a: WinProps, b: WinProps) => JSON.stringify({ ...a, resetKey: 0, drawings: 0 }) === JSON.stringify({ ...b, resetKey: 0, drawings: 0 });

/** True when the window is exactly as "reset" leaves it. */
export function isNatural(win: Win): boolean {
  const g = defaultGeom(win.kind);
  return !win.max && win.x === g.x && win.y === g.y && win.w === g.w && win.h === g.h && sameProps(win.props, defaultProps(win.kind, win.props.coin));
}

/**
 * Reset one window: its default place and size, default settings (a chart keeps its coin).
 * It works like a switch — pressed again on a window that is still as the reset left it, it puts
 * the window back how it was before.
 */
export function resetWindow(id: string) {
  workspace.set((s) => ({
    wins: s.wins.map((win) => {
      if (win.id !== id) return win;
      const resetKey = (win.props.resetKey ?? 0) + 1;
      if (isNatural(win)) {
        if (!win.stash) return { ...win, props: { ...win.props, resetKey } };
        const { props, ...geom } = win.stash;
        return { ...win, ...geom, props: { ...props, resetKey }, stash: undefined };
      }
      const stash = { x: win.x, y: win.y, w: win.w, h: win.h, max: win.max, props: win.props };
      return { ...win, ...defaultGeom(win.kind), max: false, props: { ...defaultProps(win.kind, win.props.coin), drawings: win.props.drawings, resetKey }, stash };
    }),
  }));
  focusWindow(id);
}

export function focusWindow(id: string) {
  workspace.set((s) => {
    const win = s.wins.find((w) => w.id === id);
    if (s.focused === id && win?.z === s.z && !win?.min) return {};
    const z = s.z + 1;
    // showing a minimized window brings it back out of the top bar
    return { focused: id, z, wins: s.wins.map((w) => (w.id === id ? { ...w, z, min: false } : w)) };
  });
}

/** a short glow on a window that was already open, so pressing its button visibly does something */
export const windowFlash = createStore<{ id: string | null; n: number }>({ id: null, n: 0 });
export const flashWindow = (id: string) => windowFlash.set((s) => ({ id, n: s.n + 1 }));

/** Tuck a window into the top bar; it keeps its place and size for when it comes back. */
export function minimizeWindow(id: string) {
  workspace.set((s) => {
    const wins = s.wins.map((w) => (w.id === id ? { ...w, min: true } : w));
    const top = wins.filter((w) => !w.min).reduce<Win | null>((a, b) => (!a || b.z > a.z ? b : a), null);
    return { wins, focused: s.focused === id ? (top?.id ?? null) : s.focused };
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

/**
 * Put a coin on the current chart without bringing that window to the front (so whatever was clicked —
 * a heatmap card — stays in view). With no chart open, a chart window opens.
 */
export function retargetChart(coin: Coin) {
  const target = activeChart();
  if (!target) return openWindow('chart', { coin, interval: '1h' });
  if (target.props.coin !== coin) setWinProps(target.id, { coin });
  if (target.min) updateWindow(target.id, { min: false });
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
  const all = workspace.get().wins;
  const wins = all.filter((w) => !w.min);
  const n = wins.length;
  if (!n) return;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const gap = 4;
  const cw = Math.floor((area.w - gap * (cols + 1)) / cols);
  const ch = Math.floor((area.h - gap * (rows + 1)) / rows);
  const sorted = [...wins].sort((a, b) => a.y - b.y || a.x - b.x);
  workspace.set({
    wins: [...all.filter((w) => w.min), ...sorted.map((w, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      // last row stretches to fill
      const inRow = r === rows - 1 ? n - cols * (rows - 1) : cols;
      const rw = Math.floor((area.w - gap * (inRow + 1)) / inRow);
      return { ...w, max: false, x: gap + c * ((r === rows - 1 ? rw : cw) + gap), y: gap + r * (ch + gap), w: r === rows - 1 ? rw : cw, h: ch };
    })],
  });
}

/** The default trading layout (one undo step). */
export function resetLayout() {
  grouped(() => {
    closeAll();
    workspace.set({ z: 1 });
    for (const kind of ['chart', 'watch', 'liq', 'heatmap', 'vol'] as WinKind[]) openWindow(kind, defaultProps(kind), defaultGeom(kind));
  });
}

/** Restore the saved layout, or build the default one. Undo starts from here. */
export function restoreWorkspace() {
  restore();
  undoStack = [];
  redoStack = [];
  publishHistory();
}
function restore() {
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
