import { CandlestickSeries, ColorType, createChart, CrosshairMode, HistogramSeries, LineSeries, LineStyle, type IChartApi, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { BINANCE_WS, fetchKlines, wsKlineToCandle, type Candle } from '../lib/binance';
import { fmtPct, fmtPrice, fmtUsd } from '../lib/format';
import { ema, rsi } from '../lib/indicators';
import { market, setOiExtra, useTicker } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { useStore } from '../lib/store';
import { meta, useMyCoins, type Coin, type Interval } from '../lib/symbols';
import { alpha, BORDER, DOWN, GRID, MONO, MUTED, toChartTime, UP } from '../lib/theme';
import { reconnectingWs } from '../lib/ws';
import { Chips, CoinSheet, Pct, Star, tap } from './shared';

const TFS: { id: Interval; label: string }[] = [
  { id: '1m', label: '1m' },
  { id: '5m', label: '5m' },
  { id: '15m', label: '15m' },
  { id: '1h', label: '1H' },
  { id: '4h', label: '4H' },
  { id: '1d', label: '1D' },
];
const BG = '#07090c';
const EMA_FAST = '#4ea1ff';
const EMA_SLOW = '#c792ea';
const RSI_COLOR = '#e5c07b';

const tm = (ms: number) => toChartTime(ms) as UTCTimestamp;

export function MChart({ coin, onCoin }: { coin: Coin; onCoin: (c: Coin) => void }) {
  const [interval, setIv] = useState<Interval>(() => (localStorage.getItem('term.m.iv') as Interval) || '15m');
  const [showEma, setShowEma] = useState(() => localStorage.getItem('term.m.ema') !== '0');
  const [showRsi, setShowRsi] = useState(() => localStorage.getItem('term.m.rsi') === '1');
  const [picked, setPicked] = useState<Candle | null>(null);
  const [status, setStatus] = useState<'loading' | 'ok' | string>('loading');
  const [searching, setSearching] = useState(false);

  const t = useTicker(coin);
  const funding = useStore(market, (s) => s.funding[coin]);
  const oi = useStore(market, (s) => s.oi[coin]);
  const supply = useSupply();
  const myCoins = useMyCoins();
  const pills = myCoins.includes(coin) ? myCoins : [coin, ...myCoins];

  const el = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const sRef = useRef<{ candles: ISeriesApi<'Candlestick'>; vol: ISeriesApi<'Histogram'>; fast: ISeriesApi<'Line'>; slow: ISeriesApi<'Line'> } | null>(null);
  const rsiRef = useRef<ISeriesApi<'Line'> | null>(null);
  const data = useRef<{ candles: Candle[]; byTime: Map<number, Candle> }>({ candles: [], byTime: new Map() });
  const drawRsi = useRef<() => void>(() => {});

  useEffect(() => localStorage.setItem('term.m.iv', interval), [interval]);
  useEffect(() => localStorage.setItem('term.m.ema', showEma ? '1' : '0'), [showEma]);
  useEffect(() => localStorage.setItem('term.m.rsi', showRsi ? '1' : '0'), [showRsi]);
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
      crosshair: { mode: CrosshairMode.Magnet, vertLine: { color: '#4a5462', labelBackgroundColor: '#2a313b' }, horzLine: { color: '#4a5462', labelBackgroundColor: '#2a313b' } },
      rightPriceScale: { borderColor: BORDER, scaleMargins: { top: 0.08, bottom: 0.24 } },
      timeScale: { borderColor: BORDER, timeVisible: true, secondsVisible: false, rightOffset: 4 },
      // a vertical drag scrolls the page; horizontal pans the chart; pinch zooms
      handleScroll: { vertTouchDrag: false, horzTouchDrag: true, pressedMouseMove: true, mouseWheel: true },
      handleScale: { pinch: true, axisPressedMouseMove: true, mouseWheel: true },
      kineticScroll: { touch: true, mouse: false },
    });
    const candles = chart.addSeries(CandlestickSeries, { upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: DOWN });
    const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    const line = (color: string) => chart.addSeries(LineSeries, { color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    sRef.current = { candles, vol, fast: line(EMA_FAST), slow: line(EMA_SLOW) };
    chartRef.current = chart;
    chart.subscribeCrosshairMove((p) => setPicked(p.time ? (data.current.byTime.get(p.time as number) ?? null) : null));
    return () => {
      chart.remove();
      chartRef.current = null;
      sRef.current = null;
      rsiRef.current = null;
    };
  }, []);

  /* ---- data: history + live candles ---- */
  useEffect(() => {
    const s = sRef.current!;
    const chart = chartRef.current!;
    let cancelled = false;
    let stop: (() => void) | null = null;
    setStatus('loading');
    setPicked(null);

    const drawLines = (full: boolean) => {
      const cs = data.current.candles;
      const closes = cs.map((c) => c.close);
      const put = (ser: ISeriesApi<'Line'>, vals: (number | null)[]) => {
        if (full) ser.setData(cs.map((c, i) => (vals[i] == null ? { time: tm(c.time) } : { time: tm(c.time), value: vals[i]! })));
        else {
          const v = vals[vals.length - 1];
          if (v != null) ser.update({ time: tm(cs[cs.length - 1].time), value: v });
        }
      };
      put(s.fast, ema(closes, 20));
      put(s.slow, ema(closes, 50));
      if (rsiRef.current) put(rsiRef.current, rsi(closes, 14));
    };
    drawRsi.current = () => drawLines(true);

    fetchKlines(meta(coin).binance, interval, 600)
      .then((cs) => {
        if (cancelled) return;
        data.current = { candles: cs, byTime: new Map(cs.map((c) => [tm(c.time), c])) };
        const px = cs[cs.length - 1]?.close ?? 1;
        const dp = meta(coin).priceDecimals ?? (px >= 1000 ? 1 : px >= 10 ? 3 : px >= 0.1 ? 4 : px >= 0.001 ? 6 : 9);
        s.candles.applyOptions({ priceFormat: { type: 'price', precision: dp, minMove: 1 / 10 ** dp } });
        s.candles.setData(cs.map((c) => ({ time: tm(c.time), open: c.open, high: c.high, low: c.low, close: c.close })));
        s.vol.setData(cs.map((c) => ({ time: tm(c.time), value: c.quoteVolume, color: alpha(c.close >= c.open ? UP : DOWN, 0.45) })));
        drawLines(true);
        s.candles.priceScale().applyOptions({ autoScale: true });
        chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, cs.length - 70), to: cs.length + 4 });
        setStatus('ok');

        stop = reconnectingWs({
          url: `${BINANCE_WS}?streams=${meta(coin).binance.toLowerCase()}@kline_${interval}`,
          onMessage: (m) => {
            const k = m.data?.k;
            if (!k || cancelled) return;
            const c = wsKlineToCandle(k);
            const arr = data.current.candles;
            const last = arr[arr.length - 1];
            if (last && c.time === last.time) arr[arr.length - 1] = c;
            else if (!last || c.time > last.time) arr.push(c);
            else return;
            data.current.byTime.set(tm(c.time), c);
            s.candles.update({ time: tm(c.time), open: c.open, high: c.high, low: c.low, close: c.close });
            s.vol.update({ time: tm(c.time), value: c.quoteVolume, color: alpha(c.close >= c.open ? UP : DOWN, 0.45) });
            drawLines(false);
          },
        });
      })
      .catch(() => !cancelled && setStatus(`Couldn't load ${coin} — check your connection`));

    return () => {
      cancelled = true;
      stop?.();
    };
  }, [coin, interval]);

  /* ---- toggles ---- */
  useEffect(() => {
    sRef.current?.fast.applyOptions({ visible: showEma });
    sRef.current?.slow.applyOptions({ visible: showEma });
  }, [showEma]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (showRsi && !rsiRef.current) {
      const r = chart.addSeries(LineSeries, { color: RSI_COLOR, lineWidth: 1, priceLineVisible: false, lastValueVisible: true, title: 'RSI', crosshairMarkerVisible: false, autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }) }, 1);
      [70, 30].forEach((lvl) => r.createPriceLine({ price: lvl, color: '#5b6472', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: '' }));
      rsiRef.current = r;
      chart.panes().forEach((p, i) => p.setStretchFactor(i === 0 ? 3 : 1));
      drawRsi.current();
    } else if (!showRsi && rsiRef.current) {
      chart.removeSeries(rsiRef.current);
      rsiRef.current = null;
      for (let i = chart.panes().length - 1; i >= 1; i--) chart.removePane(i);
    }
  }, [showRsi]);

  const last = data.current.candles[data.current.candles.length - 1];
  const c = picked ?? last;
  const cChg = c ? ((c.close - c.open) / c.open) * 100 : 0;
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
            ⌕
          </button>
        </div>
        <div className="m-quote">
          <div>
            <div className="m-quote-name">
              <Star coin={coin} /> <b>{coin}</b> <span>{meta(coin).name !== coin ? meta(coin).name : 'Perp'}</span>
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

      <div className="m-ohlc">
        {c ? (
          <>
            <span>
              O <b>{fmtPrice(coin, c.open)}</b>
            </span>
            <span>
              H <b>{fmtPrice(coin, c.high)}</b>
            </span>
            <span>
              L <b>{fmtPrice(coin, c.low)}</b>
            </span>
            <span>
              C <b className={cChg >= 0 ? 'up' : 'down'}>{fmtPrice(coin, c.close)}</b>
            </span>
            <b className={cChg >= 0 ? 'up' : 'down'}>{fmtPct(cChg)}</b>
          </>
        ) : (
          <span className="muted">Drag across the chart to read a candle</span>
        )}
      </div>

      <div className="m-chart">
        <div ref={el} className="m-chart-el" />
        {status !== 'ok' && <div className={`m-chart-cover ${status !== 'loading' ? 'err' : ''}`}>{status === 'loading' ? `Loading ${coin}…` : status}</div>}
      </div>

      <div className="m-chart-controls">
        <Chips options={TFS} value={interval} onChange={setIv} className="m-chips-tf" />
        <div className="m-toggles">
          <button
            className={`m-chip ${showEma ? 'on' : ''}`}
            onClick={() => {
              tap();
              setShowEma((v) => !v);
            }}
          >
            <i style={{ background: EMA_FAST }} />
            <i style={{ background: EMA_SLOW }} /> EMA 20/50
          </button>
          <button
            className={`m-chip ${showRsi ? 'on' : ''}`}
            onClick={() => {
              tap();
              setShowRsi((v) => !v);
            }}
          >
            <i style={{ background: RSI_COLOR }} /> RSI
          </button>
        </div>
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
            <label>Funding / 8h</label>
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
    </div>
  );
}
