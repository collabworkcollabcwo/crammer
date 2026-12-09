/**
 * One live price everywhere.
 *
 * The price in a chart's title, the browser tab, the top bar and the lists is the market store's
 * (lib/market.ts: every trade of the coins on screen). A chart's candles come from the exchange's candle
 * feed, which runs a moment behind the trades: Binance sends a futures candle four times a second, a spot
 * candle every two seconds, a 1-second spot candle only when its second is over. Left alone, the newest
 * candle and the price beside it show different numbers much of the time.
 *
 * So a chart's newest candle and the store follow each other:
 *  - a new price in the store moves the newest candle's close at once (and starts the next candle when
 *    that trade already belongs to it), without waiting for the feed;
 *  - a candle from the feed is shown with the store's price as its close when the store's is the newer;
 *  - a candle from the feed that is newer than the store's price is handed to the store (offerPrice),
 *    so the title is never behind the chart either.
 * "Newer" is by the exchange's own clock, which every trade and every candle update carries.
 *
 * A finished candle always ends up with the exchange's own numbers: the feed's last word on it replaces
 * whatever was shown while it was forming.
 */
import type { Candle } from './binance';
import { market, offerPrice, pairTicker } from './market';
import { INTERVAL_MS, meta, pairParts, pairScale, type Coin, type Interval } from './symbols';

