/**
 * US stock market sessions on a chart (New York time, daylight saving handled):
 * premarket 04:00–09:30 and after-hours 16:00–20:00 are shaded, with a line at the 09:30 open and the
 * 16:00 close. Weekends get nothing. Exchange holidays aren't known, so a holiday still shows its bands.
 */
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView, SeriesAttachedParameter, SeriesType, Time } from 'lightweight-charts';
import { MONO } from './theme';

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

export interface SessionsHost {
  /** x pixel of a moment (ms), between candles too; null before the loaded history */
  timeToX: (ms: number) => number | null;
  /** the loaded history, ms */
  range: () => { from: number; to: number } | null;
  /** the loaded candles (time = open time, ms), oldest first */
  candles: () => readonly { time: number; high: number; low: number; close: number }[];
  fmtPrice: (p: number) => string;
}

/** A price level drawn from `from` (ms) to the right edge, with its price on the price scale. */
interface Level {
  price: number;
  from: number;
  label: string;
  color: string;
  dashed: boolean;
}

const PM_COLOR = '#ffa028';
const CLOSE_COLOR = '#5a8cff';

const PRE = 'rgba(255, 160, 40, 0.08)';
const POST = 'rgba(90, 140, 255, 0.09)';
const OPEN_LINE = 'rgba(255, 160, 40, 0.55)';
const CLOSE_LINE = 'rgba(90, 140, 255, 0.55)';
const DAY = 86_400_000;

const nyParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hour12: false, weekday: 'short' });

/** New York's offset from UTC at this moment, ms (−4h in summer, −5h in winter). */
function nyOffset(ms: number): number {
  const p = Object.fromEntries(nyParts.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute);
  return asUtc - Math.floor(ms / 60_000) * 60_000;
}

export interface Session {
  pre: number; // 04:00 NY
  open: number; // 09:30
  close: number; // 16:00
  post: number; // 20:00
}

/** Every weekday session that touches [from, to]. */
export function sessionsBetween(from: number, to: number): Session[] {
  const out: Session[] = [];
  for (let d = Math.floor(from / DAY) * DAY - DAY; d <= to + DAY; d += DAY) {
    const noon = d + 12 * 3_600_000; // the NY calendar day that contains this UTC noon
    const off = nyOffset(noon);
    const wd = new Date(noon + off).getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const day = Math.floor((noon + off) / DAY) * DAY; // NY midnight, as if it were UTC
    const at = (h: number, m = 0) => day + h * 3_600_000 + m * 60_000 - off;
    const s = { pre: at(4), open: at(9, 30), close: at(16), post: at(20) };
    if (s.post >= from && s.pre <= to) out.push(s);
  }
  return out;
}

/**
 * The latest premarket's high and low (04:00–09:30 New York, live while it is running) and the close
 * before it (16:00 the previous trading day) — the levels the open gaps from.
 */
export function premarketLevels(candles: readonly { time: number; high: number; low: number; close: number }[], sessions: Session[]): Level[] {
  if (!candles.length) return [];
  const last = candles[candles.length - 1].time;
  const idx = sessions.findLastIndex((s) => s.pre <= last);
  if (idx < 0) return [];
  const s = sessions[idx];
  const out: Level[] = [];
  let hi = -Infinity;
  let lo = Infinity;
  for (let i = candles.length - 1; i >= 0 && candles[i].time >= s.pre; i--) {
    const c = candles[i];
    if (c.time >= s.open) continue;
    hi = Math.max(hi, c.high);
    lo = Math.min(lo, c.low);
  }
  if (hi > -Infinity) {
    out.push({ price: hi, from: s.pre, label: 'PM High', color: PM_COLOR, dashed: false });
    out.push({ price: lo, from: s.pre, label: 'PM Low', color: PM_COLOR, dashed: false });
  }
  const prev = sessions[idx - 1];
  if (prev && candles[0].time < prev.close) {
    // the candle that was trading at 16:00
    let j = candles.length - 1;
    while (j > 0 && candles[j].time >= prev.close) j--;
    out.push({ price: candles[j].close, from: prev.close, label: 'Prev close', color: CLOSE_COLOR, dashed: true });
  }
  return out;
}

