/**
 * Chart drawings (trend lines, rays, horizontal / vertical lines, rectangles, Fibonacci retracements,
 * price-range measures, text notes), drawn by a series primitive.
 *
 * Points are stored as (time in ms, price) so a drawing stays on the same candles when you switch
 * timeframe, load older history, or reopen the app. Drawings belong to a coin.
 */
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, Time } from 'lightweight-charts';
import { MONO } from './theme';

export type DrawTool = 'trend' | 'ray' | 'hline' | 'vline' | 'rect' | 'fib' | 'measure' | 'text';

export interface DrawPoint {
  t: number; // ms
  p: number; // price
}
export interface Drawing {
  id: string;
  coin: string;
  tool: DrawTool;
  pts: DrawPoint[];
  color: string;
  text?: string;
}

export const TOOLS: { id: DrawTool; icon: string; name: string; clicks: 1 | 2 }[] = [
  { id: 'trend', icon: '╱', name: 'Trend line', clicks: 2 },
  { id: 'ray', icon: '↗', name: 'Ray (extends to the right)', clicks: 2 },
  { id: 'hline', icon: '―', name: 'Horizontal line', clicks: 1 },
  { id: 'vline', icon: '│', name: 'Vertical line', clicks: 1 },
  { id: 'rect', icon: '▭', name: 'Rectangle', clicks: 2 },
  { id: 'fib', icon: 'ƒib', name: 'Fibonacci retracement', clicks: 2 },
  { id: 'measure', icon: '⇕', name: 'Price range — measure a move in % and $', clicks: 2 },
  { id: 'text', icon: 'T', name: 'Text note', clicks: 1 },
];
export const toolInfo = (t: DrawTool) => TOOLS.find((x) => x.id === t)!;

export const DRAW_COLORS = ['#ffa028', '#4ea1ff', '#16c784', '#ea3943', '#c792ea', '#e5c07b', '#56d4dd', '#ffffff'];

const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

let seq = 0;
export const newDrawingId = () => `d${Date.now().toString(36)}${(seq++).toString(36)}`;

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

export interface DrawHost {
  timeToX: (t: number) => number | null;
  fmtPrice: (p: number) => string;
}

interface Px {
  x: number;
  y: number;
}

export class DrawingsPrimitive implements ISeriesPrimitive<Time> {
  private items: Drawing[] = [];
  private draft: Drawing | null = null;
  private selected: string | null = null;
  private series: ISeriesApi<'Candlestick'> | null = null;
  private request: (() => void) | null = null;
  private host: DrawHost;
  constructor(host: DrawHost) {
    this.host = host;
  }
  attached(p: SeriesAttachedParameter<Time>) {
    this.series = p.series as ISeriesApi<'Candlestick'>;
    this.request = p.requestUpdate;
  }
  detached() {
    this.series = this.request = null;
  }
  set(items: Drawing[], draft: Drawing | null, selected: string | null) {
    this.items = items;
    this.draft = draft;
    this.selected = selected;
    this.request?.();
  }

  private px(pt: DrawPoint): Px | null {
    const x = this.host.timeToX(pt.t);
    const y = this.series?.priceToCoordinate(pt.p);
    return x == null || y == null ? null : { x, y: y as number };
  }