/** When the candle after the one that opens at `time` opens. */
export function nextOpen(time: number, interval: Interval): number {
  if (interval !== '1M') return time + INTERVAL_MS[interval];
  // a month is as long as the calendar says
  const d = new Date(time);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

/**
 * What the store's price is for a market, which decides how a candle may follow it:
 *  - trades: the market's own last trade, on the exchange's clock (Binance, Bybit). The candle follows it
 *    trade by trade, and a trade past the candle's end starts the next one.
 *  - clock: a value worked out on this device every second, like the market's candles (the dollar index,
 *    the dominances). Same rules; the clock is this device's on both sides.
 *  - quote: a quote that isn't a trade (Hyperliquid's mid price), while the candles are trades. The
 *    forming candle's close shows it; nothing else about the candle is touched, and when the candle is
 *    over it goes back to the exchange's own numbers.
 *  - null: nothing live to follow (the ECB's one rate a day; a pair with such a market in it).
 */
type Kind = 'trades' | 'clock' | 'quote' | null;
function kindOf(coin: Coin): Kind {
  const pp = pairParts(coin);
  if (pp) return kindOf(pp[0]) === 'trades' && kindOf(pp[1]) === 'trades' ? 'trades' : null;
  const m = meta(coin);
  if (m.src === 'hyperliquid') return 'quote';
  if (m.src === 'synthetic') return m.binance.startsWith('ECB:') ? null : 'clock';
  return 'trades';
}

/** a quote older than this has stopped coming: it is not shown as the price */
const QUOTE_FRESH_MS = 15_000;

/**
 * Hand a live candle's close to the store (see the top of this file). Charts do it for their own coin
 * through followPrice; a pair chart calls it for each of its two coins.
 */
export function offerCandle(coin: Coin, c: Candle, interval: Interval) {
  if (kindOf(coin) !== 'trades') return;
  // A candle that doesn't say when its close was the price (one loaded, not streamed): if it has had a
  // trade, that was no earlier than its opening, so it is newer than any price from before it opened.
  const at = c.at ?? (c.volume > 0 ? c.time : 0);
  if (!at) return;
  // (a finished candle's close was the price at its end, whenever the exchange sent it)
  offerPrice(coin, c.close, c.closed ? Math.min(at, nextOpen(c.time, interval) - 1) : at);
}

export interface Follow {
  /** a candle from the exchange's feed: give it here instead of straight to the chart */
  feed: (c: Candle) => void;
  stop: () => void;
}

/**
 * Keep a chart's newest candle and the store's price the same number.
 *  - `last`: the chart's newest candle, as shown;
 *  - `show`: put a candle on the chart: it replaces the newest one (same time), is added after it (later
 *    time), or goes where its time says (earlier time: the feed's last word on a candle that has ended,
 *    replacing what was shown for it, or filling a place the chart had nothing for yet).
 */
export function followPrice(o: { coin: Coin; interval: Interval; last: () => Candle | undefined; show: (c: Candle) => void }): Follow {
  const kind = kindOf(o.coin);
  if (!kind) return { feed: o.show, stop: () => {} };
  const pp = pairParts(o.coin);
  const scale = pairScale(o.coin);
  const read = () => {
    const t = market.get().tickers;
    const x = pp ? pairTicker(t[pp[0]], t[pp[1]], scale) : t[o.coin];
    return x && x.last > 0 ? x : null;
  };
  const next = (time: number) => nextOpen(time, o.interval);
  let stopped = false;

  /* ---- a quote: only the forming candle's close shows it ---- */
  if (kind === 'quote') {
    /** the newest candle as the exchange last sent it */
    let exch: Candle | undefined;
    const dress = (c: Candle): Candle => {
      const live = read();
      // not a quote that has stopped coming, and not on a candle that ended a while ago (the market is shut)
      if (!live || Date.now() - live.ts > QUOTE_FRESH_MS || Date.now() >= next(next(c.time))) return c;
      const p = live.last;
      return p === c.close ? c : { ...c, close: p, high: Math.max(c.high, p), low: Math.min(c.low, p) };
    };
    const onStore = () => {
      const cur = o.last();
      if (stopped || !cur) return;
      // (until the feed's first candle, the one loaded with the history is the exchange's)
      if (!exch || exch.time !== cur.time) exch = cur;
      const d = dress(exch);
      if (d.close !== cur.close || d.high !== cur.high || d.low !== cur.low) o.show(d);
    };
    const off = market.subscribe(onStore);
    onStore();
    return {
      feed: (c) => {
        if (stopped) return;
        const cur = o.last();
        if (cur && c.time < cur.time) return o.show(c);
        // the candle before is over: back to the exchange's own numbers
        if (cur && c.time > cur.time && exch && exch.time === cur.time) o.show({ ...exch, closed: true });
        exch = c;
        o.show(dress(c));
      },
      stop: () => {
        stopped = true;
        off();
      },
    };
  }

  /* ---- trades (and values worked out by the clock) ---- */
  let seenAt = 0;
  let seenPrice = NaN;
  const onStore = () => {
    const live = read();
    if (stopped || !live || (live.at === seenAt && live.last === seenPrice)) return;
    seenAt = live.at;
    seenPrice = live.last;
    const cur = o.last();
    // (a price from before the candle's own last word says nothing new about it)
    if (!cur || live.at < cur.time || live.at < (cur.at ?? 0)) return;
    const p = live.last;
    const end = next(cur.time);
    if (live.at < end) {
      // a finished candle keeps the exchange's numbers
      if (cur.closed || p === cur.close) return;
      o.show({ ...cur, close: p, high: Math.max(cur.high, p), low: Math.min(cur.low, p), merge: false, at: live.at });
      return;
    }
    // The first price of a later candle: that candle starts now, and the feed fills in the rest. Usually
    // it is the next one. After the page was asleep it can be many candles on: the newest price is on the
    // chart at once, and the candles in between arrive from the feed a moment later.
    let time = end;
    if (o.interval === '1M') for (let i = 0; i < 600 && live.at >= next(time); i++) time = next(time);
    else time += Math.floor((live.at - end) / INTERVAL_MS[o.interval]) * INTERVAL_MS[o.interval];
    o.show({ time, open: p, high: p, low: p, close: p, volume: 0, quoteVolume: 0, takerBuyQuote: 0, trades: 0, closed: false, at: live.at });
  };
  const off = market.subscribe(onStore);
  // (the candle loaded last can be newer than the store's price: then the store takes it)
  const loaded = o.last();
  if (loaded && kind === 'trades' && !pp) offerCandle(o.coin, loaded, o.interval);
  onStore();
  return {
    feed: (c) => {
      if (stopped) return;
      const cur = o.last();
      // the feed's last word on a candle that is no longer the newest
      if (cur && c.time < cur.time) return o.show(c);
      if (kind === 'trades' && !pp) offerCandle(o.coin, c, o.interval);
      if (!c.closed) {
        const live = read();
        // the store's price is of this same candle and no older than this update: that is its close
        if (live && live.at >= (c.at ?? 0) && live.at >= c.time && live.at < next(c.time)) {
          const p = live.last;
          // (what was shown may hold a trade this update doesn't know yet; a `merge` update is widened by the chart)
          const shown = cur && cur.time === c.time && !c.merge ? cur : null;
          c = { ...c, close: p, high: Math.max(c.high, p, shown ? shown.high : p), low: Math.min(c.low, p, shown ? shown.low : p) };
        }
      }
      o.show(c);
    },
    stop: () => {
      stopped = true;
      off();
    },
  };
}