export class SessionsPrimitive implements ISeriesPrimitive<Time> {
  private on = false;
  private request: (() => void) | null = null;
  private series: ISeriesApi<SeriesType> | null = null;
  private host: SessionsHost;
  private cache = { key: '', list: [] as Session[] };
  private levels: Level[] = [];
  constructor(host: SessionsHost) {
    this.host = host;
  }
  attached(p: SeriesAttachedParameter<Time>) {
    this.request = p.requestUpdate;
    this.series = p.series;
  }
  detached() {
    this.request = null;
    this.series = null;
  }
  setVisible(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.request?.();
  }

  private sessions(): Session[] {
    const r = this.host.range();
    if (!r) return [];
    const key = `${r.from}-${r.to}`;
    if (this.cache.key !== key) this.cache = { key, list: sessionsBetween(r.from, r.to) };
    return this.cache.list;
  }

  updateAllViews() {
    this.levels = this.on ? premarketLevels(this.host.candles(), this.sessions()) : [];
  }

  /** the levels' prices on the price scale, like the EMA labels */
  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const s = this.series;
    if (!s) return [];
    return this.levels.map((l) => ({
      coordinate: () => s.priceToCoordinate(l.price) ?? -100,
      text: () => this.host.fmtPrice(l.price),
      textColor: () => '#000',
      backColor: () => l.color,
      visible: () => true,
      tickVisible: () => true,
    }));
  }

  paneViews(): readonly IPrimitivePaneView[] {
    const self = this;
    return [
      {
        zOrder: () => 'bottom',
        renderer: () => ({
          draw(target: DrawTarget) {
            if (!self.on) return;
            const list = self.sessions();
            if (!list.length) return;
            target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
              const W = mediaSize.width;
              const H = mediaSize.height;
              const x = (ms: number) => self.host.timeToX(ms);
              ctx.font = `600 9px ${MONO}`;
              ctx.textBaseline = 'top';
              const band = (a: number, b: number, fill: string, label: string, color: string) => {
                const xa = x(a);
                const xb = x(b);
                if (xa == null || xb == null || xb < 0 || xa > W) return;
                ctx.fillStyle = fill;
                ctx.fillRect(xa, 0, xb - xa, H);
                if (xb - xa > 34) {
                  ctx.fillStyle = color;
                  ctx.fillText(label, Math.max(xa, 0) + 4, 4);
                }
              };
              const line = (t: number, color: string) => {
                const xt = x(t);
                if (xt == null || xt < 0 || xt > W) return;
                ctx.strokeStyle = color;
                ctx.lineWidth = 1;
                ctx.setLineDash([4, 4]);
                ctx.beginPath();
                ctx.moveTo(Math.round(xt) + 0.5, 0);
                ctx.lineTo(Math.round(xt) + 0.5, H);
                ctx.stroke();
              };
              for (const s of list) {
                band(s.pre, s.open, PRE, 'PRE', OPEN_LINE);
                band(s.close, s.post, POST, 'POST', CLOSE_LINE);
                line(s.open, OPEN_LINE);
                line(s.close, CLOSE_LINE);
              }
            });
          },
        }),
      },
      {
        // the price levels go over the candles, like an EMA
        zOrder: () => 'normal',
        renderer: () => ({
          draw(target: DrawTarget) {
            const s = self.series;
            if (!self.on || !s || !self.levels.length) return;
            target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
              const W = mediaSize.width;
              ctx.font = `600 10px ${MONO}`;
              ctx.textBaseline = 'bottom';
              for (const l of self.levels) {
                const y = s.priceToCoordinate(l.price);
                if (y == null) continue;
                const x0 = Math.max(0, self.host.timeToX(l.from) ?? 0);
                if (x0 >= W) continue;
                const yy = Math.round(y) + 0.5;
                ctx.strokeStyle = l.color;
                ctx.lineWidth = 1.5;
                ctx.setLineDash(l.dashed ? [6, 4] : []);
                ctx.beginPath();
                ctx.moveTo(x0, yy);
                ctx.lineTo(W, yy);
                ctx.stroke();
                ctx.fillStyle = l.color;
                ctx.fillText(`${l.label} ${self.host.fmtPrice(l.price)}`, x0 + 4, yy - 2);
              }
              ctx.setLineDash([]);
            });
          },
        }),
      },
    ];
  }
}
