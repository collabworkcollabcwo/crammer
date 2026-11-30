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
  type Logical,
  type UTCTimestamp,
} from 'lightweight-charts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BINANCE_SPOT_WS, BINANCE_WS, fetchKlines, fetchPairKlines, ratioCandle, tradeTo1s, uses1sTrades, wsKlineToCandle, type Candle } from '../lib/binance';
import { fmtPct, fmtPrice, fmtTime, fmtUsd } from '../lib/format';
import { DRAW_COLORS, DrawingsPrimitive, newDrawingId, TOOLS, toolInfo, type Drawing, type DrawPoint, type DrawTool } from '../lib/drawings';
import { LiqLinesPrimitive } from '../lib/liqLines';
import { LIQ_LINE_MIN, LIQ_LINES_ALL_MAX, liqOverlay } from '../lib/liqOverlay';
import { market, useTicker } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { reconnectingWs } from '../lib/ws';
import { INTERVAL_LABEL, INTERVAL_MS, INTERVALS, isSpotInterval, meta as coinMeta, pairParts, useMyCoins, type Coin, type Interval } from '../lib/symbols';
import { CoinSearch } from '../components/CoinSearch';
import { alpha, BG, BORDER, DOWN, GRID, MONO, MUTED, toChartTime, UP } from '../lib/theme';
import { computeIndicator, DEFAULT_INDICATORS, IND_DEFS, indLabel, knownSpecs, makeSpec, PALETTE, searchIndicators, type IndSpec, type IndType } from '../lib/indicators';
import { LOOKBACK, VERDICT_INFO, verdictText, verdictTone, volumeStats, type VolStat } from '../lib/volume';
import { WindowFrame } from './WindowFrame';
import { setWinProps, type Win } from './workspace';


