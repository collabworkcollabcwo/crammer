import { IconChartCandle, IconFocusCentered, IconMathFunction, IconSearch, IconWallet, IconX } from '@tabler/icons-react';
import { CandlestickSeries, ColorType, createChart, CrosshairMode, HistogramSeries, LineSeries, LineStyle, type IChartApi, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { fetchKlines, fetchPairKlines, pairCross, ratioCandle, sourceLabel, streamKlines, streamTradeBars, uses1sTrades, type Candle } from '../lib/binance';
import { fmtPct, fmtPrice, fmtTime, fmtUsd } from '../lib/format';
import { computeIndicator, DEFAULT_INDICATORS, IND_DEFS, indLabel, knownSpecs, makeSpec, searchIndicators, type IndSpec, type IndType } from '../lib/indicators';
import { market, setOiExtra, useTicker, watchLive } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { binanceWait, loadingText, loadProblem } from '../lib/binanceGate';
import { useStore } from '../lib/store';
import { INTERVAL_LABEL, INTERVAL_MS, INTERVALS, isPair, isSpotInterval, meta, pairParts, useMyCoins, type Coin, type Interval, isBybitSymbol, pairScale } from '../lib/symbols';
import { alpha, BG, BORDER, DOWN, GRID, MONO, MUTED, toChartTime, UP } from '../lib/theme';
import { LOOKBACK, VERDICT_INFO, verdictText, verdictTone, volumeStats, type VolStat } from '../lib/volume';
import { followPrice, offerCandle } from '../lib/livePrice';
import { candleColor, chartStyle, PriceStyle, setPhoneChartType, type ChartColors, type ChartType } from '../lib/chartStyle';
import { ChartStyleBody } from '../components/ChartStyleMenu';
import { useBack } from './back';
import { CopyCA } from '../components/CopyCA';
import { Chips, CoinSheet, Pct, Star, tap } from './shared';
import { PaperAccount, PaperBook } from '../components/PaperBook';
import { PaperLines } from '../components/PaperLines';
import { PaperMarks } from '../components/PaperMarks';
import { PaperTicket } from '../components/PaperTicket';
import { keepLiqPreview, usePaper } from '../lib/paper';
import { mToast } from './toast';

/*
 * The phone chart. It is the same chart as the desktop one (src/windows/ChartWindow.tsx):
 * same timeframes, same indicators and search, same labelled lines, same legend, same volume
 * colouring. Only the controls around it are laid out for a thumb.
 */

const TFS = INTERVALS.map((id) => ({ id, label: INTERVAL_LABEL[id] }));
/** candles shown at once — fewer than on a wide screen so they stay readable */
const BARS = 70;
const LS_INDS = 'term.m.inds';
const LS_IV = 'term.m.iv';

const tm = (ms: number) => toChartTime(ms) as UTCTimestamp;

function loadSpecs(): IndSpec[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_INDS) ?? 'null');
    if (Array.isArray(raw)) return knownSpecs(raw);
  } catch {
    /* fall through to the defaults */
  }
  return DEFAULT_INDICATORS();
}

function loadInterval(): Interval {
  const saved = localStorage.getItem(LS_IV) as Interval | null;
  return saved && INTERVALS.includes(saved) ? saved : '15m';
}

function volColor(c: Candle, s: VolStat | undefined, colors: ChartColors) {
  const base = candleColor(c, colors);
  if (!s) return alpha(base, 0.45);
  if (s.rvol >= 1.3) return alpha(base, 0.95); // good / heavy volume
  if (s.rvol < 0.7) return alpha(base, 0.22); // thin volume
  return alpha(base, 0.5);
}

interface Legend {
  c: Candle;
  stat?: VolStat;
}

