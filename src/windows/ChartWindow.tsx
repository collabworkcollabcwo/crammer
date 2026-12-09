import {
  CandlestickSeries,
  ColorType,
  createChart,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { IconChartCandle, IconFocusCentered, IconMathFunction, IconPencil, IconSearch, IconWallet, IconX } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchKlines, fetchPairKlines, pairCross, ratioCandle, sourceLabel, streamKlines, streamTradeBars, uses1sTrades, type Candle, getPriceSource, onPriceSource } from '../lib/binance';
import { fmtPct, fmtPrice, fmtTime, fmtUsd } from '../lib/format';
import { DrawingManager } from 'lightweight-charts-drawing';
import { AboutPanel } from '../components/AboutPanel';
import { DrawStyleBar, DrawToolbar } from '../components/DrawToolbar';
import { LiqLinesPrimitive } from '../lib/liqLines';
import { SessionsPrimitive } from '../lib/sessions';
import { MarketSessionButton } from '../components/MarketSession';
import { usListing, watchStockQuote } from '../lib/stockQuote';
import { binanceWait, loadingText, loadProblem } from '../lib/binanceGate';
import { useStore } from '../lib/store';
import { LIQ_LINE_MIN, LIQ_LINES_ALL_MAX, liqOverlay } from '../lib/liqOverlay';
import { market, useTicker, watchLive } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { followPrice, offerCandle } from '../lib/livePrice';
import { candleColor, chartStyle, chartTypeOf, PriceStyle, type ChartColors } from '../lib/chartStyle';
import { ChartStyleMenu } from '../components/ChartStyleMenu';
import { PaperLines } from '../components/PaperLines';
import { PaperMarks } from '../components/PaperMarks';
import { coinsStore, INTERVAL_LABEL, INTERVAL_MS, isSpotInterval, MAIN_INTERVALS, meta as coinMeta, pairParts, useMyCoins, type Coin, type Interval, isBybitSymbol, pairScale, plainName, isPair } from '../lib/symbols';
import { TimeframeMenu } from '../components/TimeframeMenu';
import { CoinSearch } from '../components/CoinSearch';
import { toast } from '../components/ContextMenu';
import { CopyCA } from '../components/CopyCA';
import { alpha, BG, BORDER, DOWN, GRID, MONO, MUTED, toChartTime, UP } from '../lib/theme';
import { computeIndicator, DEFAULT_INDICATORS, IND_DEFS, indLabel, knownSpecs, makeSpec, PALETTE, searchIndicators, type IndSpec, type IndType, saveDefaultIndicators, resetDefaultIndicators } from '../lib/indicators';
import { LOOKBACK, VERDICT_INFO, verdictText, verdictTone, volumeStats, type VolStat } from '../lib/volume';
import { WindowFrame } from './WindowFrame';
import { openWindow, setWinProps, workspace, type Win } from './workspace';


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