  /** The drawing under a point (for the eraser / selecting), within a few pixels. */
  hit(x: number, y: number, width: number): Drawing | null {
    const near = 6;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const d = this.items[i];
      const ps = d.pts.map((p) => this.px(p));
      if (ps.some((p) => !p)) continue;
      const [a, b] = ps as Px[];
      if (d.tool === 'hline' && Math.abs(y - a.y) <= near) return d;
      if (d.tool === 'vline' && Math.abs(x - a.x) <= near) return d;
      if (d.tool === 'text' && x >= a.x - 4 && x <= a.x + 8 * (d.text?.length ?? 4) + 8 && Math.abs(y - a.y) <= 10) return d;
      if (!b) continue;
      if (d.tool === 'trend' || d.tool === 'ray') {
        const end = d.tool === 'ray' ? extend(a, b, width) : b;
        if (segDist({ x, y }, a, end) <= near) return d;
      } else {
        const x0 = Math.min(a.x, b.x);
        const x1 = d.tool === 'fib' ? Math.max(a.x, b.x, width) : Math.max(a.x, b.x);
        const y0 = Math.min(a.y, b.y);
        const y1 = Math.max(a.y, b.y);
        if (x >= x0 - near && x <= x1 + near && y >= y0 - near && y <= y1 + near) return d;
      }
    }
    return null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    const self = this;
    return [
      {
        zOrder: () => 'top',
        renderer: () => ({
          draw(target: DrawTarget) {
            target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
              const all = self.draft ? [...self.items, self.draft] : self.items;
              for (const d of all) self.drawOne(ctx, d, mediaSize.width, mediaSize.height, d.id === self.selected || d === self.draft);
            });
          },
        }),
      },
    ];
  }

  private drawOne(ctx: CanvasRenderingContext2D, d: Drawing, W: number, H: number, active: boolean) {
    const ps = d.pts.map((p) => this.px(p));
    if (!ps[0]) return;
    const a = ps[0]!;
    const b = ps[1] ?? null;
    ctx.save();
    ctx.strokeStyle = d.color;
    ctx.fillStyle = d.color;
    ctx.lineWidth = active ? 2 : 1.5;
    ctx.font = `600 10px ${MONO}`;
    ctx.textBaseline = 'middle';
    const tag = (text: string, x: number, y: number, align: CanvasTextAlign = 'left') => {
      const w = ctx.measureText(text).width + 8;
      const bx = align === 'right' ? x - w : x;
      ctx.fillStyle = 'rgba(11,13,16,0.85)';
      ctx.fillRect(bx, y - 8, w, 16);
      ctx.fillStyle = d.color;
      ctx.fillText(text, bx + 4, y);
    };
    const handle = (p: Px) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#0b0d10';
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = d.color;
    };
    const line = (p: Px, q: Px) => {
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
      ctx.stroke();
    };

    switch (d.tool) {
      case 'hline':
        line({ x: 0, y: a.y }, { x: W, y: a.y });
        tag(this.host.fmtPrice(d.pts[0].p), W - 4, a.y, 'right');
        break;
      case 'vline':
        line({ x: a.x, y: 0 }, { x: a.x, y: H });
        break;
      case 'text':
        ctx.font = `700 12px ${MONO}`;
        tag(d.text || 'Note', a.x, a.y);
        break;
      case 'trend':
      case 'ray':
        if (!b) break;
        line(a, d.tool === 'ray' ? extend(a, b, W) : b);
        if (active) [a, b].forEach(handle);
        break;
      case 'rect':
        if (!b) break;
        ctx.globalAlpha = 0.12;
        ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        ctx.globalAlpha = 1;
        ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        break;
      case 'fib': {
        if (!b) break;
        const [p0, p1] = [d.pts[0].p, d.pts[1].p];
        const x0 = Math.min(a.x, b.x);
        for (const lv of FIB) {
          const price = p1 + (p0 - p1) * lv;
          const y = this.series?.priceToCoordinate(price);
          if (y == null) continue;
          ctx.globalAlpha = lv === 0 || lv === 1 ? 1 : 0.75;
          line({ x: x0, y: y as number }, { x: W, y: y as number });
          ctx.globalAlpha = 1;
          tag(`${lv} · ${this.host.fmtPrice(price)}`, x0 + 2, (y as number) - 9);
        }
        ctx.setLineDash([4, 4]);
        ctx.globalAlpha = 0.5;
        line(a, b);
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        break;
      }
      case 'measure': {
        if (!b) break;
        const [p0, p1] = [d.pts[0].p, d.pts[1].p];
        const up = p1 >= p0;
        const col = up ? '#16c784' : '#ea3943';
        ctx.fillStyle = col;
        ctx.strokeStyle = col;
        ctx.globalAlpha = 0.14;
        ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        ctx.globalAlpha = 1;
        const mx = (a.x + b.x) / 2;
        line({ x: mx, y: a.y }, { x: mx, y: b.y });
        const pct = ((p1 - p0) / p0) * 100;
        const text = `${up ? '+' : ''}${pct.toFixed(2)}%  ${up ? '+' : ''}${this.host.fmtPrice(p1 - p0)}`;
        const w = ctx.measureText(text).width + 10;
        ctx.fillStyle = col;
        ctx.fillRect(mx - w / 2, (up ? Math.min(a.y, b.y) - 20 : Math.max(a.y, b.y) + 4), w, 16);
        ctx.fillStyle = '#000';
        ctx.fillText(text, mx - w / 2 + 5, (up ? Math.min(a.y, b.y) - 12 : Math.max(a.y, b.y) + 12));
        break;
      }
    }
    ctx.restore();
  }
}

function extend(a: Px, b: Px, W: number): Px {
  if (b.x === a.x) return b;
  const k = (b.y - a.y) / (b.x - a.x);
  const x = b.x > a.x ? W : 0;
  return { x, y: a.y + k * (x - a.x) };
}

function segDist(p: Px, a: Px, b: Px) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
