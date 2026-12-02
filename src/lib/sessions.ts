/**
 * US stock market sessions (New York time, daylight saving handled), and on a chart one live line at the
 * stock's real price on its exchange right now (premarket / after-hours / regular). Nothing else is drawn.
 */
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView, SeriesAttachedParameter, SeriesType, Time } from 'lightweight-charts';
import type { StockQuote } from './stockQuote';
import { MONO } from './theme';

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

export interface SessionsHost {
  fmtPrice: (p: number) => string;
}

const LIVE = '#ffa028';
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

/* ---------------- New York Stock Exchange calendar ---------------- */

const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
/** weekday of a calendar date (0 = Sunday) */
const dow = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
/** the n-th given weekday of a month (n = -1: the last) */
function nth(y: number, m: number, weekday: number, n: number): number {
  if (n > 0) return 1 + ((weekday - dow(y, m, 1) + 7) % 7) + (n - 1) * 7;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return last - ((dow(y, m, last) - weekday + 7) % 7);
}
/** Easter Sunday (Gregorian), for Good Friday */
function easter(y: number): [number, number] {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return [month, ((h + l - 7 * m + 114) % 31) + 1];
}
/** a fixed-date holiday on a weekend is taken on the Friday before / Monday after */
function observed(y: number, m: number, d: number, satToFriday = true): string | null {
  const w = dow(y, m, d);
  if (w === 6) return satToFriday ? ymd(y, m, d - 1) : null;
  if (w === 0) return ymd(y, m, d + 1);
  return ymd(y, m, d);
}
const calCache = new Map<number, { closed: Set<string>; early: Set<string> }>();
/** NYSE full-day holidays and 1 pm early closes of a year, by the exchange's rules */
function nyseCalendar(y: number) {
  let cal = calCache.get(y);
  if (cal) return cal;
  const [em, ed] = easter(y);
  const goodFriday = new Date(Date.UTC(y, em - 1, ed - 2));
  const closed = new Set(
    [
      observed(y, 1, 1, false), // New Year's Day (not moved back into December)
      ymd(y, 1, nth(y, 1, 1, 3)), // Martin Luther King Jr. Day
      ymd(y, 2, nth(y, 2, 1, 3)), // Washington's Birthday
      ymd(goodFriday.getUTCFullYear(), goodFriday.getUTCMonth() + 1, goodFriday.getUTCDate()),
      ymd(y, 5, nth(y, 5, 1, -1)), // Memorial Day
      observed(y, 6, 19), // Juneteenth
      observed(y, 7, 4), // Independence Day
      ymd(y, 9, nth(y, 9, 1, 1)), // Labor Day
      ymd(y, 11, nth(y, 11, 4, 4)), // Thanksgiving
      observed(y, 12, 25), // Christmas
    ].filter((x): x is string => !!x),
  );
  const early = new Set<string>();
  const weekday = (m: number, d: number) => dow(y, m, d) >= 1 && dow(y, m, d) <= 5;
  if (weekday(7, 3) && !closed.has(ymd(y, 7, 3))) early.add(ymd(y, 7, 3)); // the day before Independence Day
  early.add(ymd(y, 11, nth(y, 11, 4, 4) + 1)); // the day after Thanksgiving
  if (weekday(12, 24) && !closed.has(ymd(y, 12, 24))) early.add(ymd(y, 12, 24)); // Christmas Eve
  cal = { closed, early };
  calCache.set(y, cal);
  return cal;
}

/** Every trading day's session that touches [from, to] — weekends and NYSE holidays skipped, half days closing at 1 pm. */
export function sessionsBetween(from: number, to: number): Session[] {
  const out: Session[] = [];
  for (let d = Math.floor(from / DAY) * DAY - DAY; d <= to + DAY; d += DAY) {
    const noon = d + 12 * 3_600_000; // the NY calendar day that contains this UTC noon
    const off = nyOffset(noon);
    const wd = new Date(noon + off).getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const day = Math.floor((noon + off) / DAY) * DAY; // NY midnight, as if it were UTC
    const date = new Date(day);
    const key = ymd(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
    const cal = nyseCalendar(date.getUTCFullYear());
    if (cal.closed.has(key)) continue;
    const half = cal.early.has(key);
    const at = (h: number, m = 0) => day + h * 3_600_000 + m * 60_000 - off;
    const s = { pre: at(4), open: at(9, 30), close: at(half ? 13 : 16), post: at(half ? 17 : 20) };
    if (s.post >= from && s.pre <= to) out.push(s);
  }
  return out;
}

export type MarketPhase = 'pre' | 'regular' | 'post' | 'closed';

/**
 * Where the US stock market is right now, and the session it belongs to: today's while it runs (or
 * hasn't started yet), otherwise the next trading day's.
 */
export function marketPhase(now = Date.now()): { phase: MarketPhase; session: Session } {
  const list = sessionsBetween(now - DAY, now + 5 * DAY);
  const cur = list.find((x) => now >= x.pre && now < x.post);
  if (cur) return { phase: now < cur.open ? 'pre' : now < cur.close ? 'regular' : 'post', session: cur };
  return { phase: 'closed', session: list.find((x) => x.pre > now)! };
}

export class SessionsPrimitive implements ISeriesPrimitive<Time> {
  private on = false;
  private request: (() => void) | null = null;
  private series: ISeriesApi<SeriesType> | null = null;
  private host: SessionsHost;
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
