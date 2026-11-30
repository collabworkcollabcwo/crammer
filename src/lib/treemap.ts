/** Squarified treemap + the red/green % color scale, shared by the phone heatmap. */
import { mix } from './hooks';
import type { Coin } from './symbols';
import { DOWN, UP } from './theme';

export interface TileRect {
  coin: Coin;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Lay items out as near-square tiles; `items` must be sorted by value, biggest first. */
export function squarify(items: { coin: Coin; value: number }[], W: number, H: number): TileRect[] {
  const out: TileRect[] = [];
  const total = items.reduce((a, b) => a + b.value, 0);
  if (!total || W <= 0 || H <= 0) return out;
  const scale = (W * H) / total;
  const areas = items.map((it) => it.value * scale);
  let x = 0;
  let y = 0;
  let w = W;
  let h = H;
  let i = 0;
  const worst = (row: number[], side: number) => {
    const sum = row.reduce((a, b) => a + b, 0);
    let m = 0;
    for (const r of row) m = Math.max(m, (side * side * r) / (sum * sum), (sum * sum) / (side * side * r));
    return m;
  };
  while (i < areas.length) {
    const side = Math.min(w, h);
    let row = [areas[i]];
    let j = i + 1;
    while (j < areas.length) {
      const next = [...row, areas[j]];
      if (worst(next, side) > worst(row, side)) break;
      row = next;
      j++;
    }
    const sum = row.reduce((a, b) => a + b, 0);
    if (w >= h) {
      const cw = sum / h;
      let cy = y;
      row.forEach((a, k) => {
        out.push({ coin: items[i + k].coin, x, y: cy, w: cw, h: a / cw });
        cy += a / cw;
      });
      x += cw;
      w -= cw;
    } else {
      const rh = sum / w;
      let cx = x;
      row.forEach((a, k) => {
        out.push({ coin: items[i + k].coin, x: cx, y, w: a / rh, h: rh });
        cx += a / rh;
      });
      y += rh;
      h -= rh;
    }
    i = j;
  }
  return out;
}

/** Diverging red ↔ green around a neutral grey; `cap` % gets the full color. */
export function pctColor(pct: number, cap: number) {
  const t = Math.min(1, Math.abs(pct) / cap);
  if (Math.abs(pct) < cap * 0.006) return '#262c35';
  return mix('#1f2530', pct > 0 ? UP : DOWN, 0.28 + 0.72 * t);
}

/**
 * Keep the biggest squares big but not overwhelming: no square gets more than a share of the map
 * (55% with three squares or fewer, 30% otherwise), so the rest stay readable — while a square that was
 * clearly bigger than the next stays at least 1.5× its size. Input sorted biggest first.
 */
export function capBiggest<T extends { value: number }>(items: T[]): T[] {
  if (items.length < 2) return items;
  const share = items.length <= 3 ? 0.55 : 0.3;
  const out = items.map((x) => ({ ...x }));
  const orig = items.map((x) => x.value);
  // a few passes: capping the first can make the second the new giant
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    const total = out.reduce((a, b) => a + b.value, 0);
    for (let i = 0; i < Math.min(4, out.length); i++) {
      const max = (share / (1 - share)) * (total - out[i].value);
      if (out[i].value > max * 1.0001) {
        out[i].value = max;
        changed = true;
      }
    }
    if (!changed) break;
  }
  // keep the order readable: what was 1.5× bigger (or more) still looks it
  for (let i = Math.min(4, out.length - 1) - 1; i >= 0; i--) {
    if (orig[i] >= orig[i + 1] * 1.5 && out[i].value < out[i + 1].value * 1.5) out[i].value = out[i + 1].value * 1.5;
  }
  return out.sort((a, b) => b.value - a.value);
}
