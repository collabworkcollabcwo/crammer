import { IconX } from '@tabler/icons-react';
import { LineStyle, type IChartApi, type IPriceLine, type ISeriesApi } from 'lightweight-charts';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { dirClass, fmtPct, fmtPrice } from '../lib/format';
import { useTicker } from '../lib/market';
import { cancelOrder, closePosition, fmtMoney, fmtSize, moveOrder, orderDraft, setDraft, setTpSl, useCrossPrices, usePaper } from '../lib/paper';
import { available, dirOf, feeRate, liqPrice, liqPriceNew, maxValue, openPnl, rules, toStep, unrealised, type Side } from '../lib/paperCore';
import { useStore } from '../lib/store';
import { DOWN, UP } from '../lib/theme';
import { plainName, type Coin } from '../lib/symbols';
import { num, plainPrice } from './PaperTicket';

const WARN = '#f5b041';

interface Line {
  key: string;
  /** 'draft': the order form's take profit or stop loss, not an order yet. 'preview': where the form's leverage would be liquidated. */
  kind: 'pos' | 'tp' | 'sl' | 'liq' | 'order' | 'draft' | 'preview';
  /** a draft: which of the two; a preview: for which side */
  which?: 'tp' | 'sl' | Side;
  price: number;
  color: string;
  style: LineStyle;
  /** dragging it to another price; returns why not, or null */
  move?: (price: number) => string | null;
}

/**
 * Paper trading on a chart: a line for the open position's entry, its take profit, its stop loss and its
 * liquidation price, and one for every waiting order, each with a tag that says what it is. Take profit,
 * stop loss and orders are moved by dragging their tag up or down; ✕ removes them (on the position: closes it).
 *
 * The order form puts its own here too (see OrderDraft in lib/paper.ts): the take profit and stop loss of
 * the order being set up, as lines to drag once their field was clicked into, and where its leverage would
 * be liquidated, for a few seconds after the leverage control was moved.
 */
