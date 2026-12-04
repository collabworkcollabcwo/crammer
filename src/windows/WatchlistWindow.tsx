import { IconPlus, IconX } from '@tabler/icons-react';
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { CoinSearch } from '../components/CoinSearch';
import { arrow, dirClass, fmtPct, fmtPrice, fmtUsd } from '../lib/format';
import { useNow } from '../lib/hooks';
import { fundingApr, liqTotals, market } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { useStore } from '../lib/store';
import { addMyCoin, getMyCoins, meta, moveMyCoin, removeMyCoin, useMyCoins, type Coin } from '../lib/symbols';
import { WindowFrame } from './WindowFrame';
import { showChart, type Win } from './workspace';

/** columns a narrow window gives up, least important first (counted from 1: Liq, Open int., range, Funding, Mkt cap, 24h vol) */
const DROP_ORDER = [9, 8, 5, 7, 4, 6];

/** Your coins only — add any coin with the search, remove with ✕, drag a row up or down to reorder. */
export function WatchlistWindow({ win, focused }: { win: Win; focused: boolean }) {
  const s = useStore(market, (x) => x);
  const now = useNow(5000);
  const myCoins = useMyCoins();
  const supply = useSupply();
  const [adding, setAdding] = useState<CSSProperties | null>(null);
  const addBtn = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLTableSectionElement>(null);
  const [dragging, setDragging] = useState<Coin | null>(null);
  /** a drag that just ended mustn't also click the row (that would open its chart) */
  const justDragged = useRef(false);

  // A window too narrow for every column shows fewer of them, whole, instead of cutting one in half
  // at the edge with the rest out of sight.
  const wrap = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = wrap.current;
    const table = el?.querySelector('table');
    if (!el || !table) return;
    const fit = () => {
      table.dataset.drop = ''; // measured with every column showing
      const widths = [...table.querySelectorAll<HTMLElement>('thead th')].map((th) => th.offsetWidth);
      let total = widths.reduce((a, b) => a + b, 0);
      const out: number[] = [];
      for (const col of DROP_ORDER) {
        if (total <= el.clientWidth + 0.5) break;
        total -= widths[col - 1] ?? 0;
        out.push(col);
      }
      table.dataset.drop = out.join(' ');
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [myCoins.join(',')]);

  /** press a row and move it up or down: it takes its new spot as the pointer passes the others' middles */
  const startDrag = (coin: Coin) => (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    const sy = e.clientY;
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved) {
        if (Math.abs(ev.clientY - sy) < 5) return;
        moved = true;
        setDragging(coin);
        document.body.classList.add('reordering');
      }
      const rows = [...(body.current?.querySelectorAll<HTMLElement>('tr[data-coin]') ?? [])];
      const list = getMyCoins();
      const from = list.indexOf(coin);
      let to = from;
      rows.forEach((row) => {
        const i = list.indexOf(row.dataset.coin!);
        const r = row.getBoundingClientRect();
        const mid = r.top + r.height / 2;
        if (i > from && ev.clientY > mid) to = Math.max(to, i);
        if (i < from && ev.clientY < mid) to = Math.min(to, i);
      });
      if (to !== from) moveMyCoin(coin, to);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (!moved) return;
      setDragging(null);
      document.body.classList.remove('reordering');
      justDragged.current = true;
      setTimeout(() => (justDragged.current = false), 0);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const toolbar = (
    <div className="seg">
      <button
        ref={addBtn}
        className={`ind-btn ${adding ? 'on' : ''}`}
        title="Search any coin and add it to your watchlist"
        onClick={() => {
          if (adding) return setAdding(null);
          const r = addBtn.current!.getBoundingClientRect();
          setAdding({ position: 'fixed', top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 486)) });
        }}
      >
        <IconPlus size={12} stroke={2.5} /> Add coin
      </button>
    </div>
  );

  return (
    <WindowFrame win={win} focused={focused} code="W" title="Watchlist" toolbar={toolbar}>
      {adding && (
        <CoinSearch
          style={adding}
          active={myCoins}
          onPick={(c) => {
            addMyCoin(c);
            setAdding(null);
          }}
          onClose={() => setAdding(null)}
        />
      )}
      <div className="wl-wrap" ref={wrap}>
        <table className="wl">
          <thead>
            <tr>
              <th>Coin</th>
              <th className="r">Last</th>
              <th className="r">24h</th>
              <th className="r" title="Market cap = circulating supply (CoinGecko) × live price">
                Mkt cap
              </th>
              <th>24h range</th>
              <th className="r">24h vol</th>
              <th className="r" title="Funding per payment and how often it is paid (yearly rate in the tooltip)">
                Funding
              </th>
              <th className="r">Open int.</th>
              <th className="r" title="Liquidations in the last hour: longs / shorts">
                Liq 1h L / S
              </th>
            </tr>
          </thead>
          <tbody ref={body}>
            {myCoins.map((coin) => {
              const name = meta(coin).name;
              const t = s.tickers[coin];
              const f = s.funding[coin];
              const liq = liqTotals(s.liqs, coin, now - 3_600_000);
              const rangePos = t ? ((t.last - t.low24) / Math.max(1e-9, t.high24 - t.low24)) * 100 : 50;
              return (
                <tr
                  key={coin}
                  data-coin={coin}
                  className={dragging === coin ? 'dragging' : ''}
                  onPointerDown={startDrag(coin)}
                  onClick={(e) => !justDragged.current && showChart(coin, undefined, e.shiftKey)}
                  title={`Show ${name} on the chart (shift-click: new window) · drag up or down to reorder`}
                >
                  <td>
                    {myCoins.length > 1 && (
                      <button
                        className="wl-act rm"
                        title={`Remove ${coin} from your watchlist`}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeMyCoin(coin);
                        }}
                      >
                        <IconX size={11} stroke={2.25} />
                      </button>
                    )}
                    <span className="wl-grip" aria-hidden="true">
                      ⋮⋮
                    </span>
                    <b>{coin}</b> {name !== coin && <span className="muted small">{name}</span>}
                  </td>
                  <td className={`r px ${t?.tick === 1 ? 'tick-up' : t?.tick === -1 ? 'tick-down' : ''}`} key={t?.ts}>
                    {fmtPrice(coin, t?.last)}
                  </td>
                  <td className={`r ${dirClass(t?.chgPct)}`}>
                    <b>
                      {arrow(t?.chgPct)} {fmtPct(t?.chgPct)}
                    </b>
                  </td>
                  <td className="r">
                    <b>{fmtUsd(marketCap(supply, coin, t?.last))}</b>
                  </td>
                  <td>
                    <div className="range" title={t ? `Low ${fmtPrice(coin, t.low24)} · High ${fmtPrice(coin, t.high24)}` : ''}>
                      <div className="range-fill" style={{ left: `${Math.max(0, Math.min(100, rangePos))}%` }} />
                    </div>
                  </td>
                  <td className="r">{fmtUsd(t?.quoteVol24)}</td>
                  <td className={`r ${dirClass(f?.rate)}`} title={f ? `${(fundingApr(f) * 100).toFixed(1)}% a year (paid every ${f.hours}h)` : ''}>
                    {f ? (
                      <>
                        {(f.rate * 100).toFixed(4)}%<span className="muted small"> /{f.hours}h</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="r">{fmtUsd(s.oi[coin] != null && t ? s.oi[coin]! * t.last : null)}</td>
                  <td className="r">
                    <span className="down">{fmtUsd(liq.long, 0)}</span> / <span className="up">{fmtUsd(liq.short, 0)}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="wl-hint muted">Your watchlist holds only the coins you add. Drag a row to reorder, click one to chart it.</div>
      </div>
    </WindowFrame>
  );
}
