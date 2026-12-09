import { createSeriesMarkers, MismatchDirection, type DataChangedScope, type ISeriesApi, type ISeriesMarkersPluginApi, type SeriesMarkerPrice, type Time, type UTCTimestamp } from 'lightweight-charts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePaper } from '../lib/paper';
import type { Fill } from '../lib/paperCore';
import { INTERVAL_MS, type Coin, type Interval } from '../lib/symbols';
import { DOWN, toChartTime, UP } from '../lib/theme';

const WARN = '#f5b041';

/** the fills of one kind inside one candle, added up */
interface Mark {
  /** when the candle opens, in the chart's own time */
  time: number;
  buy: boolean;
  liq: boolean;
  size: number;
  /** price × size, summed: the average price is this over the size */
  value: number;
}

/**
 * The marks for these fills on a chart of `interval` candles. `first`: when the oldest candle the chart has
 * loaded opens, in the chart's own time (seconds, shifted to local time: toChartTime, as for its candles).
 */
function marksOf(fills: Fill[], interval: Interval, first: number): SeriesMarkerPrice<Time>[] {
  const step = INTERVAL_MS[interval] / 1000;
  const marks = new Map<string, Mark>();
  for (const f of fills) {
    if (!(f.price > 0) || !(f.size > 0)) continue;
    // The candle the fill happened in: the chart is asked for exactly that candle's opening time (a time
    // between two candles it would put on the later one). Candles open a whole number of intervals after
    // the first one (so a week starts on the day the chart's weeks do); a month is as long as the calendar says.
    let time: number;
    if (interval === '1M') {
      const d = new Date(f.ts);
      time = toChartTime(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    } else time = first + Math.floor((toChartTime(f.ts) - first) / step) * step;
    // (from before the candles that are loaded: the chart would put it on its first candle)
    if (!(time >= first)) continue;
    const buy = f.side === 'long';
    const liq = f.how === 'liq';
    const key = `${time}|${buy ? 'b' : 's'}${liq ? '|liq' : ''}`;
    const m = marks.get(key);
    if (m) {
      m.size += f.size;
      m.value += f.price * f.size;
    } else marks.set(key, { time, buy, liq, size: f.size, value: f.price * f.size });
  }
  // (the chart wants them oldest first)
  return [...marks.values()]
    .sort((a, b) => a.time - b.time)
    .map((m) => ({
      time: m.time as UTCTimestamp,
      // the arrow's tip is at the price: a buy points up at it from below, a sell down at it from above
      position: m.buy ? 'atPriceBottom' : 'atPriceTop',
      price: m.value / m.size,
      shape: m.buy ? 'arrowUp' : 'arrowDown',
      color: m.liq ? WARN : m.buy ? UP : DOWN,
      text: m.liq ? 'LIQ' : m.buy ? 'B' : 'S',
    }));
}

/**
 * Paper trading on a chart: an arrow on the candle of every buy (B) and sell (S) made in this market, at
 * the price it got. A liquidation's arrow says LIQ. Several buys inside one candle are one arrow at their
 * average price (by size); the same for sells.
 */
export function PaperMarks({ series, coin, interval }: { series: ISeriesApi<'Candlestick'>; coin: Coin; interval: Interval }) {
  const fills = usePaper((s) => s.acc.fills);
  // this market's trades (a funding payment is not one)
  const mine = useMemo(() => fills.filter((f) => f.coin === coin && f.how !== 'funding'), [fills, coin]);

  // The chart says when it was given all its candles afresh: another market or interval has loaded, or
  // older candles were added on the left. (A price tick is an 'update': nothing here has to be done again.)
  const showing = `${coin}|${interval}`;
  /** `of`: what the candles on the chart belong to; `n` goes up every time they are given afresh */
  const [loaded, setLoaded] = useState({ of: showing, n: 0 });
  useEffect(() => {
    const onData = (scope: DataChangedScope) => {
      if (scope === 'full') setLoaded((l) => ({ of: showing, n: l.n + 1 }));
    };
    try {
      series.subscribeDataChanged(onData);
    } catch {
      /* the chart is being taken down */
      return;
    }
    return () => {
      try {
        series.unsubscribeDataChanged(onData);
      } catch {
        /* the chart went first */
      }
    };
  }, [series, showing]);

  /* ---- the marks themselves: the chart's own series markers, so they scale and scroll with it ---- */
  const made = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  useEffect(() => {
    try {
      let marks: SeriesMarkerPrice<Time>[] = [];
      // (right after a switch the chart still holds the candles of the market or interval before: none until the new ones are in)
      if (mine.length && loaded.of === showing) {
        const first = series.dataByIndex(0, MismatchDirection.NearestRight)?.time;
        if (typeof first === 'number') marks = marksOf(mine, interval, first);
      }
      if (made.current) made.current.setMarkers(marks);
      // (made with the first mark: until then the chart carries nothing for this; the marks never change the price scale)
      else if (marks.length) made.current = createSeriesMarkers(series, marks, { autoScale: false });
    } catch {
      /* the chart is being taken down */
    }
  }, [mine, interval, showing, loaded, series]);
  useEffect(
    () => () => {
      try {
        made.current?.detach();
      } catch {
        /* the chart went first */
      }
      made.current = null;
    },
    [series],
  );

  return null;
}