export function PaperLines({
  chart,
  series,
  host,
  coin,
  onError,
  tagH = 20,
}: {
  chart: IChartApi;
  series: ISeriesApi<'Candlestick'>;
  host: HTMLElement;
  coin: Coin;
  onError: (text: string) => void;
  /** how tall a tag is, px (the phone's are taller: they are for a thumb) */
  tagH?: number;
}) {
  const acc = usePaper((s) => s.acc);
  const pos = acc.positions[coin];
  // (a cross position's liquidation price moves with the other cross positions' prices)
  const crossKey = useCrossPrices();
  const formCross = usePaper((s) => s.cross);
  const allOrders = usePaper((s) => s.acc.orders);
  const orders = useMemo(() => allOrders.filter((o) => o.coin === coin), [allOrders, coin]);
  const last = useTicker(coin)?.last;
  const formLev = usePaper((s) => s.leverage);
  const draftAll = useStore(orderDraft, (s) => s);
  const draft = draftAll.coin === coin ? draftAll : null;
  // the liquidation preview goes by itself when its time is up
  const [, expire] = useState(0);
  const liqShow = draft?.liq && draft.liq.until > Date.now() ? draft.liq : null;
  useEffect(() => {
    if (!liqShow) return;
    const timer = setTimeout(() => expire((n) => n + 1), Math.max(0, liqShow.until - Date.now()) + 30);
    return () => clearTimeout(timer);
  }, [liqShow]);
  const draftTp = draft?.tpLine ? num(draft.tp) : NaN;
  const draftSl = draft?.slLine ? num(draft.sl) : NaN;
  // (only a preview follows the live price: nothing else here has to be worked out again on every trade)
  const liqEntry = liqShow ? (liqShow.entry ?? last) : undefined;
  const [drag, setDrag] = useState<{ key: string; price: number } | null>(null);
  const dragRef = useRef<{ key: string; id: number; y0: number; moved: boolean; price: number } | null>(null);
  const name = plainName(coin);

  const lines = useMemo<Line[]>(() => {
    const out: Line[] = [];
    if (pos) {
      const side = pos.side === 'long' ? UP : DOWN;
      out.push({ key: 'pos', kind: 'pos', price: pos.entry, color: side, style: LineStyle.Solid });
      if (pos.tp != null) out.push({ key: 'tp', kind: 'tp', price: pos.tp, color: UP, style: LineStyle.Dashed, move: (p) => setTpSl(coin, { tp: p }) });
      if (pos.sl != null) out.push({ key: 'sl', kind: 'sl', price: pos.sl, color: DOWN, style: LineStyle.Dashed, move: (p) => setTpSl(coin, { sl: p }) });
      const liq = liqPrice(pos, acc);
      if (liq > 0) out.push({ key: 'liq', kind: 'liq', price: liq, color: WARN, style: LineStyle.Dotted });
    }
    for (const o of orders) out.push({ key: o.id, kind: 'order', price: o.price, color: o.side === 'long' ? UP : DOWN, style: LineStyle.LargeDashed, move: (p) => moveOrder(o.id, p) });
    // the order form's own: dragging one writes the price into its field
    const field = (which: 'tp' | 'sl') => (p: number) => (setDraft(coin, { [which]: plainPrice(coin, p) }), null);
    if (draftTp > 0) out.push({ key: 'new-tp', kind: 'draft', which: 'tp', price: draftTp, color: UP, style: LineStyle.Dashed, move: field('tp') });
    if (draftSl > 0) out.push({ key: 'new-sl', kind: 'draft', which: 'sl', price: draftSl, color: DOWN, style: LineStyle.Dashed, move: field('sl') });
    if (liqShow && liqEntry) {
      // (no size typed yet: a small position's, the first step of the exchange's table. Cross: the biggest
      // the balance opens at this leverage, because a small one would never be liquidated)
      const step = rules(coin).step;
      const rate = feeRate(acc, 'market', coin);
      const size = liqShow.size > 0 ? liqShow.size : liqShow.cross ? toStep((maxValue(available(acc), liqShow.lev, rate) * 0.9995) / liqEntry, step) : step || 1 / liqEntry;
      for (const side of ['long', 'short'] as const) {
        const v = size > 0 ? liqPriceNew(acc, { coin, side, size, entry: liqEntry, lev: liqShow.lev, cross: liqShow.cross }, size * liqEntry * rate) : 0;
        if (v > 0) out.push({ key: `liq-${side}`, kind: 'preview', which: side, price: v, color: WARN, style: LineStyle.SparseDotted });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos, acc, crossKey, orders, coin, draftTp, draftSl, liqShow, liqEntry]);

  // the form asked for a first take profit or stop loss line: a little way from the price, where it can be picked up
  const want = draft?.want ?? null;
  useEffect(() => {
    if (!want || !last || !draft) return;
    let span = last * 0.03;
    try {
      const r = series.priceScale().getVisibleRange();
      if (r) span = Math.abs(r.to - r.from);
    } catch {
      /* the chart is being taken down: a plain distance */
    }
    // a long's take profit is above the price and its stop loss below; a short's the other way round
    // (a short when the other of the two already says so, or when a short is open here)
    const other = num(want === 'tp' ? draft.sl : draft.tp);
    const short = other > 0 ? (want === 'tp' ? other > last : other < last) : pos?.side === 'short';
    const away = (want === 'tp' ? 1 : -1) * (short ? -1 : 1);
    let price = last + away * span * 0.12;
    if (want === 'sl') {
      // never beyond where the form's leverage would be liquidated: there it could not do anything
      const size = rules(coin).step || 1 / last;
      const liq = liqPriceNew(acc, { coin, side: short ? 'short' : 'long', size, entry: last, lev: formLev, cross: pos ? !!pos.cross : formCross });
      if (liq > 0 && (short ? price >= liq : price <= liq)) price = (last + liq) / 2;
    }
    setDraft(coin, { [want]: plainPrice(coin, price), want: null });
    // (only when asked: the price moving on must not move a line that is already there)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, last != null]);

  /* ---- the lines themselves: the chart's own price lines, so they scale and scroll with it ---- */
  const made = useRef(new Map<string, IPriceLine>());
  useEffect(() => {
    const map = made.current;
    const want = new Set(lines.map((l) => l.key));
    try {
      for (const [key, pl] of map) {
        if (want.has(key)) continue;
        series.removePriceLine(pl);
        map.delete(key);
      }
      for (const l of lines) {
        const opts = { price: drag?.key === l.key ? drag.price : l.price, color: l.color, lineWidth: 1 as const, lineStyle: l.style, axisLabelVisible: true, title: '' };
        const pl = map.get(l.key);
        if (pl) pl.applyOptions(opts);
        else map.set(l.key, series.createPriceLine(opts));
      }
    } catch {
      /* the chart is being taken down */
    }
  }, [lines, drag, series]);
  useEffect(() => {
    const map = made.current;
    return () => {
      for (const pl of map.values()) {
        try {
          series.removePriceLine(pl);
        } catch {
          /* the chart went first */
        }
      }
      map.clear();
    };
  }, [series]);

  /* ---- the tags follow their lines (the chart has no "price scale changed" event: checked every frame) ---- */
  const tagEls = useRef(new Map<string, HTMLDivElement>());
  const where = useRef<{ key: string; price: number }[]>([]);
  where.current = lines.map((l) => ({ key: l.key, price: drag?.key === l.key ? drag.price : l.price }));
  const any = lines.length > 0;
  useEffect(() => {
    if (!any) return;
    let raf = 0;
    const place = () => {
      raf = requestAnimationFrame(place);
      let paneH: number;
      let scaleW: number;
      try {
        paneH = chart.panes()[0]?.getHeight() ?? host.clientHeight;
        scaleW = series.priceScale().width();
      } catch {
        return;
      }
      // the ones in view, top to bottom, nudged apart so no two cover each other
      const rows: { key: string; y: number }[] = [];
      for (const w of where.current) {
        const y = series.priceToCoordinate(w.price);
        if (y != null && y >= 4 && y <= paneH - 4) rows.push({ key: w.key, y });
      }
      rows.sort((a, b) => a.y - b.y);
      const at = new Map<string, number>();
      let prev = -Infinity;
      for (const r of rows) {
        prev = Math.max(r.y, prev + tagH + 2);
        at.set(r.key, prev);
      }
      for (const [key, el] of tagEls.current) {
        const y = at.get(key);
        const css = y == null ? 'off' : `${Math.round(y - tagH / 2)}|${Math.round(scaleW)}`;
        if (el.dataset.at === css) continue;
        el.dataset.at = css;
        el.style.visibility = y == null ? 'hidden' : 'visible';
        if (y != null) {
          el.style.transform = `translateY(${Math.round(y - tagH / 2)}px)`;
          el.style.right = `${Math.round(scaleW) + 8}px`;
        }
      }
    };
    raf = requestAnimationFrame(place);
    return () => cancelAnimationFrame(raf);
  }, [any, chart, series, host, tagH]);

  /* ---- dragging a tag moves its line ---- */
  const onDown = (l: Line) => (e: ReactPointerEvent<HTMLDivElement>) => {
    // (the chart underneath must not start panning or drawing from this press)
    e.stopPropagation();
    if (!l.move || e.button !== 0 || (e.target as Element).closest('button')) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { key: l.key, id: e.pointerId, y0: e.clientY, moved: false, price: l.price };
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.id) return;
    if (!d.moved && Math.abs(e.clientY - d.y0) < 3) return;
    d.moved = true;
    const p = series.coordinateToPrice(e.clientY - host.getBoundingClientRect().top);
    if (p == null || !(p > 0)) return;
    d.price = +plainPrice(coin, p);
    setDrag({ key: d.key, price: d.price });
    // (the order form's own lines: its field shows the price while the line is moving)
    const l = lines.find((x) => x.key === d.key);
    if (l?.kind === 'draft') l.move?.(d.price);
  };
  const onUp = (l: Line) => (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.id) return;
    dragRef.current = null;
    if (d.moved && l.move) {
      const err = l.move(d.price);
      if (err) onError(err);
    }
    setDrag(null);
  };
  const onCancel = () => {
    dragRef.current = null;
    setDrag(null);
  };

  /** A first take profit or stop loss, a little way from the price, to drag from there. */
  const addLevel = (which: 'tp' | 'sl') => {
    if (!pos || !last) return;
    const r = series.priceScale().getVisibleRange();
    const span = r ? Math.abs(r.to - r.from) : last * 0.03;
    const away = dirOf(pos.side) * (which === 'tp' ? 1 : -1);
    let price = last + away * span * 0.12;
    if (which === 'sl') {
      // never beyond the liquidation price, where it could not do anything
      const liq = liqPrice(pos, acc);
      if (liq > 0 && (pos.side === 'long' ? price <= liq : price >= liq)) price = (last + liq) / 2;
    }
    const err = setTpSl(coin, { [which]: +plainPrice(coin, price) });
    if (err) onError(err);
  };

  if (!any) return null;
  const pnl = pos && last ? openPnl(pos, last) : undefined;
  const at = (l: Line) => (drag?.key === l.key ? drag.price : l.price);

  return createPortal(
    <div className={`pl-layer ${tagH > 20 ? 'big' : ''}`} style={{ '--pl-h': `${tagH}px` } as CSSProperties}>
      {lines.map((l) => {
        const order = l.kind === 'order' ? orders.find((o) => o.id === l.key) : undefined;
        const moving = drag?.key === l.key;
        return (
          <div
            key={l.key}
            ref={(el) => {
              if (el) tagEls.current.set(l.key, el);
              else tagEls.current.delete(l.key);
            }}
            className={`pl-tag pl-${l.kind} ${l.move ? 'movable' : ''} ${moving ? 'moving' : ''}`}
            data-which={l.which}
            style={{ borderColor: l.color, visibility: 'hidden' }}
            onPointerDown={onDown(l)}
            onPointerMove={onMove}
            onPointerUp={onUp(l)}
            onPointerCancel={onCancel}
            title={l.kind === 'preview' ? `Where a ${l.which} opened now at this leverage would be liquidated (nothing is open: this goes away by itself)` : l.kind === 'draft' ? 'The order form’s: drag up or down to set it' : l.move ? 'Drag up or down to move it' : undefined}
          >
            {l.kind === 'pos' && pos && (
              <>
                <b style={{ background: l.color }}>
                  {pos.side === 'long' ? 'LONG' : 'SHORT'}
                  <i className="pl-size"> {fmtSize(pos.size)}</i>
                </b>
                <span className={dirClass(pnl)}>{fmtMoney(pnl, true)}</span>
                {pos.tp == null && (
                  <button className="pl-add up" onClick={() => addLevel('tp')} title="Add a take profit line (then drag it where you want it)">
                    TP
                  </button>
                )}
                {pos.sl == null && (
                  <button className="pl-add down" onClick={() => addLevel('sl')} title="Add a stop loss line (then drag it where you want it)">
                    SL
                  </button>
                )}
                <button
                  className="pl-x"
                  onClick={() => {
                    void closePosition(coin).then((err) => err && onError(err));
                  }}
                  title={`Close the ${name} ${pos.side} at the price right now`}
                  aria-label="Close position"
                >
                  <IconX size={11} stroke={2.5} />
                </button>
              </>
            )}
            {(l.kind === 'tp' || l.kind === 'sl') && pos && (
              <>
                <b style={{ background: l.color }}>{l.kind === 'tp' ? 'TP' : 'SL'}</b>
                <span className={dirClass(unrealised(pos, at(l)))}>{fmtMoney(unrealised(pos, at(l)), true)}</span>
                {moving && <span className="pl-px">{fmtPrice(coin, at(l))}</span>}
                <button
                  className="pl-x"
                  onClick={() => {
                    const err = setTpSl(coin, { [l.kind]: null });
                    if (err) onError(err);
                  }}
                  title={`Remove the ${l.kind === 'tp' ? 'take profit' : 'stop loss'}`}
                  aria-label={`Remove the ${l.kind === 'tp' ? 'take profit' : 'stop loss'}`}
                >
                  <IconX size={11} stroke={2.5} />
                </button>
              </>
            )}
            {l.kind === 'liq' && <b style={{ background: l.color }}>LIQ</b>}
            {l.kind === 'preview' && liqShow && (
              <>
                <b style={{ background: l.color }}>LIQ</b>
                <span>
                  {l.which} {liqShow.lev}x{liqShow.cross && !(liqShow.size > 0) ? ' · max size' : ''}
                </span>
              </>
            )}
            {l.kind === 'draft' && (l.which === 'tp' || l.which === 'sl') && (
              <>
                <b style={{ background: l.color }}>{l.which === 'tp' ? 'TP' : 'SL'}</b>
                <span>
                  <i className="pl-size">new order · </i>
                  {last ? fmtPct((at(l) / last - 1) * 100) : ''}
                </span>
                {moving && <span className="pl-px">{fmtPrice(coin, at(l))}</span>}
                <button
                  className="pl-x"
                  onClick={() => setDraft(coin, { [l.which as 'tp' | 'sl']: '', [`${l.which}Line`]: false })}
                  title={`Take the ${l.which === 'tp' ? 'take profit' : 'stop loss'} off the order form`}
                  aria-label={`Remove the ${l.which === 'tp' ? 'take profit' : 'stop loss'} from the order form`}
                >
                  <IconX size={11} stroke={2.5} />
                </button>
              </>
            )}
            {order && (
              <>
                <b style={{ background: l.color }}>
                  {order.side === 'long' ? 'BUY' : 'SELL'} {order.type.toUpperCase()}
                </b>
                <span>
                  <i className="pl-size">{fmtSize(order.size)} · </i>
                  {fmtMoney(order.size * at(l))}
                </span>
                {moving && <span className="pl-px">{fmtPrice(coin, at(l))}</span>}
                <button className="pl-x" onClick={() => cancelOrder(order.id)} title="Cancel this order" aria-label="Cancel order">
                  <IconX size={11} stroke={2.5} />
                </button>
              </>
            )}
          </div>
        );
      })}
    </div>,
    host,
  );
}
