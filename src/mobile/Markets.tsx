import { IconSearch } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CHANGE_TF_LABEL, changePct, ensureChanges, keepVolumesFresh, useChangesProgress, volumeOver, type ChangeTf } from '../lib/changes';
import { fmtPrice, fmtUsd } from '../lib/format';
import { useNow } from '../lib/hooks';
import { market } from '../lib/market';
import { marketCap, useSupply } from '../lib/mcap';
import { NOT_MOVERS, topMovers } from '../lib/movers';
import { useStore } from '../lib/store';
import { meta, moveMyCoin, useAllCoins, useMyCoins, type Coin } from '../lib/symbols';
import { useHoldReorder } from './reorder';
import { Chips, CoinSheet, Pct, Star, tap, TfChips } from './shared';

type List = 'watch' | 'gainers' | 'losers' | 'volume' | 'top';
const LISTS: { id: List; label: string }[] = [
  { id: 'watch', label: 'Watchlist' },
  { id: 'gainers', label: 'Gainers' },
  { id: 'losers', label: 'Losers' },
  { id: 'volume', label: 'Volume' },
  { id: 'top', label: 'Top coins' },
];
const ROWS = 30;

export function Markets({ onOpen }: { onOpen: (c: Coin) => void }) {
  const [list, setList] = useState<List>(() => (localStorage.getItem('term.m.list') as List) || 'gainers');
  const [tf, setTf] = useState<ChangeTf>(() => (localStorage.getItem('term.m.tf') as ChangeTf) || '24h');
  const [searching, setSearching] = useState(false);
  const tickers = useStore(market, (s) => s.tickers);
  const myCoins = useMyCoins();
  const crypto = useAllCoins();
  const supply = useSupply();
  const progress = useChangesProgress();
  const now = useNow(5000); // re-rank every 5s, not every tick, so rows don't jump under your thumb
  // the watchlist is in your own order: hold a coin and drag it where you want it
  const listEl = useRef<HTMLDivElement>(null);
  const justDragged = useHoldReorder(listEl, list === 'watch', moveMyCoin);

  useEffect(() => localStorage.setItem('term.m.list', list), [list]);
  useEffect(() => localStorage.setItem('term.m.tf', tf), [tf]);
  useEffect(() => {
    if (tf !== '24h') ensureChanges();
  }, [tf]);
  useEffect(() => keepVolumesFresh(tf, list === 'volume' ? 60_000 : 5 * 60_000), [tf, list]);

  const pctOf = (c: Coin) => changePct(c, tf, tickers[c]);
  const volOf = (c: Coin) => volumeOver(c, tf, tickers[c]);

  const coins = useMemo<Coin[]>(() => {
    const t = market.get().tickers;
    const pct = (c: Coin) => changePct(c, tf, t[c]);
    if (list === 'watch') return myCoins;
    if (list === 'gainers' || list === 'losers') return topMovers(list, t, crypto, supply, ROWS, [], pct);
    if (list === 'top') return topMovers('mcap', t, crypto, supply, ROWS);
    const vol = (c: Coin) => volumeOver(c, tf, t[c])?.usd ?? 0;
    return crypto
      .filter((c) => t[c] && !NOT_MOVERS.has(c) && vol(c) > 0)
      .sort((a, b) => vol(b) - vol(a))
      .slice(0, ROWS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, tf, now, crypto.length, myCoins.join(','), Object.keys(supply).length > 0, Object.keys(tickers).length > 0, progress.version]);

  const loadingTf = tf !== '24h' && list !== 'top' && list !== 'watch' && (progress.loading || progress.loaded === 0);
  const tfName = CHANGE_TF_LABEL[tf];

  return (
    <div className="m-page">
      <header className="m-head">
        <div className="m-brand">
          <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" width={28} height={28} />
          CRAMMER
        </div>
        <button
          className="m-search-btn"
          onClick={() => {
            tap();
            setSearching(true);
          }}
        >
          <IconSearch size={16} stroke={2} /> Search any coin
        </button>
      </header>
      <Chips options={LISTS} value={list} onChange={setList} />
      <TfChips tf={tf} onChange={setTf} />

      <div ref={listEl} className={`m-list ${list === 'watch' ? 'can-reorder' : ''}`}>
        {coins.length === 0 && (
          <div className="m-empty">
            {list === 'watch'
              ? 'Your watchlist is empty — tap the star on any coin to add it.'
              : loadingTf
                ? `Loading ${tfName} data for every coin… ${progress.loaded}/${progress.total || '…'}`
                : Object.keys(tickers).length === 0
                  ? 'Connecting to the market…'
                  : `Nothing to show for ${tfName} right now.`}
          </div>
        )}
        {coins.map((c, i) => {
          const t = tickers[c];
          const name = meta(c).name;
          const vol = list === 'volume' ? volOf(c) : null;
          const mc = marketCap(supply, c, t?.last);
          const sub = vol ? `${fmtUsd(vol.usd)} traded` : name !== c ? name : mc != null ? `MC ${fmtUsd(mc)}` : `Vol ${fmtUsd(t?.quoteVol24)}`;
          return (
            <button
              key={c}
              data-key={list === 'watch' ? c : undefined}
              className="m-row"
              onClick={() => {
                if (justDragged()) return;
                tap();
                onOpen(c);
              }}
            >
              {list === 'watch' ? <Star coin={c} /> : <span className="m-rank">{i + 1}</span>}
              <span className="m-row-main">
                <b>{c}</b>
                <small>{sub}</small>
              </span>
              <span key={t?.ts} className={`m-row-px ${t?.tick === 1 ? 'tick-up' : t?.tick === -1 ? 'tick-down' : ''}`}>
                {fmtPrice(c, t?.last)}
              </span>
              <Pct v={pctOf(c)} />
            </button>
          );
        })}
        {list === 'watch' && coins.length > 1 && <div className="m-empty small">Hold a coin and drag it up or down to change the order.</div>}
        {coins.length > 0 && loadingTf && (
          <div className="m-empty small">
            loading {tfName} data {progress.loaded}/{progress.total}
          </div>
        )}
      </div>

      {searching && (
        <CoinSheet
          onPick={(c) => {
            setSearching(false);
            onOpen(c);
          }}
          onClose={() => setSearching(false)}
        />
      )}
    </div>
  );
}
