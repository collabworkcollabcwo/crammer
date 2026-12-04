import { useMemo, useState } from 'react';
import { fetchKlines } from '../lib/binance';
import { fmtDateTime, fmtPct, fmtPrice, fmtUsd } from '../lib/format';
import { usePoll } from '../lib/hooks';
import { market } from '../lib/market';
import { useStore } from '../lib/store';
import { INTERVAL_LABEL, meta, useMyCoins, type Coin, type Interval } from '../lib/symbols';
import { LOOKBACK, LOOKBACK_LABEL, VERDICT_INFO, verdictText, verdictTone, volumeStats, type Verdict, type VolStat } from '../lib/volume';
import { WindowFrame } from './WindowFrame';
import { setWinProps, showChart, type Win } from './workspace';

const TFS: Interval[] = ['15m', '1h', '4h', '1d'];
const GAUGE_MAX = 3;
const HISTORY = 24;

export function VolumeWindow({ win, focused }: { win: Win; focused: boolean }) {
  const [tf, setTf] = useState<Interval>('1h');
  const only = win.props.coin as Coin | undefined;
  const myCoins = useMyCoins();
  const coins = only ? [only] : myCoins;
  const list = only && !myCoins.includes(only) ? [...myCoins, only] : myCoins;

  const { data, error } = usePoll(
    async () => {
      const [bars, daily] = await Promise.all([
        Promise.all(list.map((c) => fetchKlines(meta(c).binance, tf, LOOKBACK[tf] + HISTORY + 2))),
        Promise.all(list.map((c) => fetchKlines(meta(c).binance, '1d', 31))),
      ]);
      return { bars, daily, list };
    },
    15_000,
    [tf, list.join(',')],
  );

  const cards = useMemo(() => {
    if (!data) return null;
    return data.list.map((coin, i) => {
      const stats = volumeStats(data.bars[i], tf);
      const d = data.daily[i];
      const prior = d.slice(0, -1);
      const avgDaily = prior.reduce((a, c) => a + c.quoteVolume, 0) / Math.max(1, prior.length);
      return { coin, stats: stats.slice(-HISTORY), avgDaily };
    });
  }, [data, tf]);

  const toolbar = (
    <>
      <div className="seg">
        <button className={!only ? 'on' : ''} onClick={() => setWinProps(win.id, { coin: undefined })}>
          ALL
        </button>
        {myCoins.map((c) => (
          <button key={c} className={only === c ? 'on' : ''} onClick={() => setWinProps(win.id, { coin: c })}>
            {c}
          </button>
        ))}
      </div>
      <div className="seg">
        {TFS.map((t) => (
          <button key={t} className={t === tf ? 'on' : ''} onClick={() => setTf(t)}>
            {INTERVAL_LABEL[t]}
          </button>
        ))}
      </div>
    </>
  );

  return (
    <WindowFrame win={win} focused={focused} code="VOL" title="Volume benchmark" toolbar={toolbar} closeToBar>
      <div className="vb">
        {error && !cards && <div className="empty err">Couldn’t load volume just now — trying again in a few seconds.</div>}
        {!cards && !error && <div className="empty loading">Loading volume…</div>}
        {cards && (
          <div className="vb-cards">
            {cards
              .filter((c) => coins.includes(c.coin))
              .map((c) => (
                <VolCard key={c.coin} coin={c.coin} tf={tf} stats={c.stats} avgDaily={c.avgDaily} />
              ))}
          </div>
        )}
        <div className="vb-rules">
          {(Object.keys(VERDICT_INFO) as Verdict[]).map((v) => (
            <span key={v} className={`badge tone-${VERDICT_INFO[v].tone === 'good' ? 'neutral' : verdictTone({ verdict: v, movePct: 0 })}`} title={VERDICT_INFO[v].help}>
              {VERDICT_INFO[v].label}
            </span>
          ))}
          <span className="muted">
            RVOL = bar volume ÷ average bar ({LOOKBACK_LABEL[tf]}). Confirmed volume is shown in the move's color (<span className="up">▲ buyers</span> /{' '}
            <span className="down">▼ sellers</span>), warnings in amber, thin volume in grey. Hover a badge for the rule.
          </span>
        </div>
      </div>
    </WindowFrame>
  );
}

