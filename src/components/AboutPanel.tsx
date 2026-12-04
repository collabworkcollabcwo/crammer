import { IconX } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { cachedAbout, getAbout, type About } from '../lib/about';
import { fmtCoinPrice, fmtPct, fmtUsd } from '../lib/format';
import { market, useTicker } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { useStore } from '../lib/store';
import { ASSET_LABEL, meta, pairParts, plainName, type Coin } from '../lib/symbols';

const VENUE: Record<string, string> = { binance: 'Binance perpetual', bybit: 'Bybit perpetual', hyperliquid: 'Hyperliquid perpetual' };

/** Side panel next to the chart: what this is (company / index / commodity / coin) and its key numbers. */
export function AboutPanel({ coin, onClose }: { coin: Coin; onClose: () => void }) {
  const base = pairParts(coin)?.[0] ?? coin;
  const m = meta(base);
  const [about, setAbout] = useState<About | null | undefined>(() => cachedAbout(base));
  const t = useTicker(base);
  const funding = useStore(market, (s) => s.funding[base]);
  const mc = marketCap(useSupply(), base, t?.last);

  useEffect(() => {
    let live = true;
    setAbout(cachedAbout(base));
    getAbout(base).then((a) => live && setAbout(a));
    return () => {
      live = false;
    };
  }, [base]);

  const kind = m.asset === 'crypto' ? 'Crypto' : ASSET_LABEL[m.asset];
  const tracks =
    m.asset === 'crypto'
      ? `${VENUE[m.src]}`
      : `${VENUE[m.src]} that follows the ${m.asset === 'index' ? 'index' : m.asset === 'commodity' ? 'commodity price' : 'share price'}; it trades 24/7, so outside market hours it can drift from the real price`;

  return (
    <aside className="about" onPointerDown={(e) => e.stopPropagation()}>
      <div className="about-head">
        {(m.asset === 'stock' || (m.asset === 'crypto' && about?.image)) && (
          <img src={m.asset === 'stock' ? `https://financialmodelingprep.com/image-stock/${plainName(base)}.png` : about!.image} alt="" onError={(e) => (e.currentTarget.style.display = 'none')} />
        )}
        <div className="about-title">
          <b>{m.name !== base ? m.name : plainName(base)}</b>
          <span>
            <i className="asset-tag">{kind}</i>
            {plainName(base)}
          </span>
        </div>
        <button className="about-x" onClick={onClose} aria-label="Close">
          <IconX size={14} stroke={1.75} />
        </button>
      </div>

      <div className="about-stats">
        <div>
          <label>Price</label>
          <b>{fmtCoinPrice(base, t?.last)}</b>
        </div>
        <div>
          <label>24h</label>
          <b className={(t?.chgPct ?? 0) >= 0 ? 'up' : 'down'}>{fmtPct(t?.chgPct)}</b>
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

      <div className="about-body">
        {about === undefined && <div className="muted">Looking it up…</div>}
        {about === null && (
          <div className="muted">
            No summary found for {plainName(base)}.{' '}
            <a href={`https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(m.name)}`} target="_blank" rel="noreferrer">
              Search Wikipedia ↗
            </a>
          </div>
        )}
        {about && (
          <>
            {about.short && <div className="about-short">{about.short}</div>}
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
              <a className="about-more" href={about.url} target="_blank" rel="noreferrer">
                Read more on {about.source} ↗
              </a>
            )}
          </>
        )}
        <div className="about-venue">
          <span>Traded here as</span> {tracks}.
        </div>
      </div>
    </aside>
  );
}
