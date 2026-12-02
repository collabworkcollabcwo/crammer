import { useEffect, useState } from 'react';
import { cachedAbout, getAbout, type About } from '../lib/about';
import { fmtCoinPrice, fmtPct, fmtUsd } from '../lib/format';
import { market, useTicker } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { createStore, useStore } from '../lib/store';
import { pctColor } from '../lib/treemap';
import { addMyCoin, ASSET_LABEL, meta, plainName, removeMyCoin, useMyCoins, type Coin } from '../lib/symbols';
import { retargetChart, showChart } from '../windows/workspace';

const VENUE: Record<string, string> = { binance: 'Binance', bybit: 'Bybit', hyperliquid: 'Hyperliquid', spot: 'Binance spot', synthetic: 'calculated' };

/** "Open card" from the right-click menu: the heatmap (window id, or 'fullmap') that should show it */
export const cardRequest = createStore<{ target: string | null; coin: Coin | null; n: number }>({ target: null, coin: null, n: 0 });
export const requestCard = (target: string, coin: Coin) => cardRequest.set((s) => ({ target, coin, n: s.n + 1 }));

/**
 * A stock / index / commodity / coin, inside the heatmap window: its square, big, in its colour, and next
 * to it what the company / index / coin is. Back returns to the map.
 */
export function AssetDetail({ coin, onBack, pct, tfLabel }: { coin: Coin; onBack: () => void; pct?: number | null; tfLabel?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onBack();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onBack]);
  return <Card key={coin} coin={coin} onBack={onBack} pct={pct} tfLabel={tfLabel} />;
}

function Card({ coin, onBack, pct, tfLabel }: { coin: Coin; onBack: () => void; pct?: number | null; tfLabel?: string }) {
  const m = meta(coin);
  const t = useTicker(coin);
  const funding = useStore(market, (s) => s.funding[coin]);
  const mc = marketCap(useSupply(), coin, t?.last);
  const mine = useMyCoins().includes(coin);
  const [about, setAbout] = useState<About | null | undefined>(() => cachedAbout(coin));
  // the chart follows the card: clicking a stock puts it on the chart right away
  useEffect(() => {
    retargetChart(coin);
  }, [coin]);
  useEffect(() => {
    let live = true;
    getAbout(coin).then((a) => live && setAbout(a));
    return () => {
      live = false;
    };
  }, [coin]);

  const chg = t?.chgPct ?? 0;
  // the company's logo for a stock, the coin's own logo for crypto — never a random article photo
  const logo = m.asset === 'stock' ? `https://financialmodelingprep.com/image-stock/${plainName(coin)}.png` : m.asset === 'crypto' ? about?.image : undefined;
  // the colour follows the map's timeframe when one was given
  const shown = pct ?? chg;
  const kind = m.asset === 'crypto' ? 'Crypto' : ASSET_LABEL[m.asset];
  const open = (newWindow: boolean) => showChart(coin, undefined, newWindow);

  return (
    <div className="ad">
      {/* the square, big */}
      <div className="card-tile" style={{ background: t ? pctColor(shown, 8) : '#262c35' }} onClick={() => open(false)} title="Bring its chart to the front">
        <div className="card-tile-top">
          {logo && <img src={logo} alt="" onError={(e) => (e.currentTarget.style.display = 'none')} />}
          <span className="card-kind">{kind}</span>
        </div>
        <b className="card-sym">{plainName(coin)}</b>
        <span className="card-name">{m.name !== coin ? m.name : ''}</span>
        <span className="card-px">{fmtCoinPrice(coin, t?.last)}</span>
        <span className="card-chg">
          {pct != null && tfLabel && tfLabel !== '24H' ? `${fmtPct(pct)} ${tfLabel} · ` : ''}
          {fmtPct(chg)} 24h
        </span>
      </div>

      {/* beside it: what it is */}
      <div className="ad-side">
        <div className="ad-bar">
          <button className="card-btn back" onClick={onBack}>
            ← Back to map
          </button>
          <span className="ad-title">
            <b>{m.name !== coin ? m.name : plainName(coin)}</b> <i className="asset-tag">{kind}</i>
          </span>
        </div>

      <div className="card-stats">
        <div>
          <label>24h high</label>
          <b>{fmtCoinPrice(coin, t?.high24)}</b>
        </div>
        <div>
          <label>24h low</label>
          <b>{fmtCoinPrice(coin, t?.low24)}</b>
        </div>
        <div>
          <label>24h volume</label>
          <b>{fmtUsd(t?.quoteVol24)}</b>
        </div>
        <div>
          <label>{mc != null ? 'Market cap' : `Funding${funding ? ` / ${funding.hours}h` : ''}`}</label>
          <b>{mc != null ? fmtUsd(mc) : funding ? `${(funding.rate * 100).toFixed(4)}%` : '—'}</b>
        </div>
      </div>

      {/* what it is */}
      <div className="card-about">
        {about === undefined && <div className="muted">Looking it up…</div>}
        {about === null && <div className="muted">No summary found for {plainName(coin)}.</div>}
        {about && (
          <>
            {about.short && <div className="card-short">{about.short}</div>}
            <p>{about.text}</p>
            {about.facts?.map((f) => (
              <div key={f.k} className="about-fact">
                <span>{f.k}</span>
                {f.href ? (
                  <a href={f.href} target="_blank" rel="noreferrer">
                    {f.v}
                  </a>
                ) : (
                  <b>{f.v}</b>
                )}
              </div>
            ))}
            {about.source !== 'Crammer' && (
              <a className="card-more" href={about.url} target="_blank" rel="noreferrer">
                Read more on {about.source} ↗
              </a>
            )}
          </>
        )}
        {m.asset !== 'crypto' && (
          <div className="card-venue">
            Traded here as a {VENUE[m.src]} perpetual that follows the {m.asset === 'index' ? 'index' : m.asset === 'commodity' ? 'commodity price' : 'share price'}, 24/7 — outside market hours it can drift from the real price.
          </div>
        )}
      </div>

      <div className="card-actions">
        <button className="card-btn" onClick={() => open(true)}>
          New chart window
        </button>
        <button className="card-btn" onClick={() => (mine ? removeMyCoin(coin) : addMyCoin(coin))}>
          {mine ? 'Remove from my list' : 'Add to my list'}
        </button>
      </div>
      </div>
    </div>
  );
}