function volColor(c: Candle, s?: VolStat) {
  const base = c.close >= c.open ? UP : DOWN;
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
  const meta = coinMeta(coin);
  const myCoins = useMyCoins();
  const [coinSearch, setCoinSearch] = useState(false);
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const el = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<{
    candles: ISeriesApi<'Candlestick'>;
    vol: ISeriesApi<'Histogram'>;
  } | null>(null);
  const dataRef = useRef<{ candles: Candle[]; stats: Map<number, VolStat>; byTime: Map<number, Candle> }>({ candles: [], stats: new Map(), byTime: new Map() });
  /** live indicator series + their latest computed output */
  const indRef = useRef<{ spec: IndSpec; series: ISeriesApi<'Line' | 'Histogram'>[]; out: ReturnType<typeof computeIndicator> | null; cleanup?: () => void }[]>([]);
  const [source, setSource] = useState('Binance Perp');
  const applyIndRef = useRef<(full: boolean) => void>(() => {});
  const liqLinesRef = useRef<LiqLinesPrimitive | null>(null);
  const coinRef = useRef(coin);
  coinRef.current = coin;
  const intervalRef = useRef(interval);
  intervalRef.current = interval;

  /* ---- drawings ---- */
  const drawPrimRef = useRef<DrawingsPrimitive | null>(null);
  const [drawOpen, setDrawOpen] = useState(false);
  const [tool, setTool] = useState<DrawTool | 'erase' | null>(null);
  const [drawColor, setDrawColor] = useState(() => localStorage.getItem('term.drawcolor') || DRAW_COLORS[0]);
  const [draft, setDraftState] = useState<Drawing | null>(null);
  // the half-drawn shape is read by pointer handlers that can fire before React re-renders → keep it in a ref too
  const draftRef = useRef<Drawing | null>(null);
  const setDraft = (d: Drawing | null) => {
    draftRef.current = d;
    setDraftState(d);
  };
  const drawings = useMemo(() => win.props.drawings ?? [], [win.props.drawings]);
  const mine = useMemo(() => drawings.filter((d) => d.coin === coin), [drawings, coin]);
  const hidden = !!win.props.drawHidden;
  const saveDrawings = (next: Drawing[]) => setWinProps(win.id, { drawings: next });
  const lastLegend = useRef<Legend | null>(null);

  const ticker = useTicker(coin);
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
    candles.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.26 } });
    const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    seriesRef.current = { candles, vol };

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

    // drawings: a time (ms) ↔ x mapping that also works left of the history and in the future
    const timeToLogical = (t: number): number | null => {
      const cs = dataRef.current.candles;
      const n = cs.length;
      if (!n) return null;
      const step = INTERVAL_MS[intervalRef.current];
      if (t <= cs[0].time) return (t - cs[0].time) / step;
      if (t >= cs[n - 1].time) return n - 1 + (t - cs[n - 1].time) / step;
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (cs[mid].time <= t) lo = mid;
        else hi = mid;
      }
      return lo + (t - cs[lo].time) / Math.max(1, cs[hi].time - cs[lo].time);
    };
    const drawPrim = new DrawingsPrimitive({
      timeToX: (t) => {
        const l = timeToLogical(t);
        return l == null ? null : chart.timeScale().logicalToCoordinate(l as Logical);
      },
      fmtPrice: (p) => fmtPrice(coinRef.current, p),
    });
    candles.attachPrimitive(drawPrim);
    drawPrimRef.current = drawPrim;
    chartRef.current = chart;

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
    applyIndRef.current = (full: boolean) => {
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
          else if (vals[last] != null) ser.update(pt(last));
        });
      }
    };

    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      indRef.current = [];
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

  useEffect(() => {
    drawPrimRef.current?.set(hidden ? [] : mine, draft, null);
  }, [mine, draft, hidden]);
  // Esc drops the tool / the half-drawn shape
  useEffect(() => {
    if (!tool) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setDraft(null);
      setTool(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tool]);

  /** pointer position on the chart → (time, price) */
  const toPoint = (e: React.PointerEvent): { pt: DrawPoint; x: number; y: number } | null => {
    const chart = chartRef.current;
    const s = seriesRef.current;
    const cs = dataRef.current.candles;
    if (!chart || !s || !cs.length) return null;
    const r = el.current!.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const logical = chart.timeScale().coordinateToLogical(x);
    const p = s.candles.coordinateToPrice(y);
    if (logical == null || p == null) return null;
    const n = cs.length;
    const step = INTERVAL_MS[interval];
    const l = logical as number;
    let t: number;
    if (l <= 0) t = cs[0].time + l * step;
    else if (l >= n - 1) t = cs[n - 1].time + (l - (n - 1)) * step;
    else {
      const i = Math.floor(l);
      t = cs[i].time + (l - i) * (cs[i + 1].time - cs[i].time);
    }
    return { pt: { t: Math.round(t), p: p as number }, x, y };
  };
  const drawStart = useRef<{ x: number; y: number } | null>(null);
  const onDrawDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !tool) return;
    e.stopPropagation();
    const hit = toPoint(e);
    if (!hit) return;
    if (tool === 'erase') {
      const d = drawPrimRef.current?.hit(hit.x, hit.y, el.current!.clientWidth);
      if (d) saveDrawings(drawings.filter((x) => x.id !== d.id));
      return;
    }
    const info = toolInfo(tool);
    const cur = draftRef.current;
    if (cur) {
      // second click of a click-click shape
      saveDrawings([...drawings, { ...cur, pts: [cur.pts[0], hit.pt] }]);
      setDraft(null);
      setTool(null);
      return;
    }
    if (info.clicks === 1) {
      let text: string | undefined;
      if (tool === 'text') {
        text = window.prompt('Note text', '') ?? undefined;
        if (!text) return;
      }
      saveDrawings([...drawings, { id: newDrawingId(), coin, tool, pts: [hit.pt], color: drawColor, text }]);
      setTool(null);
      return;
    }
    drawStart.current = { x: hit.x, y: hit.y };
    try {
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* not a real pointer */
    }
    setDraft({ id: newDrawingId(), coin, tool, pts: [hit.pt, hit.pt], color: drawColor });
  };
  const onDrawMove = (e: React.PointerEvent) => {
    const cur = draftRef.current;
    if (!cur) return;
    const hit = toPoint(e);
    if (hit) setDraft({ ...cur, pts: [cur.pts[0], hit.pt] });
  };
  const onDrawUp = (e: React.PointerEvent) => {
    const start = drawStart.current;
    drawStart.current = null;
    const cur = draftRef.current;
    if (!cur || !start) return;
    const hit = toPoint(e);
    // a real drag finishes the shape; a plain click waits for the second click
    if (hit && Math.hypot(hit.x - start.x, hit.y - start.y) > 6) {
      saveDrawings([...drawings, { ...cur, pts: [cur.pts[0], hit.pt] }]);
      setDraft(null);
      setTool(null);
    }
  };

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

  /* ---- load data + live stream on coin/interval change ---- */
  useEffect(() => {
    const s = seriesRef.current!;
    const chart = chartRef.current!;
    const d = meta.priceDecimals ?? 4;
    s.candles.applyOptions({ priceFormat: { type: 'price', precision: d, minMove: 1 / 10 ** d } });
    chart.applyOptions({ timeScale: { secondsVisible: interval === '1s' } });
    let cancelled = false;
    let stopWs: (() => void) | null = null;
    let loadingOlder = false;
    let exhausted = false;
    setLoading(true);
    setError(null);

    const redrawAll = () => {
      const data = dataRef.current;
      const cs = data.candles;
      const stats = volumeStats(cs, interval);
      data.stats = new Map(stats.map((x) => [x.time, x]));
      data.byTime = new Map(cs.map((c) => [toChartTime(c.time), c]));
      s.candles.setData(cs.map((c) => ({ time: toChartTime(c.time) as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close })));
      s.vol.setData(cs.map((c) => ({ time: toChartTime(c.time) as UTCTimestamp, value: c.quoteVolume, color: volColor(c, data.stats.get(c.time)) })));
      applyIndRef.current(true);
      const last = cs[cs.length - 1];
      if (last) {
        lastLegend.current = { c: last, stat: data.stats.get(last.time) };
        setLegend(lastLegend.current);
      }
    };


    // a pair (ETH/BTC) is charted as the ratio of the two USDT perps
    const pair = pairParts(coin);
    const symA = coinMeta(pair ? pair[0] : coin).binance;
    const symB = pair ? coinMeta(pair[1]).binance : '';
    if (pair && interval === '1s') {
      setLoading(false);
      setError('1s charts aren’t available for pairs — pick 1m or higher');
      return () => {
        dataRef.current = { candles: [], stats: new Map(), byTime: new Map() };
      };
    }
    const load = (n: number, endTime?: number) =>
      pair ? fetchPairKlines(symA, symB, interval, n, endTime) : fetchKlines(symA, interval, n, endTime).then((candles) => ({ candles, lastA: undefined, lastB: undefined }));

    const limit = Math.min(1500, LOOKBACK[interval] + 700);
    load(limit)
      .then(({ candles: cs, lastA, lastB }) => {
        if (cancelled) return;
        dataRef.current.candles = cs;
        if (pair && cs.length) {
          // ratios can be tiny (ETH/BTC ≈ 0.03) or large (BTC/ETH ≈ 36) → pick the precision from the value
          const px = cs[cs.length - 1].close;
          const dp = px >= 1000 ? 1 : px >= 10 ? 3 : px >= 0.1 ? 4 : px >= 0.001 ? 6 : 9;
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
          s.vol.update({ time: t, value: c.quoteVolume, color: volColor(c, data.stats.get(c.time)) });
          applyIndRef.current(false);
          lastLegend.current = { c, stat: data.stats.get(c.time) };
          setLegend((cur) => (!cur || cur.c.time === c.time || cur.c.time === last?.time ? lastLegend.current : cur));
        };

        const sym = meta.binance.toLowerCase();
        if (pair) {
          // two live candle streams → one ratio candle
          setSource('ratio of Binance perps');
          let a = lastA;
          let b = lastB;
          stopWs = reconnectingWs({
            url: `${BINANCE_WS}?streams=${symA.toLowerCase()}@kline_${interval}/${symB.toLowerCase()}@kline_${interval}`,
            onMessage: (m) => {
              const k = m.data?.k;
              if (!k || cancelled) return;
              if (m.data.s === symA) a = wsKlineToCandle(k);
              else b = wsKlineToCandle(k);
              if (a && b && a.time === b.time) applyCandle(ratioCandle(a, b));
            },
          });
        } else if (interval === '1s' && uses1sTrades(meta.binance)) {
          // futures-only coin: build 1s candles from the perp trade stream
          setSource('Binance Perp · from trades');
          stopWs = reconnectingWs({
            url: `${BINANCE_WS}?streams=${sym}@aggTrade`,
            onMessage: (m) => {
              const d = m.data;
              if (!d || d.e !== 'aggTrade' || cancelled) return;
              const arr = dataRef.current.candles;
              applyCandle(tradeTo1s(arr[arr.length - 1], d));
            },
          });
        } else {
          setSource(isSpotInterval(interval) ? 'Binance Spot' : 'Binance Perp');
          stopWs = reconnectingWs({
            url: `${isSpotInterval(interval) ? BINANCE_SPOT_WS : BINANCE_WS}?streams=${sym}@kline_${interval}`,
            onMessage: (m) => {
              const k = m.data?.k;
              if (!k || cancelled) return;
              applyCandle(wsKlineToCandle(k));
            },
          });
        }
      })
      .catch((e) => !cancelled && setError(String(e.message ?? e)));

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
      stopWs?.();
      // when the window closes the chart is already gone by now
      if (chartRef.current) chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
      dataRef.current = { candles: [], stats: new Map(), byTime: new Map() };
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coin, interval]);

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
        <button className={coinSearch ? 'on' : ''} onClick={() => setCoinSearch((v) => !v)} title="Chart any coin">
          ⌕
        </button>
      </div>
      <div className="seg">
        {INTERVALS.map((i) => (
          <button key={i} className={i === interval ? 'on' : ''} onClick={() => setWinProps(win.id, { interval: i })}>
            {INTERVAL_LABEL[i]}
          </button>
        ))}
      </div>
      <div className="seg">
        <button
          className="fit-btn"
          title="Re-centre the chart on the latest price"
          onClick={fit}
        >
          ⤢
        </button>
        <button
          className={`draw-btn ${drawOpen ? 'on' : ''}`}
          onClick={() => {
            setDrawOpen((v) => !v);
            setTool(null);
            setDraft(null);
          }}
          title="Drawing tools — trend lines, horizontal lines, rectangles, Fibonacci, measure, notes"
        >
          ✎ Draw
        </button>
        <button className={`ind-btn ${searchOpen ? 'on' : ''}`} onClick={() => setSearchOpen((v) => !v)} title="Add indicators — EMA, SMA, RSI, Bollinger, VWAP, MACD">
          ƒx Indicators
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
      <div className={`chart-wrap ${drawOpen ? 'drawing-open' : ''}`}>
        <div ref={el} className="chart-el" />
        {tool && <div className={`draw-layer ${tool === 'erase' ? 'erase' : ''}`} onPointerDown={onDrawDown} onPointerMove={onDrawMove} onPointerUp={onDrawUp} />}
        {drawOpen && (
          <div className="draw-bar" onPointerDown={(e) => e.stopPropagation()}>
            <button className={!tool ? 'on' : ''} title="Cursor — move the chart (Esc)" onClick={() => (setTool(null), setDraft(null))}>
              ⌖
            </button>
            {TOOLS.map((t) => (
              <button key={t.id} className={tool === t.id ? 'on' : ''} title={`${t.name}${t.clicks === 2 ? ' — drag, or click two points' : ' — click on the chart'}`} onClick={() => (setTool(tool === t.id ? null : t.id), setDraft(null))}>
                {t.icon}
              </button>
            ))}
            <span className="draw-sep" />
            <label className="draw-color" title="Colour for new drawings" style={{ background: drawColor }}>
              <input
                type="color"
                value={drawColor}
                onChange={(e) => {
                  setDrawColor(e.target.value);
                  localStorage.setItem('term.drawcolor', e.target.value);
                }}
              />
            </label>
            <button className={tool === 'erase' ? 'on' : ''} title="Eraser — click a drawing to delete it" onClick={() => (setTool(tool === 'erase' ? null : 'erase'), setDraft(null))}>
              ⌫
            </button>
            <button className={hidden ? 'on' : ''} title={hidden ? 'Show drawings' : 'Hide drawings'} onClick={() => setWinProps(win.id, { drawHidden: !hidden })}>
              {hidden ? '◌' : '◉'}
            </button>
            <button title={`Delete all ${coin} drawings (Ctrl+Z brings them back)`} disabled={!mine.length} onClick={() => saveDrawings(drawings.filter((d) => d.coin !== coin))}>
              🗑
            </button>
          </div>
        )}
        {lg && (
          <div className="chart-legend">
            <div className="lg-row">
              <span className="lg-sym">
                {pairParts(coin) ? coin : meta.binance} · {INTERVAL_LABEL[interval]} · {source}
              </span>
              <span className="lg-time">{fmtTime(lg.c.time, interval === '1s')}</span>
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
                    Buy <b className={lg.stat.takerBuyPct >= 50 ? 'up' : 'down'}>{lg.stat.takerBuyPct.toFixed(0)}%</b>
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
                      <button className="ind-name" style={{ color: spec.color }} title={`${IND_DEFS[spec.type].full} — click to change its colour`} onClick={() => setColorFor((cur) => (cur === spec.id ? null : spec.id))}>
                        ━ {indLabel(spec)}
                      </button>
                      <b>{v == null ? '' : isPrice ? fmtPrice(coin, v) : v.toFixed(spec.type === 'rsi' ? 1 : 2)}</b>
                      <button className="ind-x" title="Remove" onClick={() => setSpecs(specs.filter((x) => x.id !== spec.id))}>
                        ✕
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
            placeholder="Chart any coin — DOGE, PEPE, HYPE…"
            active={[coin]}
            onPick={(c) => {
              setWinProps(win.id, { coin: c });
              setCoinSearch(false);
            }}
            onClose={() => setCoinSearch(false)}
          />
        )}
        {colorFor && specs.some((x) => x.id === colorFor) && (
          <ColorPicker spec={specs.find((x) => x.id === colorFor)!} onPick={(c) => setColor(colorFor, c)} onClose={() => setColorFor(null)} />
        )}
        {searchOpen && <IndicatorSearch active={specs} onAdd={addIndicator} onRemove={(id) => setSpecs(specs.filter((x) => x.id !== id))} onClose={() => setSearchOpen(false)} />}
        {loading && !error && <div className="chart-overlay">Loading {coin}…</div>}
        {error && <div className="chart-overlay err">{error}</div>}
      </div>
    </WindowFrame>
  );
}

/** Pick an indicator's colour: quick swatches, or any colour from the system picker. */
function ColorPicker({ spec, onPick, onClose }: { spec: IndSpec; onPick: (c: string) => void; onClose: () => void }) {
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
        {indLabel(spec)} colour
      </div>
      <div className="color-grid">
        {swatches.map((c) => (
          <button key={c} className={`color-sw ${c.toLowerCase() === spec.color.toLowerCase() ? 'on' : ''}`} style={{ background: c }} title={c} onClick={() => onPick(c)} />
        ))}
      </div>
      <label className="color-custom">
        Any colour
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(spec.color) ? spec.color : '#ffffff'} onChange={(e) => onPick(e.target.value)} />
      </label>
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
        placeholder="Search — 200 ema, rsi, sma 50, bollinger, vwap, macd"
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
      {active.length > 0 && (
        <div className="ind-active">
          <span className="muted">On chart:</span>
          {active.map((a) => (
            <span key={a.id} className="ind-tag" style={{ borderColor: a.color, color: a.color }}>
              {indLabel(a)}
              <button className="ind-x" onClick={() => onRemove(a.id)} title="Remove">
                ✕
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