export function ChartWindow({ win, focused }: { win: Win; focused: boolean }) {
  const coin = (win.props.coin ?? 'BTC') as Coin;
  const interval = (win.props.interval ?? '1h') as Interval;
  // re-render once the coin list has loaded: it knows the price's decimals
  useStore(coinsStore, (st) => st.searchable.length);
  const meta = coinMeta(coin);
  const myCoins = useMyCoins();
  const [coinSearch, setCoinSearch] = useState(false);
  /** picking the coin to price this one in (ETH → ETH/BTC) */
  const [vsSearch, setVsSearch] = useState(false);
  /** the menu with every timeframe (the title bar shows the most used ones) */
  const [tfMenu, setTfMenu] = useState(false);
  /** the kind of chart (candles, Heikin Ashi, line…) and the colours: the "Style" menu */
  const [styleMenu, setStyleMenu] = useState(false);
  const chartType = chartTypeOf(win.props.chartType);
  const colors = useStore(chartStyle, (st) => st.colors);
  const colorsRef = useRef(colors);
  const styleRef = useRef<PriceStyle | null>(null);
  const basePart = pairParts(coin)?.[0] ?? coin;
  const aboutOpen = !!win.props.about;
  // premarket / after-hours only mean something for US stocks and indexes, on hourly candles or less
  // New York sessions only for what trades in New York: US indexes, and stocks whose CNBC quote is the same
  // company (a New York listing in dollars, priced like the chart) — not Hong Kong, Korean or Chinese shares
  const [usListed, setUsListed] = useState<boolean | null>(null);
  useEffect(() => {
    setUsListed(null);
    const m = coinMeta(coin);
    if (isPair(coin) || (m.asset !== 'stock' && m.asset !== 'index')) return;
    if (m.asset === 'index') return void setUsListed(/S&P|Nasdaq|Dow|Russell/i.test(m.name));
    let live = true;
    usListing(plainName(coin), () => market.get().tickers[coin]?.last).then((ok) => live && setUsListed(ok));
    return () => {
      live = false;
    };
  }, [coin]);
  const sessionAsset = usListed === true;
  const sessionTf = INTERVAL_MS[interval] <= 3_600_000;
  const sessionsOn = !!win.props.sessions && sessionAsset && sessionTf;
  useEffect(() => sessionsRef.current?.setVisible(sessionsOn), [sessionsOn]);
  // the stock's real price on its exchange (premarket / after-hours / regular), every 30 seconds
  const quoteTicker = sessionsOn && coinMeta(coin).asset === 'stock' ? plainName(coin) : null;
  useEffect(() => {
    if (!quoteTicker) return;
    const stop = watchStockQuote(quoteTicker, (q) => sessionsRef.current?.setQuote(q));
    return () => {
      stop();
      sessionsRef.current?.setQuote(null);
    };
  }, [quoteTicker]);
  const coinButtons = myCoins.includes(coin) ? myCoins : [...myCoins, coin];

  const [searchOpen, setSearchOpen] = useState(false);
  const specs = useMemo<IndSpec[]>(() => (win.props.indicators ? knownSpecs(win.props.indicators) : DEFAULT_INDICATORS()), [win.props.indicators]);
  const specsKey = specs.map((x) => `${x.id}:${x.type}:${x.period}:${x.color}`).join('|');
  const setSpecs = (next: IndSpec[]) => setWinProps(win.id, { indicators: next });
  const addIndicator = (type: IndType, period: number) => {
    if (specs.some((x) => x.type === type && x.period === period)) return;
    setSpecs([...specs, makeSpec(type, period, specs)]);
  };
  const [legend, setLegend] = useState<Legend | null>(null);
  /** indicator whose colour is being picked */
  const [colorFor, setColorFor] = useState<string | null>(null);
  const setColor = (id: string, color: string) => setSpecs(specs.map((x) => (x.id === id ? { ...x, color } : x)));
  const setPeriod = (id: string, period: number) => setSpecs(specs.map((x) => (x.id === id ? { ...x, period } : x)));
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

  const el = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  /** the chart, once it exists: what the paper-trading lines are drawn on */
  const [made, setMade] = useState<{ chart: IChartApi; candles: ISeriesApi<'Candlestick'>; host: HTMLDivElement } | null>(null);
  const seriesRef = useRef<{
    candles: ISeriesApi<'Candlestick'>;
    vol: ISeriesApi<'Histogram'>;
  } | null>(null);
  const dataRef = useRef<{ candles: Candle[]; stats: Map<number, VolStat>; byTime: Map<number, Candle> }>({ candles: [], stats: new Map(), byTime: new Map() });
  /** live indicator series + their latest computed output */
  const indRef = useRef<{ spec: IndSpec; series: ISeriesApi<'Line' | 'Histogram'>[]; out: ReturnType<typeof computeIndicator> | null; cleanup?: () => void }[]>([]);
  const [source, setSource] = useState('Binance Perp');
  const applyIndRef = useRef<(full: boolean, prev?: boolean) => void>(() => {});
  const liqLinesRef = useRef<LiqLinesPrimitive | null>(null);
  const sessionsRef = useRef<SessionsPrimitive | null>(null);
  const coinRef = useRef(coin);
  coinRef.current = coin;
  const intervalRef = useRef(interval);
  intervalRef.current = interval;

  /* ---- drawings: the open-source lightweight-charts-drawing library, saved per coin in the window ---- */
  const [dm, setDm] = useState<DrawingManager | null>(null);
  const [drawOpen, setDrawOpenState] = useState(() => localStorage.getItem('term.draw.open') !== '0');
  const setDrawOpen = (v: boolean) => {
    localStorage.setItem('term.draw.open', v ? '1' : '0');
    setDrawOpenState(v);
  };
  const drawingsJson = win.props.drawings?.[coin] ?? '[]';
  const hidden = !!win.props.drawHidden;
  /** the JSON the manager holds right now (to tell our own saves from undo / paste / another coin) */
  const heldJson = useRef<string | null>(null);
  const importing = useRef(false);
  /** recolours a measure by direction (set up with the manager) */
  const tintRef = useRef<(d: never) => void>(() => {});
  const lastLegend = useRef<Legend | null>(null);

  const ticker = useTicker(coin);
  // spot / futures switch: reload the candles from the other market
  const [priceSrc, setPriceSrc] = useState(getPriceSource());
  useEffect(() => onPriceSource(() => setPriceSrc(getPriceSource())), []);
  // this chart's price follows every trade (pairs: both coins)
  useEffect(() => watchLive(pairParts(coin) ?? [coin]), [coin]);
  const mcap = marketCap(useSupply(), coin, ticker?.last);

  /* ---- create chart once ---- */
  useEffect(() => {
    const chart = createChart(el.current!, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: BG }, textColor: MUTED, fontFamily: MONO, fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: GRID }, horzLines: { color: GRID } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: '#3a4350', labelBackgroundColor: '#2a313b' }, horzLine: { color: '#3a4350', labelBackgroundColor: '#2a313b' } },
      rightPriceScale: { borderColor: BORDER },
      timeScale: { borderColor: BORDER, timeVisible: true, secondsVisible: false, rightOffset: 6 },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: UP,
      downColor: DOWN,
      borderVisible: false,
      wickUpColor: UP,
      wickDownColor: DOWN,
    });
    candles.priceScale().applyOptions({ scaleMargins: { top: 0.12, bottom: 0.26 } });
    const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    seriesRef.current = { candles, vol };
    styleRef.current = new PriceStyle(chart, candles, (ms) => toChartTime(ms) as UTCTimestamp);

    // big liquidations drawn on the chart (toggled from the Liquidations window)
    const liqLines = new LiqLinesPrimitive({
      timeToX: (ts) => {
        const cs = dataRef.current.candles;
        if (!cs.length || ts < cs[0].time) return null;
        let lo = 0;
        let hi = cs.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (cs[mid].time <= ts) lo = mid;
          else hi = mid - 1;
        }
        return chart.timeScale().timeToCoordinate(toChartTime(cs[lo].time) as UTCTimestamp);
      },
      fmtPrice: (p) => fmtPrice(coinRef.current, p),
    });
    candles.attachPrimitive(liqLines);
    liqLinesRef.current = liqLines;

    // the stock's real exchange price (premarket / after-hours / regular) — the PM toggle
    const sessions = new SessionsPrimitive({
      fmtPrice: (p) => fmtPrice(coinRef.current, p),
    });
    candles.attachPrimitive(sessions);
    sessionsRef.current = sessions;

    // drawing tools; bars with volume feed the volume profiles and anchored VWAP
    let barsCache: { key: string; bars: { time: UTCTimestamp; open: number; high: number; low: number; close: number; volume: number }[] } = { key: '', bars: [] };
    const manager = new DrawingManager(chart, candles, {
      magnet: 'weak',
      dragToPlace: true,
      bars: () => {
        const cs = dataRef.current.candles;
        const key = `${cs.length}:${cs[0]?.time}:${cs[cs.length - 1]?.time}:${cs[cs.length - 1]?.close}`;
        if (key !== barsCache.key) barsCache = { key, bars: cs.map((c) => ({ time: toChartTime(c.time) as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.quoteVolume })) };
        return barsCache.bars;
      },
    });
    // measuring: blue when price went up, red when it went down (like TradingView); a colour the user picked stays
    const MEASURE_UP = '#2962ff';
    const MEASURE_DOWN = '#f23645';
    const tintMeasure = (d: { kind: string; points: { price: number }[]; style: Record<string, unknown> }) => {
      if (d.kind !== 'date-and-price-range' && d.kind !== 'price-range') return;
      const [p0, p1] = d.points;
      if (!p0 || !p1) return;
      const cur = String(d.style.color ?? '').toLowerCase();
      if (cur !== MEASURE_UP && cur !== MEASURE_DOWN) return;
      const want = p1.price < p0.price ? MEASURE_DOWN : MEASURE_UP;
      if (cur === want && String(d.style.labelBackgroundColor ?? '').toLowerCase() === want) return;
      manager.update({ ...d, style: { ...d.style, color: want, backgroundColor: want, customTextColor: want, labelBackgroundColor: want } } as unknown as Parameters<typeof manager.update>[0]);
    };
    tintRef.current = tintMeasure as (d: never) => void;
    manager.on('add', (d) => tintMeasure(d as never));
    manager.on('update', (d) => tintMeasure(d as never));
    // text tools: ask for the text where it was placed
    manager.on('textEdit', (d) => {
      const text = window.prompt('Text', (d as { text?: string }).text ?? '');
      if (text != null) manager.update({ ...d, text } as typeof d);
    });
    // every change is saved into the window (so Ctrl+Z, copy / paste and reload keep it), once a drag settles
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    manager.on('change', () => {
      if (importing.current) return;
      const key = coinRef.current;
      const json = manager.exportJSON();
      heldJson.current = json;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        const w = workspace.get().wins.find((x) => x.id === win.id);
        if (!w) return;
        setWinProps(win.id, { drawings: { ...(w.props.drawings ?? {}), [key]: json } });
      }, 250);
    });
    setDm(manager);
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
      const times = cs.map((c) => toChartTime(c.time) as UTCTimestamp);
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
     * Drag up / down with the mouse moves the chart up / down. The chart library ignores vertical drags
     * while the price range fits itself to the candles, so a drag that is mostly vertical takes the range
     * over (auto-fit off, like TradingView); ⤢ or a double-click on the price numbers fits it again.
     * Sideways drags stay the library's. Drawing tools and dragging a drawing are left alone.
     */
    const host = el.current!;
    let drag: { x: number; y: number; mode: 'wait' | 'vert' | 'off'; range: { from: number; to: number } | null; perPx: number } | null = null;
    const onDown = (e: MouseEvent) => {
      drag = null;
      if (e.button !== 0 || manager.tool() || manager.hoveredId()) return;
      if ((e.target as Element).closest?.('.pl-layer')) return; // a paper-trading tag is being dragged, not the chart
      const r = host.getBoundingClientRect();
      if (e.clientX > r.right - candles.priceScale().width()) return; // the price numbers keep their stretch
      if (e.clientY - r.top > (chart.panes()[0]?.getHeight() ?? r.height)) return; // indicator panes, time axis
      // once auto-fit is off the library moves the chart up and down by itself
      drag = { x: e.clientX, y: e.clientY, mode: candles.priceScale().options().autoScale ? 'wait' : 'off', range: null, perPx: 0 };
    };
    const onMove = (e: MouseEvent) => {
      if (!drag || drag.mode === 'off') return;
      if (!(e.buttons & 1)) {
        drag = null;
        return;
      }
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (drag.mode === 'wait') {
        if (Math.hypot(dx, dy) < 5) return;
        if (Math.abs(dy) <= Math.abs(dx)) {
          drag.mode = 'off'; // sideways: the library's
          return;
        }
        const ps = candles.priceScale();
        const a = candles.coordinateToPrice(0);
        const b = candles.coordinateToPrice(100);
        const range = ps.getVisibleRange();
        if (a == null || b == null || !range) {
          drag.mode = 'off';
          return;
        }
        drag.range = range;
        drag.perPx = (a - b) / 100;
        ps.setAutoScale(false);
        ps.setVisibleRange(range);
        drag.mode = 'vert';
      }
      if (drag.mode === 'vert' && drag.range) {
        const shift = dy * drag.perPx;
        candles.priceScale().setVisibleRange({ from: drag.range.from + shift, to: drag.range.to + shift });
      }
    };
    const onUp = () => {
      drag = null;
    };
    host.addEventListener('mousedown', onDown, true);
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);

    return () => {
      host.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      clearTimeout(saveTimer);
      manager.destroy();
      setDm(null);
      setMade(null);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      indRef.current = [];
      styleRef.current = null;
    };
  }, []);

  /* ---- which liquidations to draw: pinned ones + (if switched on) all above the size filter ---- */
  useEffect(() => {
    const prim = liqLinesRef.current;
    if (!prim) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const compute = () => {
      timer = undefined;
      const o = liqOverlay.get();
      const pinned = new Set(o.pinned);
      const all = market.get().liqs.filter((l) => l.coin === coin);
      const mine = all.filter((l) => l.usd >= LIQ_LINE_MIN);
      // ones clicked in the Liquidations window always show, whatever their size; "all" adds the biggest few
      const picked = all.filter((l) => pinned.has(l.id));
      if (o.showAll) {
        const rest = mine
          .filter((l) => !pinned.has(l.id) && l.usd >= o.minUsd)
          .sort((a, b) => b.usd - a.usd)
          .slice(0, LIQ_LINES_ALL_MAX);
        picked.push(...rest);
      }
      prim.setItems(picked.slice(0, 16));
    };
    const schedule = () => {
      if (!timer) timer = setTimeout(compute, 500);
    };
    compute();
    const u1 = market.subscribe(schedule);
    const u2 = liqOverlay.subscribe(compute);
    return () => {
      u1();
      u2();
      clearTimeout(timer);
      if (chartRef.current) prim.setItems([]);
    };
  }, [coin]);

  // load this coin's drawings (on open, on a coin switch, and when undo / paste changed them)
  useEffect(() => {
    if (!dm || drawingsJson === heldJson.current) return;
    importing.current = true;
    dm.importJSON(drawingsJson);
    importing.current = false;
    heldJson.current = drawingsJson;
    // measures saved before they were coloured by direction
    dm.drawings().forEach((d) => tintRef.current(d as never));
  }, [dm, drawingsJson]);
  useEffect(() => {
    dm?.setDrawingsVisible(!hidden);
  }, [dm, hidden]);
  // closing the toolbar drops the armed tool
  useEffect(() => {
    if (!drawOpen) dm?.setTool(null);
  }, [dm, drawOpen]);
  // the drawings' "visible on" intervals follow the chart's timeframe
  useEffect(() => {
    dm?.setInterval(interval);
  }, [dm, interval]);

  /* ---- build indicator series when the list changes ---- */
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    for (const ind of indRef.current) {
      ind.series.forEach((x) => chart.removeSeries(x));
      ind.cleanup?.();
    }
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
    const panes = chart.panes();
    panes.forEach((pn, i) => pn.setStretchFactor(i === 0 ? 2.5 : 1));
    applyIndRef.current(true);
    setLegend((l) => (l ? { ...l } : l));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specsKey]);

  // the right number of decimals as soon as they're known (the coin list can arrive after the chart)
  const knownDecimals = isPair(coin) ? null : meta.priceDecimals;
  useEffect(() => {
    if (knownDecimals == null) return;
    seriesRef.current?.candles.applyOptions({ priceFormat: { type: 'price', precision: knownDecimals, minMove: 1 / 10 ** knownDecimals } });
    styleRef.current?.syncFormat();
  }, [coin, knownDecimals]);

  /* ---- the kind of chart and its colours ---- */
  useEffect(() => {
    colorsRef.current = colors;
    const s = seriesRef.current;
    if (!s) return;
    const data = dataRef.current;
    styleRef.current?.set(chartType, colors, data.candles);
    // (the volume bars are the candles' colours)
    s.vol.setData(data.candles.map((c) => ({ time: toChartTime(c.time) as UTCTimestamp, value: c.quoteVolume, color: volColor(c, data.stats.get(c.time), colors) })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartType, colors.up, colors.down, colors.line]);

  /* ---- load data + live stream on coin/interval change ---- */
  useEffect(() => {
    const s = seriesRef.current!;
    const chart = chartRef.current!;
    const d = meta.priceDecimals ?? 4;
    s.candles.applyOptions({ priceFormat: { type: 'price', precision: d, minMove: 1 / 10 ** d } });
    chart.applyOptions({ timeScale: { secondsVisible: isSpotInterval(interval) } });
    let cancelled = false;
    let stopWs: (() => void) | null = null;
    let stopLive: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let loadingOlder = false;
    let exhausted = false;
    setLoading(true);
    setError(null);

    /** `keep`: the legend stays on the candle it is showing (the one under the pointer) */
    const redrawAll = (keep = false) => {
      const data = dataRef.current;
      const cs = data.candles;
      const stats = volumeStats(cs, interval);
      data.stats = new Map(stats.map((x) => [x.time, x]));
      data.byTime = new Map(cs.map((c) => [toChartTime(c.time), c]));
      s.candles.setData(cs.map((c) => ({ time: toChartTime(c.time) as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close })));
      styleRef.current?.setData(cs);
      s.vol.setData(cs.map((c) => ({ time: toChartTime(c.time) as UTCTimestamp, value: c.quoteVolume, color: volColor(c, data.stats.get(c.time), colorsRef.current) })));
      applyIndRef.current(true);
      const last = cs[cs.length - 1];
      if (last) {
        lastLegend.current = { c: last, stat: data.stats.get(last.time) };
        setLegend((cur) => {
          const same = keep && cur ? data.byTime.get(toChartTime(cur.c.time)) : undefined;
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
    const symA = coinMeta(pair ? pair[0] : coin).binance;
    const symB = pair ? coinMeta(pair[1]).binance : '';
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
        if (pair && cs.length) {
          // ratios can be tiny (ETH/BTC ≈ 0.03) or large (BTC/ETH ≈ 36) → pick the precision from the value
          const px = cs[cs.length - 1].close;
          const dp = px >= 1000 ? 1 : px >= 10 ? 3 : px >= 0.1 ? 4 : px >= 0.001 ? 6 : Math.min(16, Math.ceil(-Math.log10(px)) + 3);
          s.candles.applyOptions({ priceFormat: { type: 'price', precision: dp, minMove: 1 / 10 ** dp } });
        }
        redrawAll();
        // dragging the chart/price axis switches auto-scale off — without this, a new coin
        // (say SOL at 70 after BTC at 58,000) would be drawn far off-screen
        s.candles.priceScale().applyOptions({ autoScale: true });
        // (no fitContent() here: showing everything for a moment counts as "scrolled to the left edge"
        // and made every chart download 1000 older candles right after opening)
        const n = cs.length;
        chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 160), to: n + 6 });
        setLoading(false);

        const applyCandle = (c: Candle) => {
          const data = dataRef.current;
          const arr = data.candles;
          const last = arr[arr.length - 1];
          if (last && c.time < last.time) {
            // The exchange's last word on a candle that is no longer the newest: it takes those numbers.
            // Mostly the one before the newest (the next was started by a trade that got here first).
            // After the page was asleep, or right after loading, it can be further back, or a candle the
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
            const t = toChartTime(c.time) as UTCTimestamp;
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
          const t = toChartTime(c.time) as UTCTimestamp;
          data.byTime.set(t, c);
          // RVOL for the live bar
          const lb = LOOKBACK[interval];
          if (arr.length > lb) {
            const st = volumeStats(arr.slice(-lb - 1), interval)[0];
            if (st) data.stats.set(c.time, st);
          }
          s.candles.update({ time: t, open: c.open, high: c.high, low: c.low, close: c.close });
          styleRef.current?.update(arr, arr.length - 1);
          s.vol.update({ time: t, value: c.quoteVolume, color: volColor(c, data.stats.get(c.time), colorsRef.current) });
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
        } else if (isSpotInterval(interval) && uses1sTrades(meta.binance)) {
          // a perp without 1s candles of its own: the seconds candles (1s, 15s) are built from its trades
          setSource(sourceLabel(meta.binance, interval));
          stopWs = streamTradeBars(
            meta.binance,
            INTERVAL_MS[interval],
            // the candle a trade belongs to: the newest, or the one before
            (time) => dataRef.current.candles.slice(-3).find((c) => c.time === time),
            (c) => {
              if (!cancelled) live.feed(c);
            },
          );
        } else {
          setSource(sourceLabel(meta.binance, interval));
          stopWs = streamKlines(
            meta.binance,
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
          /* older history is optional — try again on the next scroll */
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
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coin, interval, priceSrc, retry]);

  /** auto-scale the price again and show the latest candles */
  const fit = () => {
    seriesRef.current?.candles.priceScale().applyOptions({ autoScale: true });
    const n = dataRef.current.candles.length;
    chartRef.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 160), to: n + 6 });
  };
  // "reset this window" re-centres the chart even when the coin and timeframe stay the same
  const resetKey = win.props.resetKey;
  useEffect(() => {
    if (resetKey != null) fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  const lg = legend;
  const chg = lg ? ((lg.c.close - lg.c.open) / lg.c.open) * 100 : 0;
  const vi = lg?.stat ? VERDICT_INFO[lg.stat.verdict] : null;

  const toolbar = (
    <>
      <div className="seg">
        {coinButtons.map((c) => (
          <button key={c} className={c === coin ? 'on' : ''} onClick={() => setWinProps(win.id, { coin: c })}>
            {c}
          </button>
        ))}
        <button className={coinSearch ? 'on' : ''} onClick={() => setCoinSearch((v) => !v)} title="Search: chart any coin — or two at once: ETHSOL, PEPE FARTCOIN">
          <IconSearch size={12} stroke={2.25} />
        </button>
      </div>
      <div className="seg">
        <button className={`about-btn ${aboutOpen ? 'on' : ''}`} onClick={() => setWinProps(win.id, { about: !aboutOpen })} title="About — what this company, index, commodity or coin is">
          About
        </button>
      </div>
      <div className="seg">
        <button className={`vs-btn ${vsSearch || pairParts(coin) ? 'on' : ''}`} onClick={() => setVsSearch((v) => !v)} title={`Compare: price ${plainName(basePart)} in any other coin (ratio chart)`}>
          {pairParts(coin) ? `vs ${plainName(pairParts(coin)![1])}` : 'vs'}
        </button>
        {pairParts(coin) && (
          <button onClick={() => setWinProps(win.id, { coin: basePart })} title={`Back to ${plainName(basePart)} in dollars`}>
            $
          </button>
        )}
      </div>
      <div className="seg">
        {MAIN_INTERVALS.map((i) => (
          <button key={i} className={i === interval ? 'on' : ''} onClick={() => setWinProps(win.id, { interval: i })}>
            {INTERVAL_LABEL[i]}
          </button>
        ))}
        <button
          className={`tf-more ${tfMenu || !MAIN_INTERVALS.includes(interval) ? 'on' : ''}`}
          onClick={() => setTfMenu((v) => !v)}
          title="Every timeframe: 1s · 15s · 1m · 3m · 5m · 15m · 30m · 1H · 2H · 4H · 6H · 8H · 12H · 1D · 3D · 1W · 1M"
        >
          {MAIN_INTERVALS.includes(interval) ? '▾' : `${INTERVAL_LABEL[interval]} ▾`}
        </button>
      </div>
      <div className="seg">
        <button
          className="fit-btn"
          title="Re-centre the chart on the latest price"
          onClick={fit}
        >
          <IconFocusCentered size={13} stroke={2} />
        </button>
        <button className={`style-btn ${styleMenu ? 'on' : ''}`} onClick={() => setStyleMenu((v) => !v)} title="Chart type and colours: candles, hollow candles, Heikin Ashi, bars, line, step line, area, baseline">
          <IconChartCandle size={13} stroke={2} /> Style
        </button>
        <button className={`draw-btn ${drawOpen ? 'on' : ''}`} onClick={() => setDrawOpen(!drawOpen)} title="Drawing tools: lines, levels, shapes and notes, in a toolbar on the left of the chart">
          <IconPencil size={12} stroke={2} /> Draw
        </button>
        <button className={`ind-btn ${searchOpen ? 'on' : ''}`} onClick={() => setSearchOpen((v) => !v)} title="Add indicators — EMA, SMA, RSI, Bollinger, VWAP, MACD">
          <IconMathFunction size={13} stroke={2} /> Indicators
        </button>
        <button className="trade-btn" onClick={() => openWindow('paper')} title="Paper trading: buy and sell this market with pretend money. Positions and orders are drawn on the chart.">
          <IconWallet size={13} stroke={2} /> Trade
        </button>
      </div>
    </>
  );

  return (
    <WindowFrame
      win={win}
      focused={focused}
      code="G"
      title={
        <>
          <b>{coin}</b>
          <CopyCA key={coin} coin={coin} price={ticker?.last} onCopied={(chain) => toast(`${plainName(coin)} contract address copied · ${chain}`)} />
          <span className={`win-px ${ticker && ticker.chgPct >= 0 ? 'up' : 'down'}`}>{fmtPrice(coin, ticker?.last)}</span>
          <span className={ticker && ticker.chgPct >= 0 ? 'up' : 'down'}>{fmtPct(ticker?.chgPct)}</span>
          {mcap != null && (
            <span className="win-mcap" title="Market cap = circulating supply (CoinGecko) x live price">
              MCap <b>{fmtUsd(mcap)}</b>
            </span>
          )}
        </>
      }
      toolbar={toolbar}
    >
      <div className={`chart-wrap ${drawOpen ? 'drawing-open' : ''} ${aboutOpen ? 'about-open' : ''}`}>
        {aboutOpen && <AboutPanel coin={coin} onClose={() => setWinProps(win.id, { about: false })} />}
        <div ref={el} className="chart-el" />
        {dm && drawOpen && (
          <DrawToolbar
            dm={dm}
            hidden={hidden}
            onHidden={(h) => setWinProps(win.id, { drawHidden: h })}
            onClearAll={() => {
              // clear() doesn't report a change, so save the empty list here (Ctrl+Z brings it back)
              importing.current = true;
              dm.clear();
              importing.current = false;
              heldJson.current = '[]';
              setWinProps(win.id, { drawings: { ...(win.props.drawings ?? {}), [coin]: '[]' } });
            }}
          />
        )}
        {dm && <DrawStyleBar dm={dm} />}
        {made && !isPair(coin) && <PaperLines chart={made.chart} series={made.candles} host={made.host} coin={coin} onError={toast} />}
        {made && !isPair(coin) && <PaperMarks series={made.candles} coin={coin} interval={interval} />}
        {lg && (
          <div className="chart-legend">
            <div className="lg-row">
              <span className="lg-sym">
                {pairParts(coin) || meta.src !== 'binance' ? coin : meta.binance} · {INTERVAL_LABEL[interval]} · {source}
              </span>
              <span className="lg-time">{fmtTime(lg.c.time, isSpotInterval(interval))}</span>
            </div>
            <div className="lg-row">
              <span>
                O <b className={chg >= 0 ? 'up' : 'down'}>{fmtPrice(coin, lg.c.open)}</b>
              </span>
              <span>
                H <b className={chg >= 0 ? 'up' : 'down'}>{fmtPrice(coin, lg.c.high)}</b>
              </span>
              <span>
                L <b className={chg >= 0 ? 'up' : 'down'}>{fmtPrice(coin, lg.c.low)}</b>
              </span>
              <span>
                C <b className={chg >= 0 ? 'up' : 'down'}>{fmtPrice(coin, lg.c.close)}</b>
              </span>
              <b className={chg >= 0 ? 'up' : 'down'}>
                {chg >= 0 ? '▲' : '▼'} {fmtPct(chg)}
              </b>
            </div>
            <div className="lg-row">
              <span>
                Vol <b>{fmtUsd(lg.c.quoteVolume)}</b>
              </span>
              {lg.stat && (
                <>
                  <span title="Relative volume vs the average bar">
                    RVOL <b>{lg.stat.rvol.toFixed(2)}×</b>
                    {lg.stat.partial ? <i className="muted"> proj.</i> : null}
                  </span>
                  <span title="Share of volume from aggressive buyers">
                    Buy <b className={Number.isFinite(lg.stat.takerBuyPct) ? (lg.stat.takerBuyPct >= 50 ? 'up' : 'down') : ''}>{Number.isFinite(lg.stat.takerBuyPct) ? `${lg.stat.takerBuyPct.toFixed(0)}%` : '—'}</b>
                  </span>
                  {vi && (
                    <span className={`badge tone-${verdictTone(lg.stat)}`} title={vi.help}>
                      {verdictText(lg.stat)}
                    </span>
                  )}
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
                      <button className="ind-name" style={{ color: spec.color }} title={`${IND_DEFS[spec.type].full} — click for length, colour and defaults`} onClick={() => setColorFor((cur) => (cur === spec.id ? null : spec.id))}>
                        ━ {indLabel(spec)}
                      </button>
                      <b>{v == null ? '' : isPrice ? fmtPrice(coin, v) : v.toFixed(spec.type === 'rsi' ? 1 : 2)}</b>
                      <button className="ind-x" title="Remove" onClick={() => setSpecs(specs.filter((x) => x.id !== spec.id))}>
                        <IconX size={10} stroke={2.5} />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}
        {coinSearch && (
          <CoinSearch
            className="chart-coin-pop"
            placeholder="Any coin, or two for a pair: ETH SOL"
            allowPairs
            active={[coin]}
            onPick={(c) => {
              setWinProps(win.id, { coin: c });
              setCoinSearch(false);
            }}
            onClose={() => setCoinSearch(false)}
          />
        )}
        {tfMenu && (
          <TimeframeMenu
            value={interval}
            onPick={(i) => {
              setWinProps(win.id, { interval: i });
              setTfMenu(false);
            }}
            onClose={() => setTfMenu(false)}
          />
        )}
        {styleMenu && (
          <ChartStyleMenu
            type={chartType}
            onType={(t) => setWinProps(win.id, { chartType: t })}
            onClose={() => setStyleMenu(false)}
          />
        )}
        {vsSearch && (
          <CoinSearch
            className="chart-coin-pop"
            placeholder={`Price ${plainName(basePart)} in… BTC, ETH, SOL, PEPE`}
            active={pairParts(coin) ? [pairParts(coin)![1]] : []}
            onPick={(c) => {
              if (c !== basePart && !isPair(c)) setWinProps(win.id, { coin: `${plainName(basePart)}/${plainName(c)}` });
              setVsSearch(false);
            }}
            onClose={() => setVsSearch(false)}
          />
        )}
        {colorFor && specs.some((x) => x.id === colorFor) && (
          <IndicatorSettings
            spec={specs.find((x) => x.id === colorFor)!}
            all={specs}
            onPick={(c) => setColor(colorFor, c)}
            onPeriod={(p) => setPeriod(colorFor, p)}
            onRemove={() => {
              setSpecs(specs.filter((x) => x.id !== colorFor));
              setColorFor(null);
            }}
            onClose={() => setColorFor(null)}
          />
        )}
        {searchOpen && <IndicatorSearch active={specs} onAdd={addIndicator} onRemove={(id) => setSpecs(specs.filter((x) => x.id !== id))} onClose={() => setSearchOpen(false)} />}
        {sessionAsset && <MarketSessionButton on={!!win.props.sessions} tfOk={sessionTf} onToggle={() => setWinProps(win.id, { sessions: !win.props.sessions })} />}
        {loading && !error && <div className="chart-overlay loading">{loadingText(coin, waitNow)}</div>}
        {error && <div className="chart-overlay err">{error}</div>}
      </div>
    </WindowFrame>
  );
}

/** One indicator's settings: length, colour, remove, and "open new charts with these indicators". */
function IndicatorSettings({ spec, all, onPick, onPeriod, onRemove, onClose }: { spec: IndSpec; all: IndSpec[]; onPick: (c: string) => void; onPeriod: (p: number) => void; onRemove: () => void; onClose: () => void }) {
  const [len, setLen] = useState(String(spec.period));
  const [saved, setSaved] = useState(false);
  useEffect(() => setLen(String(spec.period)), [spec.period]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (box.current?.contains(t) || t.closest('.ind-name')) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  const swatches = [...PALETTE, '#ffffff', '#ff4d4f', '#16c784', '#ffa028'];
  return (
    <div className="color-pop" ref={box} onPointerDown={(e) => e.stopPropagation()}>
      <div className="color-title" style={{ color: spec.color }}>
        {indLabel(spec)}
      </div>
      {IND_DEFS[spec.type].hasPeriod && (
        <label className="ind-len">
          Length
          <input
            type="number"
            min={1}
            max={1000}
            value={len}
            onChange={(e) => {
              setLen(e.target.value);
              const n = Math.round(+e.target.value);
              if (n >= 1 && n <= 1000 && !all.some((x) => x.id !== spec.id && x.type === spec.type && x.period === n)) onPeriod(n);
            }}
          />
        </label>
      )}
      <div className="ind-sub">Colour</div>
      <div className="color-grid">
        {swatches.map((c) => (
          <button key={c} className={`color-sw ${c.toLowerCase() === spec.color.toLowerCase() ? 'on' : ''}`} style={{ background: c }} title={c} onClick={() => onPick(c)} />
        ))}
      </div>
      <label className="color-custom">
        Any colour
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(spec.color) ? spec.color : '#ffffff'} onChange={(e) => onPick(e.target.value)} />
      </label>
      <div className="ind-actions">
        <button
          className="link-btn"
          title="Every new chart will open with exactly these indicators (lengths and colours)"
          onClick={() => {
            saveDefaultIndicators(all);
            setSaved(true);
          }}
        >
          {saved ? '✓ Saved for new charts' : 'Use these on new charts'}
        </button>
        <button className="link-btn danger" onClick={onRemove}>
          Remove
        </button>
      </div>
    </div>
  );
}

function IndicatorSearch({ active, onAdd, onRemove, onClose }: { active: IndSpec[]; onAdd: (t: IndType, p: number) => void; onRemove: (id: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const results = searchIndicators(q);
  const boxRef = useRef<HTMLDivElement>(null);
  // click anywhere outside (the chart, another window…) or press Esc to close
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (boxRef.current?.contains(t) || t.closest('.ind-btn')) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  const pick = (i: number) => {
    const r = results[i];
    if (!r) return;
    onAdd(r.type, r.period);
    setQ('');
    setSel(0);
  };
  return (
    <div className="ind-pop" ref={boxRef} onPointerDown={(e) => e.stopPropagation()}>
      <input
        autoFocus
        className="ind-input"
        placeholder="Search indicators: EMA 200, RSI, VWAP…"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setSel(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') pick(sel);
          else if (e.key === 'ArrowDown') setSel((x) => Math.min(results.length - 1, x + 1));
          else if (e.key === 'ArrowUp') setSel((x) => Math.max(0, x - 1));
          else if (e.key === 'Escape') onClose();
          else return;
          e.preventDefault();
        }}
      />
      <div className="ind-list">
        {results.length === 0 && <div className="muted ind-empty">No match — try "ema 100", "rsi", "sma"</div>}
        {results.map((r, i) => {
          const on = active.some((a) => a.type === r.type && a.period === r.period);
          return (
            <div key={r.label} className={`ind-item ${i === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => pick(i)}>
              <b>{r.label}</b>
              <span className="muted">{r.desc}</span>
              <span className="ind-add">{on ? '✓ on chart' : '+ add'}</span>
            </div>
          );
        })}
      </div>
      <div className="ind-defaults">
        <span className="muted">New charts open with your saved set.</span>
        <button className="link-btn" onClick={() => saveDefaultIndicators(active)} title="New charts will open with exactly the indicators on this chart (none, if it has none)">
          Save this set
        </button>
        <button className="link-btn" onClick={resetDefaultIndicators} title="Back to EMA 20 / 50 / 200">
          Reset
        </button>
      </div>
      {active.length > 0 && (
        <div className="ind-active">
          <span className="muted">On chart:</span>
          {active.map((a) => (
            <span key={a.id} className="ind-tag" style={{ borderColor: a.color, color: a.color }}>
              {indLabel(a)}
              <button className="ind-x" onClick={() => onRemove(a.id)} title="Remove">
                <IconX size={10} stroke={2.5} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
