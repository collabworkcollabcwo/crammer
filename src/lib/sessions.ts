/**
 * US stock market sessions on a chart (New York time, daylight saving handled): premarket 04:00–09:30
 * and after-hours 16:00–20:00 faintly shaded, a line at the 09:30 open and the 16:00 close, and one live
 * line at the stock's real price on the exchange right now (premarket / after-hours / regular).
 * Weekends get nothing. Exchange holidays aren't known, so a holiday still shows its bands.
 */
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView, SeriesAttachedParameter, SeriesType, Time } from 'lightweight-charts';
import type { StockQuote } from './stockQuote';
import { MONO } from './theme';

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

export interface SessionsHost {
  /** x pixel of a moment (ms), between candles too; null before the loaded history */
  timeToX: (ms: number) => number | null;
  /** the loaded history, ms */
  range: () => { from: number; to: number } | null;
  fmtPrice: (p: number) => string;
}

const LIVE = '#ffa028';
const SHADE = 'rgba(150, 160, 180, 0.05)';
const EDGE = 'rgba(150, 160, 180, 0.35)';
const TAG = 'rgba(150, 160, 180, 0.7)';
const SESSION_NAME: Record<StockQuote['session'], string> = { pre: 'PREMARKET', post: 'AFTER-HOURS', 'post-closed': 'AFTER-HOURS CLOSE', regular: 'EXCHANGE' };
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

export class SessionsPrimitive implements ISeriesPrimitive<Time> {
  private on = false;
  private request: (() => void) | null = null;
  private series: ISeriesApi<SeriesType> | null = null;
  private host: SessionsHost;
  private cache = { key: '', list: [] as Session[] };
  private quote: StockQuote | null = null;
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

  /** the real exchange price (refreshed every 30 s), or null */
  setQuote(q: StockQuote | null) {
    this.quote = q;
    this.request?.();
  }

  /** its price on the price scale, like the EMA labels */
  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const s = this.series;
    const q = this.quote;
    if (!s || !q || !this.on) return [];
    return [
      {
        coordinate: () => s.priceToCoordinate(q.price) ?? -100,
        text: () => this.host.fmtPrice(q.price),
        textColor: () => '#000',
        backColor: () => LIVE,
        visible: () => true,
        tickVisible: () => true,
      },
    ];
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
                band(s.pre, s.open, SHADE, 'PRE', TAG);
                band(s.close, s.post, SHADE, 'POST', TAG);
                line(s.open, EDGE);
                line(s.close, EDGE);
              }
            });
          },
        }),
      },
      {
        // the live exchange price, over the candles like an EMA
        zOrder: () => 'normal',
        renderer: () => ({
          draw(target: DrawTarget) {
            const s = self.series;
            const q = self.quote;
            if (!self.on || !s || !q) return;
            const y = s.priceToCoordinate(q.price);
            if (y == null) return;
            target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
              const W = mediaSize.width;
              const yy = Math.round(y) + 0.5;
              ctx.strokeStyle = LIVE;
              ctx.lineWidth = 1.5;
              ctx.setLineDash([]);
              ctx.beginPath();
              ctx.moveTo(0, yy);
              ctx.lineTo(W, yy);
              ctx.stroke();
              const pct = isFinite(q.pct) ? ` ${q.pct >= 0 ? '+' : ''}${q.pct.toFixed(2)}%` : '';
              const name = q.session === 'regular' ? q.exchange || SESSION_NAME.regular : SESSION_NAME[q.session];
              const text = `${name} ${self.host.fmtPrice(q.price)}${pct}`;
              ctx.font = `700 10px ${MONO}`;
              const w = ctx.measureText(text).width + 10;
              const x = 6; // left: the right side is where the EMA tags sit
              ctx.fillStyle = LIVE;
              ctx.fillRect(x, yy - 16, w, 14);
              ctx.fillStyle = '#000';
              ctx.textBaseline = 'middle';
              ctx.fillText(text, x + 5, yy - 9);
            });
          },
        }),
      },
    ];
  }
}
