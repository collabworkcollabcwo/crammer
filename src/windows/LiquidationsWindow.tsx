import { IconStar, IconStarFilled } from '@tabler/icons-react';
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
const CONN_NAME = { binance: 'Binance', bybit: 'Bybit', okx: 'OKX' } as const;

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

  const toolbar = (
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
          title="Draw every big liquidation on the charts, as a line at its price. To draw just one, click its row."
          onClick={() => liqOverlay.set({ showAll: !ov.showAll })}
        >
          <i className={`sw-dot ${ov.showAll ? 'on' : ''}`} /> On chart
        </button>
      </div>
    </>
  );

  return (
    <WindowFrame win={win} focused={focused} code="LIQ" title="Liquidations" toolbar={toolbar} dragAnywhere closeToBar>
      <div className="liq">
        <div className="liq-totals">
          <LiqBar label="1h" long={h1.long} short={h1.short} note={coverageNote(since, 3_600_000, now)} />
          <LiqBar label="24h" long={h24.long} short={h24.short} note={coverageNote(since, 86_400_000, now)} />
          <div className="liq-conn">
            {(['binance', 'bybit', 'okx'] as const).map((k) => (
              <span key={k} className={conn[k] ? 'ok' : 'off'} title={conn[k] ? `${CONN_NAME[k]}: connected, liquidations arrive live` : `${CONN_NAME[k]}: reconnecting…`}>
                <i /> {CONN_NAME[k]}
              </span>
            ))}
          </div>
        </div>
        <div className="liq-calc">
          <span className="muted" title="Which liquidations are drawn on the charts while On chart is switched on.">
            Chart lines
          </span>
          <div className="seg">
            {LIQ_LINE_SIZES.map((m) => (
              <button key={m} className={ov.minUsd === m ? 'on' : ''} onClick={() => liqOverlay.set({ minUsd: m })} title={`Only liquidations of ${fmtUsd(m, 0)} or more`}>
                ≥ {fmtUsd(m, 0)}
              </button>
            ))}
          </div>
          <span className="muted liq-how">Click a row to mark that one on the chart</span>
          {ov.pinned.length > 0 && (
            <button className="link-btn small" onClick={() => liqOverlay.set({ pinned: [] })} title="Remove every individually picked line">
              Clear {ov.pinned.length} marked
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
            <span className="pin-head" title="Marked rows are drawn on the chart">
              <IconStarFilled size={10} />
            </span>
          </div>
          {tape.length === 0 && (
            <div className={`empty ${liqs.some((l) => !coin || l.coin === coin) ? '' : 'loading'}`}>
              {(() => {
                const pool = liqs.filter((l) => !coin || l.coin === coin);
                if (!pool.length) return <>Listening for {coin ? `${coin} ` : ''}liquidations — they appear here the moment they happen.</>;
                const biggest = pool.reduce((a, b) => (b.usd > a.usd ? b : a));
                return (
                  <>
                    No {coin ? `${coin} ` : ''}liquidation of {fmtUsd(minUsd, 0)} or more in the last 24 hours. The biggest was {fmtUsd(biggest.usd)}, out of {pool.length}.
                    <div className="empty-actions">
                      <button className="link-btn" onClick={() => setMinUsd(0)}>
                        Show all sizes
                      </button>
                    </div>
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
                <span className={`pin ${ov.pinned.includes(l.id) ? 'on' : ''}`}>{ov.pinned.includes(l.id) ? <IconStarFilled size={11} /> : <IconStar size={11} stroke={1.8} />}</span>
              </div>
            );
          })}
        </div>
      </div>
    </WindowFrame>
  );
}

function LiqBar({ label, long, short, note }: { label: string; long: number; short: number; note?: string }) {
  const tot = long + short;
  const lp = tot ? (long / tot) * 100 : 50;
  return (
    <div className="liqbar" title={`${label}: longs ${fmtUsd(long)} · shorts ${fmtUsd(short)}${note ? `\n${note}` : ''}`}>
      <div className="liqbar-top">
        <span className="liqbar-k">{label}</span>
        <span className="down">
          <i>Longs</i> {fmtUsd(long)}
        </span>
        <span className="up">
          <i>Shorts</i> {fmtUsd(short)}
        </span>
      </div>
      <div className="liqbar-track">
        <div className="liqbar-long" style={{ width: `${lp}%` }} />
        <div className="liqbar-short" />
      </div>
      {note && <div className="liqbar-note">{note}</div>}
    </div>
  );
}

