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