function VolCard({ coin, tf, stats, avgDaily }: { coin: Coin; tf: Interval; stats: VolStat[]; avgDaily: number }) {
  const t = useStore(market, (s) => s.tickers[coin]);
  const cur = stats[stats.length - 1];
  const prev = stats[stats.length - 2];
  if (!cur) return null;
  const vi = VERDICT_INFO[cur.verdict];
  const pos = (v: number) => `${(Math.min(v, GAUGE_MAX) / GAUGE_MAX) * 100}%`;
  const daily = t ? t.quoteVol24 / avgDaily : null;
  const counts = stats.reduce<Record<string, number>>((a, s) => ((a[VERDICT_INFO[s.verdict].tone] = (a[VERDICT_INFO[s.verdict].tone] ?? 0) + 1), a), {});
  const maxR = Math.max(GAUGE_MAX, ...stats.map((s) => s.rvol));

  return (
    <div className="vb-card">
      <div className="vb-head">
        <b className="clickable" data-coin={coin} onClick={(e) => showChart(coin, undefined, e.shiftKey)} title="Show on the chart (shift-click: new window)">
          {coin}
        </b>
        <span className={t && t.chgPct >= 0 ? 'up' : 'down'}>{fmtPrice(coin, t?.last)}</span>
        <span className={t && t.chgPct >= 0 ? 'up' : 'down'}>
          {t && t.chgPct >= 0 ? '▲' : '▼'} {fmtPct(t?.chgPct)}
        </span>
        <span className={`badge tone-${verdictTone(cur)} big`} title={vi.help}>
          {verdictText(cur)}
        </span>
      </div>

      <div className="vb-section-label">
        Current {INTERVAL_LABEL[tf]} bar {cur.partial && <i className="muted">(live, projected to full bar)</i>}
      </div>
      <div className="gauge" title="RVOL — this bar's volume vs the average bar">
        <div className="gz z-thin" style={{ left: 0, width: pos(0.7) }}>
          THIN
        </div>
        <div className="gz z-normal" style={{ left: pos(0.7), width: `calc(${pos(1.3)} - ${pos(0.7)})` }}>
          NORMAL
        </div>
        <div className="gz z-good" style={{ left: pos(1.3), width: `calc(${pos(2)} - ${pos(1.3)})` }}>
          GOOD
        </div>
        <div className="gz z-heavy" style={{ left: pos(2), right: 0 }}>
          HEAVY
        </div>
        {prev && <div className="gauge-mark prev" style={{ left: pos(prev.rvol) }} title={`Previous bar ${prev.rvol.toFixed(2)}×`} />}
        <div className="gauge-mark" style={{ left: pos(cur.rvol) }}>
          <span>{cur.rvol.toFixed(2)}×</span>
        </div>
      </div>

      <div className="vb-stats">
        <div>
          <label>Volume</label>
          <b>{fmtUsd(cur.quoteVolume)}</b>
          <small>avg {fmtUsd(cur.avgQuoteVolume)}</small>
        </div>
        <div>
          <label>Price move</label>
          <b className={cur.movePct >= 0 ? 'up' : 'down'}>{fmtPct(cur.movePct)}</b>
        </div>
        <div>
          <label>24h vs 30d avg</label>
          <b>{daily ? `${daily.toFixed(2)}×` : '—'}</b>
          <small>{fmtUsd(t?.quoteVol24)}</small>
        </div>
      </div>

      {Number.isFinite(cur.takerBuyPct) ? (
        <div className="flow" title="Aggressive (taker) buy vs sell volume in this bar">
          <div className="flow-buy" style={{ width: `${cur.takerBuyPct}%` }}>
            Buy {cur.takerBuyPct.toFixed(0)}%
          </div>
          <div className="flow-sell">Sell {(100 - cur.takerBuyPct).toFixed(0)}%</div>
        </div>
      ) : (
        <div className="flow muted small" title="This exchange doesn't report aggressive buy vs sell volume">
          Buy / sell split not reported for this market
        </div>
      )}

      <div className="vb-counts">
        <span className="vb-section-label">Last {stats.length} bars</span>
        <b className="bright">{counts.good ?? 0} confirmed</b>
        <span className="tone-warn">{counts.warn ?? 0} warning</span>
        <span className="tone-thin">{counts.bad ?? 0} thin</span>
      </div>
      <div className="spark">
        <div className="spark-base" style={{ bottom: `${(1 / maxR) * 100}%` }} title="1.0× = average" />
        {stats.map((s) => (
          <div
            key={s.time}
            className={`spark-bar tone-bg-${verdictTone(s)} ${s.partial ? 'partial' : ''}`}
            style={{ height: `${Math.max(3, (s.rvol / maxR) * 100)}%` }}
            title={`${fmtDateTime(s.time)} · ${s.rvol.toFixed(2)}× · ${VERDICT_INFO[s.verdict].label} · ${fmtPct(s.movePct)}`}
          />
        ))}
      </div>
      <div className="vb-help muted">{vi.help}</div>
    </div>
  );
}
