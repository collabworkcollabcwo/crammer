import { useEffect, useRef, useState, type ReactElement } from 'react';
import { fmtPct, fmtPrice } from '../lib/format';
import { startMarket, useTicker } from '../lib/market';
import { startSynthetic } from '../lib/synthetic';
import type { Coin } from '../lib/symbols';
import { Markets } from './Markets';
import { MBoard } from './MBoard';
import { MChart } from './MChart';
import { MLiqs } from './MLiqs';
import { MMap } from './MMap';
import './mobile.css';
import { pushBack } from './back';
import { tap } from './shared';

startMarket();
startSynthetic();

type Tab = 'markets' | 'chart' | 'map' | 'liqs' | 'board';

const ICON: Record<Tab, ReactElement> = {
  markets: <path d="M4 6h16M4 12h16M4 18h10" />,
  chart: <path d="M4 19V5M4 19h16M8 15l3-4 3 2 5-7" />,
  map: (
    <>
      <rect x="3" y="3" width="10" height="11" rx="1.5" />
      <rect x="15" y="3" width="6" height="6" rx="1.5" />
      <rect x="15" y="11" width="6" height="10" rx="1.5" />
      <rect x="3" y="16" width="10" height="5" rx="1.5" />
    </>
  ),
  liqs: <path d="M12 3c3 4 6 7 6 11a6 6 0 0 1-12 0c0-4 3-7 6-11z" />,
  board: (
    <>
      <rect x="3" y="3" width="8" height="8" rx="2" />
      <rect x="13" y="3" width="8" height="8" rx="2" />
      <rect x="3" y="13" width="8" height="8" rx="2" />
      <rect x="13" y="13" width="8" height="8" rx="2" />
    </>
  ),
};
const TABS: { id: Tab; label: string }[] = [
  { id: 'markets', label: 'Markets' },
  { id: 'chart', label: 'Chart' },
  { id: 'map', label: 'Heatmap' },
  { id: 'liqs', label: 'Liqs' },
  { id: 'board', label: 'Board' },
];

/** The phone version: one screen at a time, thumb-sized controls, tabs along the bottom. */
export default function MobileApp() {
  const [tab, setTab] = useState<Tab>(() => {
    const saved = localStorage.getItem('term.m.tab') as Tab | null;
    return saved && TABS.some((t) => t.id === saved) ? saved : 'markets';
  });
  const [coin, setCoin] = useState<Coin>(() => localStorage.getItem('term.m.coin') || 'BTC');
  const t = useTicker(coin);

  useEffect(() => localStorage.setItem('term.m.tab', tab), [tab]);

  // the back button goes to the previous tab (and from any tab back to Markets) before it leaves the app
  const shown = useRef<Tab | null>(null);
  const goingBack = useRef(false);
  useEffect(() => {
    const prev = shown.current;
    shown.current = tab;
    if (goingBack.current) {
      goingBack.current = false;
      return;
    }
    const to = prev ?? (tab !== 'markets' ? 'markets' : null);
    if (!to || to === tab) return;
    pushBack(() => {
      goingBack.current = true;
      setTab(to);
    });
  }, [tab]);
  useEffect(() => localStorage.setItem('term.m.coin', coin), [coin]);
  useEffect(() => {
    document.title = t ? `${t.chgPct >= 0 ? '▲' : '▼'} ${fmtPrice(coin, t.last)} ${coin} ${fmtPct(t.chgPct)}` : 'Crammer';
  }, [t, coin]);

  const open = (c: Coin) => {
    setCoin(c);
    setTab('chart');
  };

  return (
    <div className="m-app">
      <main className="m-screen">
        {tab === 'markets' && <Markets onOpen={open} />}
        {tab === 'chart' && <MChart coin={coin} onCoin={setCoin} />}
        {tab === 'map' && <MMap onOpen={open} />}
        {tab === 'liqs' && <MLiqs onOpen={open} />}
        {tab === 'board' && <MBoard onOpen={open} />}
      </main>
      <nav className="m-tabs">
        {TABS.map((x) => (
          <button
            key={x.id}
            className={tab === x.id ? 'on' : ''}
            onClick={() => {
              tap();
              setTab(x.id);
            }}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {ICON[x.id]}
            </svg>
            <span>{x.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