export function MChart({ coin, onCoin }: { coin: Coin; onCoin: (c: Coin) => void }) {
  const [interval, setIv] = useState<Interval>(loadInterval);
  const [specs, setSpecs] = useState<IndSpec[]>(loadSpecs);
  const [legend, setLegend] = useState<Legend | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** bumped to load again after a problem that waiting can fix */
  const [retry, setRetry] = useState(0);
  // while Binance has asked to pause, the loading text counts down
  const waitUntil = useStore(binanceWait, (st) => st.until);
  const [waitNow, setWaitNow] = useState(Date.now());
  useEffect(() => {
    if (waitUntil <= Date.now()) return;
    const t = setInterval(() => setWaitNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [waitUntil]);
  const [source, setSource] = useState('Binance Perp');
  const [searching, setSearching] = useState(false);
  const [indOpen, setIndOpen] = useState(false);
  /** the kind of chart (candles, Heikin Ashi, line…) and the colours: the "Style" sheet */
  const [styleOpen, setStyleOpen] = useState(false);
  /** paper trading: the order form and the account, as a sheet */
  const [tradeOpen, setTradeOpen] = useState(false);
  /** whether anything is open in the paper account (a position, a waiting order): a dot on the Trade button */
  const paperOpen = usePaper((p) => Object.keys(p.acc.positions).length + p.acc.orders.length > 0);
  /** the chart once it exists: the paper-trading lines are drawn on it */
  const [made, setMade] = useState<{ chart: IChartApi; candles: ISeriesApi<'Candlestick'>; host: HTMLElement } | null>(null);
  const stylePrefs = useStore(chartStyle, (st) => st);
  const chartType = stylePrefs.type;
  const colors = stylePrefs.colors;
  const colorsRef = useRef(colors);
  const styleRef = useRef<PriceStyle | null>(null);

  const t = useTicker(coin);
  const funding = useStore(market, (s) => s.funding[coin]);
  const oi = useStore(market, (s) => s.oi[coin]);
  const supply = useSupply();
  const myCoins = useMyCoins();
  const pills = myCoins.includes(coin) ? myCoins : [coin, ...myCoins];

  const specsKey = useMemo(() => specs.map((x) => `${x.id}:${x.type}:${x.period}:${x.color}`).join('|'), [specs]);
  const addIndicator = (type: IndType, period: number) => {
    setSpecs((cur) => (cur.some((x) => x.type === type && x.period === period) ? cur : [...cur, makeSpec(type, period, cur)]));
  };
  const removeIndicator = (id: string) => setSpecs((cur) => cur.filter((x) => x.id !== id));
  const setColor = (id: string, color: string) => setSpecs((cur) => cur.map((x) => (x.id === id ? { ...x, color } : x)));

  const el = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<{ candles: ISeriesApi<'Candlestick'>; vol: ISeriesApi<'Histogram'> } | null>(null);
  const dataRef = useRef<{ candles: Candle[]; stats: Map<number, VolStat>; byTime: Map<number, Candle> }>({ candles: [], stats: new Map(), byTime: new Map() });
  /** live indicator series + their latest computed output */
  const indRef = useRef<{ spec: IndSpec; series: ISeriesApi<'Line' | 'Histogram'>[]; out: ReturnType<typeof computeIndicator> | null }[]>([]);
  const applyIndRef = useRef<(full: boolean, prev?: boolean) => void>(() => {});
  const lastLegend = useRef<Legend | null>(null);

  useEffect(() => localStorage.setItem(LS_IV, interval), [interval]);
  useEffect(() => localStorage.setItem(LS_INDS, JSON.stringify(specs)), [specs]);
  // this chart's price follows every trade (pairs: both coins)
  useEffect(() => watchLive(pairParts(coin) ?? [coin]), [coin]);
  // open interest is only polled for coins somebody is looking at
  useEffect(() => {
    setOiExtra([coin]);
    return () => setOiExtra([]);
  }, [coin]);

  /* ---- chart, created once ---- */
  useEffect(() => {
    const chart = createChart(el.current!, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: BG }, textColor: MUTED, fontFamily: MONO, fontSize: 10, attributionLogo: false },
      grid: { vertLines: { color: GRID }, horzLines: { color: GRID } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: '#3a4350', labelBackgroundColor: '#2a313b' }, horzLine: { color: '#3a4350', labelBackgroundColor: '#2a313b' } },
      rightPriceScale: { borderColor: BORDER },
      timeScale: { borderColor: BORDER, timeVisible: true, secondsVisible: false, rightOffset: 4 },
      // drag sideways = older / newer candles, drag up or down = move the chart up or down (like
      // TradingView: that turns auto-fit off; ⤢ or a double tap on the price scale turns it back on); pinch zooms
      handleScroll: { vertTouchDrag: true, horzTouchDrag: true, pressedMouseMove: true, mouseWheel: true },
      handleScale: { pinch: true, axisPressedMouseMove: true, mouseWheel: true },
      kineticScroll: { touch: true, mouse: false },
    });
    const candles = chart.addSeries(CandlestickSeries, { upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: DOWN });
    candles.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.26 } });
    const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    seriesRef.current = { candles, vol };
    styleRef.current = new PriceStyle(chart, candles, tm);
    chartRef.current = chart;
    setMade({ chart, candles, host: el.current! });

    chart.subscribeCrosshairMove((param) => {
      const d = dataRef.current;
      if (!param.time) {
        setLegend(lastLegend.current);
        return;
      }
      const c = d.byTime.get(param.time as number);
      if (c) setLegend({ c, stat: d.stats.get(c.time) });
    });

    // indicators: (re)compute and push to their series
    applyIndRef.current = (full: boolean, prev = false) => {
      const cs = dataRef.current.candles;
      if (!cs.length) return;
      const times = cs.map((c) => tm(c.time));
      const last = cs.length - 1;
      for (const ind of indRef.current) {
        const out = computeIndicator(ind.spec, cs);
        ind.out = out;
        const lines = out.hist ? [out.hist, ...out.lines] : out.lines;
        lines.forEach((vals, li) => {
          const ser = ind.series[li];
          if (!ser) return;
          const pt = (i: number) => {
            const v = vals[i];
            if (v == null) return { time: times[i] };
            if (out.hist && li === 0) return { time: times[i], value: v, color: alpha(v >= 0 ? UP : DOWN, 0.6) };
            return { time: times[i], value: v };
          };
          if (full) ser.setData(vals.map((_, i) => pt(i)));
          else {
            // (prev: the candle before the newest got its final numbers)
            if (prev && last > 0 && vals[last - 1] != null) ser.update(pt(last - 1), true);
            if (vals[last] != null) ser.update(pt(last));
          }
        });
      }
    };

    /*
     * Up / down drags. The chart library ignores them while the price range fits itself to the candles,
     * so a drag that is mostly vertical takes the range over: auto-fit off, then the range follows the finger.
     */
    const host = el.current!;
    let drag: { x: number; y: number; mode: 'wait' | 'vert' | 'horz'; range: { from: number; to: number } | null; perPx: number } | null = null;
    const onStart = (e: TouchEvent) => {
      // (a finger on a paper-trading tag drags that line, not the chart)
      if (e.touches.length !== 1 || (e.target as Element | null)?.closest?.('.pl-layer')) {
        drag = null; // pinch: the library's
        return;
      }
      const t = e.touches[0];
      const r = host.getBoundingClientRect();
      // the price scale keeps its own drag (stretch), and indicator panes below don't move the candles
      const onScale = t.clientX > r.right - candles.priceScale().width();
      const inCandles = t.clientY - r.top < (chart.panes()[0]?.getHeight() ?? r.height);
      drag = onScale || !inCandles ? null : { x: t.clientX, y: t.clientY, mode: 'wait', range: null, perPx: 0 };
    };
    const onMove = (e: TouchEvent) => {
      if (!drag || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - drag.x;
      const dy = e.touches[0].clientY - drag.y;
      if (drag.mode === 'wait') {
        if (Math.hypot(dx, dy) < 8) return;
        drag.mode = Math.abs(dy) > Math.abs(dx) ? 'vert' : 'horz';
        if (drag.mode === 'vert') {
          const ps = candles.priceScale();
          const a = candles.coordinateToPrice(0);
          const b = candles.coordinateToPrice(100);
          drag.range = ps.getVisibleRange();
          if (a == null || b == null || !drag.range) {
            drag = null;
            return;
          }
          drag.perPx = (a - b) / 100;
          ps.setAutoScale(false);
          ps.setVisibleRange(drag.range); // keep the view exactly where it was
        }
      }
      if (drag.mode !== 'vert' || !drag.range) return;
      e.stopPropagation(); // the library mustn't also slide the candles sideways
      const shift = dy * drag.perPx;
      candles.priceScale().setVisibleRange({ from: drag.range.from + shift, to: drag.range.to + shift });
    };
    const onEnd = () => {
      drag = null;
    };
    host.addEventListener('touchstart', onStart, { capture: true, passive: true });
    host.addEventListener('touchmove', onMove, { capture: true, passive: true });
    host.addEventListener('touchend', onEnd, { capture: true });
    host.addEventListener('touchcancel', onEnd, { capture: true });

    return () => {
      host.removeEventListener('touchstart', onStart, { capture: true });
      host.removeEventListener('touchmove', onMove, { capture: true });
      host.removeEventListener('touchend', onEnd, { capture: true });
      host.removeEventListener('touchcancel', onEnd, { capture: true });
      setMade(null);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      indRef.current = [];
      styleRef.current = null;
    };
  }, []);

  /* ---- the kind of chart and its colours ---- */
  useEffect(() => {
    colorsRef.current = colors;
    const s = seriesRef.current;
    if (!s) return;
    const data = dataRef.current;
    styleRef.current?.set(chartType, colors, data.candles);
    // (the volume bars are the candles' colours)
    s.vol.setData(data.candles.map((c) => ({ time: tm(c.time), value: c.quoteVolume, color: volColor(c, data.stats.get(c.time), colors) })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartType, colors.up, colors.down, colors.line]);

  /* ---- build indicator series when the list changes ---- */
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    for (const ind of indRef.current) ind.series.forEach((x) => chart.removeSeries(x));
    for (let i = chart.panes().length - 1; i >= 1; i--) chart.removePane(i);
    let pane = 0;
    // every line carries its name on the price axis, e.g. "EMA 200  58,123.4"
    const line = (color: string, paneIndex: number, title = '', width: 1 | 2 = 1, style: LineStyle = LineStyle.Solid) =>
      chart.addSeries(LineSeries, { color, title, lineWidth: width, lineStyle: style, priceLineVisible: false, lastValueVisible: !!title, crosshairMarkerVisible: false }, paneIndex);
    indRef.current = specs.map((spec) => {
      const def = IND_DEFS[spec.type];
      const p = def.pane ? ++pane : 0;
      let series: ISeriesApi<'Line' | 'Histogram'>[] = [];
      const name = indLabel(spec);
      if (spec.type === 'bb') series = [line(spec.color, 0, name), line(alpha(spec.color, 0.6), 0, 'BB up', 1, LineStyle.Dashed), line(alpha(spec.color, 0.6), 0, 'BB low', 1, LineStyle.Dashed)];
      else if (spec.type === 'macd') {
        const hist = chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, p);
        series = [hist, line(spec.color, p, 'MACD'), line('#f97316', p, 'Signal')];
      } else if (spec.type === 'rsi') {
        const r = line(spec.color, p, name);
        r.applyOptions({ autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }) });
        [70, 30].forEach((lvl) => r.createPriceLine({ price: lvl, color: '#5b6472', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: '' }));
        r.createPriceLine({ price: 50, color: '#2a313b', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' });
        series = [r];
      } else series = [line(spec.color, 0, name, spec.period >= 200 ? 2 : 1)];
      return { spec, series, out: null };
    });
    chart.panes().forEach((pn, i) => pn.setStretchFactor(i === 0 ? 2.5 : 1));
    applyIndRef.current(true);
    setLegend((l) => (l ? { ...l } : l));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specsKey]);

  /* ---- load data + live stream on coin/interval change ---- */
  useEffect(() => {
    const s = seriesRef.current!;
    const chart = chartRef.current!;
    const m = meta(coin);
    chart.applyOptions({ timeScale: { secondsVisible: isSpotInterval(interval) } });
    let cancelled = false;
    let stopWs: (() => void) | null = null;
    let stopLive: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let loadingOlder = false;
    let exhausted = false;
    setLoading(true);
    setError(null);

    /** `keep`: the legend stays on the candle it is showing (the one under the finger) */
    const redrawAll = (keep = false) => {
      const data = dataRef.current;
      const cs = data.candles;
      const stats = volumeStats(cs, interval);
      data.stats = new Map(stats.map((x) => [x.time, x]));
      data.byTime = new Map(cs.map((c) => [tm(c.time), c]));
      s.candles.setData(cs.map((c) => ({ time: tm(c.time), open: c.open, high: c.high, low: c.low, close: c.close })));
      styleRef.current?.setData(cs);
      s.vol.setData(cs.map((c) => ({ time: tm(c.time), value: c.quoteVolume, color: volColor(c, data.stats.get(c.time), colorsRef.current) })));
      applyIndRef.current(true);
      const last = cs[cs.length - 1];
      if (last) {
        lastLegend.current = { c: last, stat: data.stats.get(last.time) };
        setLegend((cur) => {
          const same = keep && cur ? data.byTime.get(tm(cur.c.time)) : undefined;
          return same && same !== last ? { c: same, stat: data.stats.get(same.time) } : lastLegend.current;
        });
      }
    };
    // candles put in the middle of the chart are drawn in one go (a run of them arrives together)
    let redrawTimer: ReturnType<typeof setTimeout> | undefined;
    const redrawSoon = () => {
      redrawTimer ??= setTimeout(() => {
        redrawTimer = undefined;
        if (!cancelled) redrawAll(true);
      }, 0);
    };

    // a pair (ETH/BTC) is charted as the ratio of the two USDT perps
    const pair = pairParts(coin);
    const symA = meta(pair ? pair[0] : coin).binance;
    const symB = pair ? meta(pair[1]).binance : '';
    if (pair && isSpotInterval(interval)) {
      setLoading(false);
      setError(`${INTERVAL_LABEL[interval]} charts aren’t available for pairs — pick 1m or higher`);
      return () => {
        dataRef.current = { candles: [], stats: new Map(), byTime: new Map() };
      };
    }
    const scale = pairScale(coin);
    const load = (n: number, endTime?: number) =>
      pair ? fetchPairKlines(symA, symB, interval, n, endTime, scale) : fetchKlines(symA, interval, n, endTime).then((candles) => ({ candles, lastA: undefined, lastB: undefined }));

    // as much history as Binance gives in one go: the EMA 200 needs it to match TradingView (with ~700
    // candles a daily EMA 200 is still up to 0.8% off), and a 1m chart then covers the whole UTC day for VWAP
    const limit = 1500;
    load(limit)
      .then(({ candles: cs, lastA, lastB }) => {
        if (cancelled) return;
        dataRef.current.candles = cs;
        // precision from the coin, or from the value for pairs and coins without one (ETH/BTC ≈ 0.03, PEPE ≈ 0.00001)
        const px = cs[cs.length - 1]?.close ?? 1;
        const dp = (!pair && m.priceDecimals) || (px >= 1000 ? 1 : px >= 10 ? 3 : px >= 0.1 ? 4 : px >= 0.001 ? 6 : Math.min(16, Math.ceil(-Math.log10(px)) + 3));
        s.candles.applyOptions({ priceFormat: { type: 'price', precision: dp, minMove: 1 / 10 ** dp } });
        redrawAll();
        // dragging the price axis switches auto-scale off — without this, a new coin
        // (say SOL at 70 after BTC at 58,000) would be drawn far off-screen
        s.candles.priceScale().applyOptions({ autoScale: true });
        const n = cs.length;
        chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - BARS), to: n + 4 });
        setLoading(false);

        const applyCandle = (c: Candle) => {
          const data = dataRef.current;
          const arr = data.candles;
          const last = arr[arr.length - 1];
          if (last && c.time < last.time) {
            // The exchange's last word on a candle that is no longer the newest: it takes those numbers.
            // Mostly the one before the newest (the next was started by a trade that got here first).
            // After the app was asleep, or right after loading, it can be further back, or a candle the
            // chart has nothing for yet (the newest price was put on the chart ahead of them).
            let i = arr.length - 2;
            while (i >= 0 && arr[i].time > c.time) i--;
            const old = i >= 0 && arr[i].time === c.time ? arr[i] : null;
            c = { ...c, closed: true, merge: false, ...(old && c.merge ? { open: old.open, high: Math.max(old.high, c.high), low: Math.min(old.low, c.low) } : null) };
            if (!old || i < arr.length - 2 || redrawTimer) {
              if (old) arr[i] = c;
              else arr.splice(i + 1, 0, c);
              redrawSoon();
              return;
            }
            arr[i] = c;
            const t = tm(c.time);
            data.byTime.set(t, c);
            const lb = LOOKBACK[interval];
            if (i >= lb) {
              const st = volumeStats(arr.slice(i - lb, i + 1), interval)[0];
              if (st) data.stats.set(c.time, st);
            }
            s.candles.update({ time: t, open: c.open, high: c.high, low: c.low, close: c.close }, true);
            styleRef.current?.update(arr, i, true);
            s.vol.update({ time: t, value: c.quoteVolume, color: volColor(c, data.stats.get(c.time), colorsRef.current) }, true);
            applyIndRef.current(false, true);
            setLegend((cur) => (cur && cur.c.time === c.time ? { c, stat: data.stats.get(c.time) } : cur));
            return;
          }
          if (c.merge && last && c.time === last.time) c = { ...c, open: last.open, high: Math.max(last.high, c.high), low: Math.min(last.low, c.low) };
          if (last && c.time === last.time) arr[arr.length - 1] = c;
          else if (!last || c.time > last.time) {
            if (last) last.closed = true;
            arr.push(c);
          } else return;
          const time = tm(c.time);
          data.byTime.set(time, c);
          // RVOL for the live bar
          const lb = LOOKBACK[interval];
          if (arr.length > lb) {
            const st = volumeStats(arr.slice(-lb - 1), interval)[0];
            if (st) data.stats.set(c.time, st);
          }
          s.candles.update({ time, open: c.open, high: c.high, low: c.low, close: c.close });
          styleRef.current?.update(arr, arr.length - 1);
          s.vol.update({ time, value: c.quoteVolume, color: volColor(c, data.stats.get(c.time), colorsRef.current) });
          applyIndRef.current(false);
          lastLegend.current = { c, stat: data.stats.get(c.time) };
          setLegend((cur) => (!cur || cur.c.time === c.time || cur.c.time === last?.time ? lastLegend.current : cur));
        };

        // away for so long that the candles made meanwhile can't be fetched in one go: load the chart afresh
        const reload = () => {
          if (!cancelled) setRetry((n) => n + 1);
        };
        // where the loaded history ends (noted now: the live price can start the next candle at once)
        const loadedTo = cs[cs.length - 1]?.time;
        // the newest candle and the price in the title are one number (lib/livePrice.ts)
        const live = followPrice({ coin, interval, last: () => dataRef.current.candles[dataRef.current.candles.length - 1], show: applyCandle });
        stopLive = live.stop;
        if (pair) {
          // two live candle streams → one ratio candle
          const cross = pairCross(symA, symB);
          setSource(cross ? `Binance ${cross}` : isBybitSymbol(symA) || isBybitSymbol(symB) ? 'ratio of perps' : 'ratio of Binance perps');
          let a = lastA;
          let b = lastB;
          const join = () => {
            if (!cancelled && a && b && a.time === b.time) live.feed({ ...ratioCandle(a, b, scale), merge: true, at: Math.max(a.at ?? 0, b.at ?? 0) || undefined });
          };
          const stopA = streamKlines(
            symA,
            interval,
            (c) => {
              offerCandle(pair[0], c, interval);
              a = c;
              join();
            },
            lastA?.time,
            reload,
          );
          const stopB = streamKlines(
            symB,
            interval,
            (c) => {
              offerCandle(pair[1], c, interval);
              b = c;
              join();
            },
            lastB?.time,
            reload,
          );
          stopWs = () => {
            stopA();
            stopB();
          };
        } else if (isSpotInterval(interval) && uses1sTrades(m.binance)) {
          // a perp without 1s candles of its own: the seconds candles (1s, 15s) are built from its trades
          setSource(sourceLabel(m.binance, interval));
          stopWs = streamTradeBars(
            m.binance,
            INTERVAL_MS[interval],
            // the candle a trade belongs to: the newest, or the one before
            (time) => dataRef.current.candles.slice(-3).find((c) => c.time === time),
            (c) => {
              if (!cancelled) live.feed(c);
            },
          );
        } else {
          setSource(sourceLabel(m.binance, interval));
          stopWs = streamKlines(
            m.binance,
            interval,
            (c) => {
              if (!cancelled) live.feed(c);
            },
            loadedTo,
            reload,
          );
        }
      })
      .catch((e) => {
        if (cancelled) return;
        // plain words, and a fresh try on its own when waiting can help (busy exchange, connection blip)
        const p = loadProblem(e, coin);
        setError(p.text);
        if (p.retry) retryTimer = setTimeout(() => !cancelled && setRetry((n) => n + 1), 15_000);
      });

    // scroll-back: load older candles when the user reaches the left edge
    const onRange = (r: { from: number; to: number } | null) => {
      if (!r || r.from > 30 || loadingOlder || exhausted || cancelled) return;
      const data = dataRef.current;
      if (!data.candles.length) return;
      loadingOlder = true;
      load(1000, data.candles[0].time - 1)
        .then(({ candles: older }) => {
          if (cancelled) return;
          if (!older.length) {
            exhausted = true;
            return;
          }
          const range = chart.timeScale().getVisibleLogicalRange();
          const prev = data.candles;
          data.candles = [...older.filter((c) => c.time < prev[0].time), ...prev];
          try {
            redrawAll();
          } catch {
            // never leave the chart half-updated: put back what was showing and stop asking for more
            data.candles = prev;
            exhausted = true;
            redrawAll();
            return;
          }
          if (range) chart.timeScale().setVisibleLogicalRange({ from: range.from + older.length, to: range.to + older.length });
        })
        .catch(() => {
          /* try again on the next scroll */
        })
        .finally(() => {
          loadingOlder = false;
        });
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);

    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      clearTimeout(redrawTimer);
      stopWs?.();
      stopLive?.();
      // when the window closes the chart is already gone by now
      if (chartRef.current) chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
      dataRef.current = { candles: [], stats: new Map(), byTime: new Map() };
      lastLegend.current = null;
      setLegend(null);
    };
  }, [coin, interval, retry]);

  const fit = () => {
    seriesRef.current?.candles.priceScale().applyOptions({ autoScale: true });
    const n = dataRef.current.candles.length;
    chartRef.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - BARS), to: n + 4 });
  };

  const lg = legend;
  const chg = lg ? ((lg.c.close - lg.c.open) / lg.c.open) * 100 : 0;
  const dir = chg >= 0 ? 'up' : 'down';
  const vi = lg?.stat ? VERDICT_INFO[lg.stat.verdict] : null;
  const up = (t?.chgPct ?? 0) >= 0;
  const rangePos = t ? ((t.last - t.low24) / Math.max(1e-12, t.high24 - t.low24)) * 100 : 50;

  return (
    <div className="m-page m-chart-page">
      <header className={`m-chart-head ${up ? 'bg-up' : 'bg-down'}`}>
        <div className="m-coinbar">
          <div className="m-chips m-coinpills">
            {pills.map((p) => (
              <button
                key={p}
                className={`m-chip ${p === coin ? 'on' : ''}`}
                onClick={() => {
                  tap();
                  onCoin(p);
                }}
              >
                {p.replace(/^1000/, '')}
              </button>
            ))}
          </div>
          <button
            className="m-icon-btn"
            aria-label="Search coins"
            onClick={() => {
              tap();
              setSearching(true);
            }}
          >
            <IconSearch size={18} stroke={2} />
          </button>
        </div>
        <div className="m-quote">
          <div>
            <div className="m-quote-name">
              <Star coin={coin} /> <b>{coin}</b>
              <CopyCA key={coin} coin={coin} price={t?.last} said onCopied={tap} />
              <span>{meta(coin).name !== coin ? meta(coin).name : 'Perp'}</span>
            </div>
            <div key={t?.ts} className={`m-quote-px ${t?.tick === 1 ? 'tick-up' : t?.tick === -1 ? 'tick-down' : ''}`}>
              {fmtPrice(coin, t?.last)}
            </div>
          </div>
          <div className="m-quote-side">
            <Pct v={t?.chgPct} big />
            <small>24h</small>
          </div>
        </div>
      </header>

      <div className="m-chart-controls">
        <Chips options={TFS} value={interval} onChange={setIv} className="m-chips-tf" />
      </div>

      {/* RSI / MACD get their own pane under the price — make the chart taller so the candles keep their room */}
      <div className="m-chart" style={{ '--panes': specs.filter((x) => IND_DEFS[x.type].pane).length } as CSSProperties}>
        <div ref={el} className="m-chart-el" />
        {made && !isPair(coin) && <PaperLines chart={made.chart} series={made.candles} host={made.host} coin={coin} onError={mToast} tagH={28} />}
        {made && !isPair(coin) && <PaperMarks series={made.candles} coin={coin} interval={interval} />}
        {lg && (
          <div className="chart-legend">
            <div className="lg-row">
              <span className="lg-sym">
                {pairParts(coin) || meta(coin).src !== 'binance' ? coin : meta(coin).binance} · {INTERVAL_LABEL[interval]} · {source}
              </span>
              <span className="lg-time">{fmtTime(lg.c.time, isSpotInterval(interval))}</span>
            </div>
            <div className="lg-row">
              <span>
                O <b className={dir}>{fmtPrice(coin, lg.c.open)}</b>
              </span>
              <span>
                H <b className={dir}>{fmtPrice(coin, lg.c.high)}</b>
              </span>
              <span>
                L <b className={dir}>{fmtPrice(coin, lg.c.low)}</b>
              </span>
              <span>
                C <b className={dir}>{fmtPrice(coin, lg.c.close)}</b>
              </span>
              <b className={dir}>
                {chg >= 0 ? '▲' : '▼'} {fmtPct(chg)}
              </b>
            </div>
            <div className="lg-row">
              <span>
                Vol <b>{fmtUsd(lg.c.quoteVolume)}</b>
              </span>
              {lg.stat && (
                <>
                  <span>
                    RVOL <b>{lg.stat.rvol.toFixed(2)}×</b>
                    {lg.stat.partial ? <i className="muted"> proj.</i> : null}
                  </span>
                  <span>
                    Buy <b className={Number.isFinite(lg.stat.takerBuyPct) ? (lg.stat.takerBuyPct >= 50 ? 'up' : 'down') : ''}>{Number.isFinite(lg.stat.takerBuyPct) ? `${lg.stat.takerBuyPct.toFixed(0)}%` : '—'}</b>
                  </span>
                  {vi && <span className={`badge tone-${verdictTone(lg.stat)}`}>{verdictText(lg.stat)}</span>}
                </>
              )}
            </div>
            {specs.length > 0 && (
              <div className="lg-row lg-inds">
                {indRef.current.map(({ spec, out }) => {
                  const i = dataRef.current.candles.findIndex((c) => c.time === lg.c.time);
                  const v = out && i >= 0 ? (out.lines[0]?.[i] ?? null) : null;
                  const isPrice = !IND_DEFS[spec.type].pane;
                  return (
                    <span key={spec.id} className="ind-chip" style={{ color: spec.color }}>
                      ━ {indLabel(spec)}
                      <b>{v == null ? '' : isPrice ? fmtPrice(coin, v) : v.toFixed(spec.type === 'rsi' ? 1 : 2)}</b>
                      <button
                        className="ind-x"
                        aria-label={`Remove ${indLabel(spec)}`}
                        onClick={() => {
                          tap();
                          removeIndicator(spec.id);
                        }}
                      >
                        <IconX size={11} stroke={2.5} />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}
        {loading && !error && <div className="m-chart-cover loading">{loadingText(coin, waitNow)}</div>}
        {error && <div className="m-chart-cover err">{error}</div>}
      </div>

      <div className="m-toggles">
        <button
          className={`m-chip m-ind-btn ${indOpen ? 'on' : ''}`}
          onClick={() => {
            tap();
            setIndOpen(true);
          }}
        >
          <IconMathFunction size={16} stroke={2} /> Indicators{specs.length > 0 && <em>{specs.length}</em>}
        </button>
        <button
          className={`m-chip m-style-btn ${styleOpen ? 'on' : ''}`}
          aria-label="Chart type and colours"
          onClick={() => {
            tap();
            setStyleOpen(true);
          }}
        >
          <IconChartCandle size={16} stroke={2} /> Style
        </button>
        <button
          className={`m-chip m-trade-btn ${tradeOpen ? 'on' : ''} ${paperOpen ? 'has' : ''}`}
          aria-label="Paper trading: buy and sell with pretend money"
          onClick={() => {
            tap();
            setTradeOpen(true);
          }}
        >
          <IconWallet size={16} stroke={2} /> Trade
        </button>
        <button
          className="m-chip m-fit-btn"
          aria-label="Re-centre the chart on the latest price"
          onClick={() => {
            tap();
            fit();
          }}
        >
          <IconFocusCentered size={18} stroke={1.9} />
        </button>
      </div>

      <div className="m-stats">
        <div className="m-range">
          <span>
            Low <b>{fmtPrice(coin, t?.low24)}</b>
          </span>
          <div className="m-range-bar">
            <i style={{ left: `${Math.max(0, Math.min(100, rangePos))}%` }} />
          </div>
          <span>
            High <b>{fmtPrice(coin, t?.high24)}</b>
          </span>
        </div>
        <div className="m-stat-grid">
          <div>
            <label>Market cap</label>
            <b>{fmtUsd(marketCap(supply, coin, t?.last))}</b>
          </div>
          <div>
            <label>24h volume</label>
            <b>{fmtUsd(t?.quoteVol24)}</b>
          </div>
          <div>
            <label>Open interest</label>
            <b>{fmtUsd(oi != null && t ? oi * t.last : null)}</b>
          </div>
          <div>
            <label>Funding{funding ? ` / ${funding.hours}h` : ''}</label>
            <b className={funding ? (funding.rate >= 0 ? 'up' : 'down') : ''}>{funding ? `${(funding.rate * 100).toFixed(4)}%` : '—'}</b>
          </div>
        </div>
      </div>

      {searching && (
        <CoinSheet
          onPick={(p) => {
            setSearching(false);
            onCoin(p);
          }}
          onClose={() => setSearching(false)}
        />
      )}
      {indOpen && <IndicatorSheet active={specs} onAdd={addIndicator} onRemove={removeIndicator} onColor={setColor} onClose={() => setIndOpen(false)} />}
      {styleOpen && <StyleSheet type={chartType} onClose={() => setStyleOpen(false)} />}
      {tradeOpen && (
        <TradeSheet
          coin={coin}
          onCoin={onCoin}
          onShow={(c) => {
            // a position or an order was tapped: its chart, with its lines on it
            setTradeOpen(false);
            onCoin(c);
          }}
          onClose={() => setTradeOpen(false)}
        />
      )}
    </div>
  );
}

/** Paper trading on the phone: the account, the order form for the market on the chart, and what is open. */
function TradeSheet({ coin, onCoin, onShow, onClose: done }: { coin: Coin; onCoin: (c: Coin) => void; onShow: (c: Coin) => void; onClose: () => void }) {
  // (the form covers the chart: where the leverage picked here would be liquidated is shown once it is out of the way)
  const [openedAt] = useState(() => Date.now());
  const onClose = () => {
    keepLiqPreview(coin, openedAt);
    done();
  };
  useBack(true, onClose);
  return (
    <div className="m-sheet m-trade">
      <div className="m-sheet-head">
        <b className="m-sheet-title">Paper trading</b>
        <button className="m-sheet-close" onClick={onClose}>
          Done
        </button>
      </div>
      <div className="m-trade-body">
        <div className="pt">
          <PaperAccount />
          <div className="pt-main">
            <PaperTicket coin={coin} onPickCoin={onCoin} />
            <PaperBook onCoin={onShow} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The desktop chart's "Style" menu as a sheet: the kind of chart and the colours. The chart behind it changes as they are picked. */
function StyleSheet({ type, onClose }: { type: ChartType; onClose: () => void }) {
  useBack(true, onClose);
  return (
    <>
      {/* (the chart stays in view above the sheet; a tap on it closes the sheet) */}
      <div className="m-style-scrim" onClick={onClose} />
      <div className="m-sheet m-style-sheet">
        <div className="m-sheet-head">
          <b className="m-sheet-title">Chart style</b>
          <button className="m-sheet-close" onClick={onClose}>
            Done
          </button>
        </div>
        <div className="m-style-body">
          <ChartStyleBody
            type={type}
            onType={(t) => {
              tap();
              setPhoneChartType(t);
            }}
          />
        </div>
      </div>
    </>
  );
}

/** The desktop "ƒx Indicators" search, as a full-screen sheet: same search, same results, same list of what's on the chart. */
function IndicatorSheet({ active, onAdd, onRemove, onColor, onClose }: { active: IndSpec[]; onAdd: (t: IndType, p: number) => void; onRemove: (id: string) => void; onColor: (id: string, c: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  useBack(true, onClose);
  const results = searchIndicators(q);
  return (
    <div className="m-sheet">
      <div className="m-sheet-head">
        <input
          className="m-search"
          placeholder="Search: EMA 200, RSI, VWAP…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !results[0]) return;
            onAdd(results[0].type, results[0].period);
            setQ('');
          }}
          enterKeyHint="done"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
        <button className="m-sheet-close" onClick={onClose}>
          Done
        </button>
      </div>
      {active.length > 0 && (
        <div className="m-ind-active">
          <span className="muted">On chart:</span>
          {active.map((a) => (
            <span key={a.id} className="m-ind-pair">
            {/* tap the dot to pick any colour */}
            <label className="m-ind-color" style={{ background: a.color }} aria-label={`${indLabel(a)} colour`}>
              <input type="color" value={/^#[0-9a-f]{6}$/i.test(a.color) ? a.color : '#ffffff'} onChange={(e) => onColor(a.id, e.target.value)} />
            </label>
            <button
              className="m-ind-tag"
              style={{ borderColor: a.color, color: a.color }}
              aria-label={`Remove ${indLabel(a)}`}
              onClick={() => {
                tap();
                onRemove(a.id);
              }}
            >
              {indLabel(a)}{' '}
              <i>
                <IconX size={11} stroke={2.5} />
              </i>
            </button>
            </span>
          ))}
        </div>
      )}
      <div className="m-list">
        {results.length === 0 && <div className="m-empty">No match — try "ema 100", "rsi", "sma"</div>}
        {results.map((r) => {
          const on = active.some((a) => a.type === r.type && a.period === r.period);
          return (
            <button
              key={r.label}
              className="m-ind-row"
              onClick={() => {
                tap();
                onAdd(r.type, r.period);
                setQ('');
              }}
            >
              <b>{r.label}</b>
              <span>{r.desc}</span>
              <em className={on ? 'on' : ''}>{on ? '✓ on chart' : '+ add'}</em>
            </button>
          );
        })}
      </div>
    </div>
  );
}
