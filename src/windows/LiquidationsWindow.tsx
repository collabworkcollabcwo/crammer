import { useMemo, useState } from 'react';
import { fmtPrice, fmtTime, fmtUsd } from '../lib/format';
import { useNow } from '../lib/hooks';
import { LIQ_LINE_SIZES, liqOverlay, togglePin, useLiqOverlay } from '../lib/liqOverlay';
import { coverageNote, liqTotals, liveSince, market } from '../lib/market';
import { useStore } from '../lib/store';
import { meta, useMyCoins, type Coin } from '../lib/symbols';
import { WindowFrame } from './WindowFrame';
import { setWinProps, showChart, type Win } from './workspace';

const MIN_SIZES = [0, 10_000, 50_000, 100_000, 1_000_000];
const EXCH_NAME = { BIN: 'Binance', BYB: 'Bybit', OKX: 'OKX' } as const;

export function LiquidationsWindow({ win, focused }: { win: Win; focused: boolean }) {
  const coin = win.props.coin as Coin | undefined;
  const [minUsd, setMinUsd] = useState(10_000);
  const liqs = useStore(market, (s) => s.liqs);
  const conn = useStore(market, (s) => s.conn);
  const now = useNow(5000);
  const myCoins = useMyCoins();
  const ov = useLiqOverlay();

  const tape = useMemo(() => {
    const out = [];
    for (let i = liqs.length - 1; i >= 0 && out.length < 250; i--) {
      const l = liqs[i];
      if (coin && l.coin !== coin) continue;
      if (l.usd < minUsd) continue;
      out.push(l);
    }
    return out;
  }, [liqs, coin, minUsd]);

  const h1 = liqTotals(liqs, coin ?? null, now - 3_600_000);
  const h24 = liqTotals(liqs, coin ?? null, now - 86_400_000);
  const since = liveSince(liqs);

  // the window flips between the liquidations and a second side (empty for now)
  const side = win.props.tab === 'b' ? 'b' : 'liq';
  const flip = (
    <div className="seg flip-seg">
      <button className={side === 'liq' ? 'on' : ''} onClick={() => setWinProps(win.id, { tab: 'liq' })}>
        Liquidations
      </button>
      <button className={side === 'b' ? 'on' : ''} onClick={() => setWinProps(win.id, { tab: 'b' })} title="Second side — coming later">
        ⇄ 2
      </button>
    </div>
  );
  const toolbar = side === 'b' ? null : (
    <>
      <div className="seg">
        <button className={!coin ? 'on' : ''} onClick={() => setWinProps(win.id, { coin: undefined })}>
          ALL
        </button>
        {myCoins.map((c) => (
          <button key={c} className={coin === c ? 'on' : ''} onClick={() => setWinProps(win.id, { coin: c })}>
            {c}
          </button>
        ))}
      </div>
      <select className="sel" value={minUsd} onChange={(e) => setMinUsd(+e.target.value)} title="Minimum size">
        {MIN_SIZES.map((m) => (
          <option key={m} value={m}>
            ≥ {m ? fmtUsd(m, 0) : 'any'}
          </option>
        ))}
      </select>
      <div className="seg">
        <button
          className={`ind-btn ${ov.showAll ? 'on' : ''}`}
          title="Draw all big liquidations on the charts as lines at their price. Use ★ on a row to draw just that one."
          onClick={() => liqOverlay.set({ showAll: !ov.showAll })}
        >
          {ov.showAll ? '◉ ON CHART' : '○ ON CHART'}
        </button>
      </div>
    </>
  );

  return (
    <WindowFrame win={win} focused={focused} code="LIQ" title={flip} toolbar={toolbar} dragAnywhere closeToBar>
      {side === 'b' ? (
        <div className="empty flip-empty">Empty for now — this side gets its function later.</div>
      ) : (
      <div className="liq">
        <div className="liq-totals">
          <LiqBar label="1h" long={h1.long} short={h1.short} note={coverageNote(since, 3_600_000, now)} />
          <LiqBar label="24h" long={h24.long} short={h24.short} note={coverageNote(since, 86_400_000, now)} />
          <div className="liq-conn">
            {(['binance', 'bybit', 'okx'] as const).map((k) => (
              <span key={k} className={conn[k] ? 'ok' : 'off'} title={conn[k] ? 'connected' : 'reconnecting…'}>
                ● {k}
              </span>
            ))}
          </div>
        </div>
        <div className="liq-calc">
          <span className="muted" title="Which liquidations are drawn on the charts when ON CHART is switched on. Use ★ on a row to draw just that one.">
            Chart lines
          </span>
          <div className="seg">
            {LIQ_LINE_SIZES.map((m) => (
              <button key={m} className={ov.minUsd === m ? 'on' : ''} onClick={() => liqOverlay.set({ minUsd: m })} title={`Only liquidations of ${fmtUsd(m, 0)} or more`}>
                ≥ {fmtUsd(m, 0)}
              </button>
            ))}
          </div>
          <span className="muted liq-how">★ a row = show just that one · ON CHART = show them all</span>
          {ov.pinned.length > 0 && (
            <button className="link-btn small" onClick={() => liqOverlay.set({ pinned: [] })} title="Remove every individually picked line">
              clear ★ ({ov.pinned.length})
            </button>
          )}
        </div>
        <div className="tape">
          <div className="tape-row tape-head">
            <span>Time</span>
            <span>Venue</span>
            <span>Coin</span>
            <span>Side</span>
            <span className="r">Price</span>
            <span className="r">Size</span>
            <span title="★ = draw this liquidation on the chart">★</span>
          </div>
          {tape.length === 0 && (
            <div className="empty">
              {(() => {
                const pool = liqs.filter((l) => !coin || l.coin === coin);
                if (!pool.length) return <>Waiting for {coin ?? ''} liquidations…</>;
                const biggest = pool.reduce((a, b) => (b.usd > a.usd ? b : a));
                return (
                  <>
                    No {coin ?? ''} liquidation ≥ {fmtUsd(minUsd, 0)} in the last 24h — the biggest was {fmtUsd(biggest.usd)} ({pool.length} total).
                    <br />
                    <button className="link-btn" onClick={() => setMinUsd(0)}>
                      Show all sizes
                    </button>
                  </>
                );
              })()}
            </div>
          )}
          {tape.map((l) => {
            const big = l.usd >= meta(l.coin).bigLiq;
            const huge = l.usd >= meta(l.coin).bigLiq * 4;
            return (
              <div
                key={l.id}
                data-coin={l.coin}
                className={`tape-row clickable ${ov.pinned.includes(l.id) ? 'pinned' : ''} ${l.side === 'long' ? 'liq-long' : 'liq-short'} ${big ? 'big' : ''} ${huge ? 'huge' : ''} ${now - l.ts < 4000 ? 'fresh' : ''}`}
                title={ov.pinned.includes(l.id) ? 'On the chart — click to remove it' : 'Click to show where this position was liquidated on the chart'}
                onClick={() => {
                  // any size: a dot on the chart where it happened, with a line at the price
                  const adding = !ov.pinned.includes(l.id);
                  togglePin(l.id);
                  if (adding) showChart(l.coin);
                }}
              >
                <span className="muted">{fmtTime(l.ts)}</span>
                <span className="muted">{EXCH_NAME[l.exch]}</span>
                <span>{l.coin}</span>
                <span className={l.side === 'long' ? 'down' : 'up'}>{l.side === 'long' ? '▼ LONG' : '▲ SHORT'}</span>
                <span className="r">{fmtPrice(l.coin, l.price)}</span>
                <span className="r">
                  <b>{fmtUsd(l.usd)}</b>
                </span>
                <span className={`pin ${ov.pinned.includes(l.id) ? 'on' : ''}`}>{ov.pinned.includes(l.id) ? '★' : '☆'}</span>
              </div>
            );
          })}
        </div>
      </div>
      )}
    </WindowFrame>
  );
}

function LiqBar({ label, long, short, note }: { label: string; long: number; short: number; note?: string }) {
  const tot = long + short;
  const lp = tot ? (long / tot) * 100 : 50;
  return (
    <div className="liqbar" title={`${label}: longs ${fmtUsd(long)} · shorts ${fmtUsd(short)}${note ? `\n${note}` : ''}`}>
      <div className="liqbar-top">
        <span className="muted">{label}</span>
        <span className="down">L {fmtUsd(long)}</span>
        <span className="up">S {fmtUsd(short)}</span>
      </div>
      <div className="liqbar-track">
        <div className="liqbar-long" style={{ width: `${lp}%` }} />
        <div className="liqbar-short" />
      </div>
      {note && <div className="liqbar-note">{note}</div>}
    </div>
  );
}

