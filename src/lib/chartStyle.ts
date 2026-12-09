/**
 * How a chart draws its price: the kind of chart (candles, Heikin Ashi, a line…) and its colours.
 *
 * The candlestick series a chart was built with always stays, with the real candles in it: drawings,
 * the liquidation lines, the price scale and the crosshair hang on it. For the kinds a candlestick
 * series can't draw (bars, lines, Heikin Ashi) it is made invisible and a second series draws the price
 * in its place, under it. The label on the price axis is always the real last price, whatever the kind:
 * a Heikin Ashi candle's close is an average, not what the market traded at.
 *
 * On the desktop the kind is each chart window's own (kept with the window); the phone has one chart and
 * remembers its kind here. The colours are the same on every chart. All of it lives in this browser's storage.
 */
import {
  AreaSeries,
  BarSeries,
  BaselineSeries,
  CandlestickSeries,
  LineSeries,
  LineStyle,
  LineType,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type SeriesType,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { Candle } from './binance';
import { createStore } from './store';
import { alpha, DOWN, UP } from './theme';

export type ChartType = 'candles' | 'hollow' | 'heikin' | 'bars' | 'line' | 'step' | 'area' | 'baseline';

export const CHART_TYPES: { id: ChartType; label: string; hint: string }[] = [
  { id: 'candles', label: 'Candles', hint: 'Japanese candlesticks' },
  { id: 'hollow', label: 'Hollow', hint: 'Hollow candles: a rising candle is drawn empty' },
  { id: 'heikin', label: 'Heikin Ashi', hint: 'Averaged candles that smooth the trend (the price label stays the real price)' },
  { id: 'bars', label: 'Bars', hint: 'Open · high · low · close bars' },
  { id: 'line', label: 'Line', hint: 'A straight line from close to close' },
  { id: 'step', label: 'Step line', hint: 'Each close held flat until the next' },
  { id: 'area', label: 'Area', hint: 'A line with the area under it filled' },
  { id: 'baseline', label: 'Baseline', hint: 'Green above, red below the price at the left edge of the chart' },
];
const isType = (v: unknown): v is ChartType => CHART_TYPES.some((t) => t.id === v);

export interface ChartColors {
  /** a candle that closed higher than it opened */
  up: string;
  /** a candle that closed lower */
  down: string;
  /** line and area charts */
  line: string;
}
export const DEFAULT_COLORS: ChartColors = { up: UP, down: DOWN, line: '#e6edf3' };

export const COLOR_PRESETS: { label: string; up: string; down: string }[] = [
  { label: 'Green / red', up: UP, down: DOWN },
  { label: 'Teal / red', up: '#26a69a', down: '#ef5350' },
  { label: 'Blue / red', up: '#2f81f7', down: '#f0524f' },
  { label: 'Blue / orange', up: '#3b9eff', down: '#ff9f1c' },
  { label: 'White / grey', up: '#e6edf3', down: '#6e7681' },
  { label: 'Red up / green down', up: DOWN, down: UP },
];

const LS = 'term.chart.style.v1';
const HEX = /^#[0-9a-f]{6}$/i;
function load(): { type: ChartType; colors: ChartColors } {
  try {
    const v = JSON.parse(localStorage.getItem(LS) ?? 'null') as { type?: unknown; colors?: Partial<ChartColors> } | null;
    const c = v?.colors ?? {};
    const hex = (x: unknown, d: string) => (typeof x === 'string' && HEX.test(x) ? x : d);
    return { type: isType(v?.type) ? v.type : 'candles', colors: { up: hex(c.up, DEFAULT_COLORS.up), down: hex(c.down, DEFAULT_COLORS.down), line: hex(c.line, DEFAULT_COLORS.line) } };
  } catch {
    return { type: 'candles', colors: DEFAULT_COLORS };
  }
}
/** the phone chart's kind, and every chart's colours */
export const chartStyle = createStore(load());
const save = () => {
  try {
    localStorage.setItem(LS, JSON.stringify(chartStyle.get()));
  } catch {
    /* private mode: for this visit only */
  }
};
export function setPhoneChartType(type: ChartType) {
  chartStyle.set({ type });
  save();
}
export function setChartColors(colors: Partial<ChartColors>) {
  chartStyle.set((s) => ({ colors: { ...s.colors, ...colors } }));
  save();
}
/** a chart window's own kind (candles until one is picked) */
export const chartTypeOf = (own: unknown): ChartType => (isType(own) ? own : 'candles');

/* ---------------- Heikin Ashi ---------------- */

interface Ohlc {
  open: number;
  high: number;
  low: number;
  close: number;
}
/** one Heikin Ashi candle from the real candle and the Heikin Ashi candle before it */
function heikin(c: Candle, prev: Ohlc | undefined): Ohlc {
  const close = (c.open + c.high + c.low + c.close) / 4;
  const open = prev ? (prev.open + prev.close) / 2 : (c.open + c.close) / 2;
  return { open, close, high: Math.max(c.high, open, close), low: Math.min(c.low, open, close) };
}

/* ---------------- the series ---------------- */

const CLEAR = 'rgba(0,0,0,0)';
/** kinds the chart's own candlestick series draws itself */
const OWN: ChartType[] = ['candles', 'hollow'];

/**
 * Draws a chart's price in the chosen kind and colours. The chart keeps giving its real candles to its
 * candlestick series as before, and tells this about the same changes (setData / update).
 */
export class PriceStyle {
  private chart: IChartApi;
  private main: ISeriesApi<'Candlestick'>;
  private time: (ms: number) => UTCTimestamp;
  private type: ChartType = 'candles';
  private colors: ChartColors = DEFAULT_COLORS;
  private over: ISeriesApi<SeriesType> | null = null;
  private overType: ChartType | null = null;
  /** the real last price on the price axis (kinds other than plain candles) */
  private last: IPriceLine | null = null;
  private ha: Ohlc[] = [];
  private cs: Candle[] = [];
  private offRange: (() => void) | null = null;

  constructor(chart: IChartApi, main: ISeriesApi<'Candlestick'>, time: (ms: number) => UTCTimestamp) {
    this.chart = chart;
    this.main = main;
    this.time = time;
  }

  /** Change the kind and / or the colours; `cs` is what the chart shows right now. */
  set(type: ChartType, colors: ChartColors, cs: Candle[]) {
    this.type = type;
    this.colors = colors;
    const { up, down } = colors;
    const plain = type === 'candles';
    // the chart's own series: candles as ever, hollow candles, or invisible under another series
    this.main.applyOptions(
      OWN.includes(type)
        ? { upColor: type === 'hollow' ? CLEAR : up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: type === 'hollow', borderUpColor: up, borderDownColor: down, lastValueVisible: plain, priceLineVisible: plain }
        : { upColor: CLEAR, downColor: CLEAR, wickUpColor: CLEAR, wickDownColor: CLEAR, borderVisible: false, lastValueVisible: false, priceLineVisible: false },
    );
    if (this.over && this.overType !== type) this.dropOver();
    if (!OWN.includes(type) && !this.over) this.addOver();
    else if (this.over) this.over.applyOptions(this.overOptions());
    if (plain && this.last) {
      this.main.removePriceLine(this.last);
      this.last = null;
    }
    this.setData(cs);
  }

  /** The chart was given all its candles again. */
  setData(cs: Candle[]) {
    this.cs = cs;
    if (this.over) {
      // (the number of decimals is the chart's)
      this.over.applyOptions({ priceFormat: this.main.options().priceFormat });
      if (this.type === 'heikin') {
        this.ha = [];
        for (let i = 0; i < cs.length; i++) this.ha.push(heikin(cs[i], this.ha[i - 1]));
      }
      this.over.setData(cs.map((_, i) => this.point(i)) as never);
      this.rebase();
    }
    this.mark();
  }

  /** Candle `i` changed: the newest, a new one after it, or (`settled`) the one before the newest. */
  update(cs: Candle[], i: number, settled = false) {
    this.cs = cs;
    if (this.over && i >= 0 && i < cs.length) {
      if (this.type === 'heikin') {
        this.ha.length = Math.min(this.ha.length, cs.length);
        this.ha[i] = heikin(cs[i], this.ha[i - 1]);
        // (the candle after it opens at this one's middle)
        if (settled && i + 1 < cs.length) this.ha[i + 1] = heikin(cs[i + 1], this.ha[i]);
      }
      if (settled) {
        this.over.update(this.point(i) as never, true);
        if (this.type === 'heikin' && i + 1 < cs.length) this.over.update(this.point(i + 1) as never);
      } else this.over.update(this.point(i) as never);
    }
    if (!settled) this.mark();
  }

  /** The chart's number of decimals changed. */
  syncFormat() {
    this.over?.applyOptions({ priceFormat: this.main.options().priceFormat });
  }

  destroy() {
    this.dropOver();
    if (this.last) this.main.removePriceLine(this.last);
    this.last = null;
  }

  private overOptions(): Record<string, unknown> {
    const { up, down, line } = this.colors;
    const base = { lastValueVisible: false, priceLineVisible: false, priceFormat: this.main.options().priceFormat };
    switch (this.type) {
      case 'heikin':
        return { ...base, upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false };
      case 'bars':
        return { ...base, upColor: up, downColor: down, thinBars: false };
      case 'area':
        return { ...base, lineColor: line, topColor: alpha(line, 0.32), bottomColor: alpha(line, 0.02), lineWidth: 2 };
      case 'baseline':
        return { ...base, topLineColor: up, topFillColor1: alpha(up, 0.3), topFillColor2: alpha(up, 0.03), bottomLineColor: down, bottomFillColor1: alpha(down, 0.03), bottomFillColor2: alpha(down, 0.3), lineWidth: 2 };
      default:
        return { ...base, color: line, lineWidth: 2, lineType: this.type === 'step' ? LineType.WithSteps : LineType.Simple };
    }
  }

  private addOver() {
    const def = this.type === 'heikin' ? CandlestickSeries : this.type === 'bars' ? BarSeries : this.type === 'area' ? AreaSeries : this.type === 'baseline' ? BaselineSeries : LineSeries;
    const over = this.chart.addSeries(def as never, this.overOptions() as never) as ISeriesApi<SeriesType>;
    // under the chart's own series, so drawings and lines on that one stay on top
    over.setSeriesOrder(0);
    this.over = over;
    this.overType = this.type;
    if (this.type === 'baseline') {
      const onRange = () => this.rebase();
      this.chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
      this.offRange = () => this.chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
    }
  }

  private dropOver() {
    this.offRange?.();
    this.offRange = null;
    if (this.over) this.chart.removeSeries(this.over);
    this.over = null;
    this.overType = null;
    this.ha = [];
  }

  private point(i: number) {
    const c = this.cs[i];
    const time = this.time(c.time);
    if (this.type === 'heikin') return { time, ...this.ha[i] };
    if (this.type === 'bars') return { time, open: c.open, high: c.high, low: c.low, close: c.close };
    return { time, value: c.close };
  }

  /** baseline: measured from the first candle in view */
  private rebase() {
    if (this.type !== 'baseline' || !this.over || !this.cs.length) return;
    const r = this.chart.timeScale().getVisibleLogicalRange();
    const i = Math.max(0, Math.min(this.cs.length - 1, Math.ceil(r?.from ?? 0)));
    const price = this.cs[i].open;
    const now = (this.over.options() as { baseValue?: { price?: number } }).baseValue?.price;
    if (now !== price) this.over.applyOptions({ baseValue: { type: 'price', price } } as never);
  }

  /** the real last price on the price axis */
  private mark() {
    if (this.type === 'candles') return;
    const c = this.cs[this.cs.length - 1];
    if (!c) return;
    const lineKind = this.type === 'line' || this.type === 'step' || this.type === 'area';
    const color = lineKind ? this.colors.line : c.close >= c.open ? this.colors.up : this.colors.down;
    const opts = { price: c.close, color, lineWidth: 1 as const, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: '' };
    if (this.last) this.last.applyOptions(opts);
    else this.last = this.main.createPriceLine(opts);
  }
}

/** a volume bar's colour base: the candle's own */
export const candleColor = (c: Candle, colors: ChartColors) => (c.close >= c.open ? colors.up : colors.down);
