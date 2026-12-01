import { useEffect, useRef, useState, type ReactElement } from 'react';
import { CoinSearch } from './components/CoinSearch';
import { CommandBar } from './components/CommandBar';
import { ContextMenu, openMenu, Toast } from './components/ContextMenu';
import { getPriceSource, onPriceSource, setPriceSource } from './lib/binance';
import { ensureChanges } from './lib/changes';
import { startSynthetic } from './lib/synthetic';
import { arrow, dirClass, fmtPct, fmtPrice, fmtUsd } from './lib/format';
import { useNow } from './lib/hooks';
import { liqTotals, market, startMarket, useTicker } from './lib/market';
import { marketCap, useSupply } from './lib/mcap';
import { orderStore, useReorder } from './lib/reorder';
import { useStore } from './lib/store';
import { addMyCoin, removeMyCoin, useMyCoins, type Coin } from './lib/symbols';
import { ChartWindow } from './windows/ChartWindow';
import { execute } from './windows/commands';
import { buildMenu, doRedo, doUndo, handleShortcut } from './windows/menu';
import { focusWindow, history, KIND_LABEL } from './windows/workspace';
import { fullMap, FullScreenMap, HeatmapWindow, toggleFullMap } from './windows/HeatmapWindow';
import { HelpWindow } from './windows/HelpWindow';
import { HyperliquidWindow } from './windows/HyperliquidWindow';
import { LiquidationsWindow } from './windows/LiquidationsWindow';
import { VolumeWindow } from './windows/VolumeWindow';
import { WatchlistWindow } from './windows/WatchlistWindow';
import { restoreWorkspace, showChart, setArea, workspace, type Win, type WinKind } from './windows/workspace';

startMarket();
startSynthetic();
// short-window history for every coin loads up front, so the heatmap's 5m / 15m / 1H / 4H are there the moment they're clicked
ensureChanges();

const RENDER: Record<WinKind, (p: { win: Win; focused: boolean }) => ReactElement> = {
  chart: ChartWindow,
  heatmap: HeatmapWindow,
  liq: LiquidationsWindow,
  vol: VolumeWindow,
  watch: WatchlistWindow,
  hl: HyperliquidWindow,
  help: HelpWindow,
};

function TickerStrip() {
  const tickers = useStore(market, (s) => s.tickers);
  const myCoins = useMyCoins();
  const [adding, setAdding] = useState(false);
  const supply = useSupply();
  const compact = myCoins.length > 3;
  return (
    <div className="strip">
      {myCoins.map((coin) => {
        const t = tickers[coin];
        const d = dirClass(t?.chgPct);
        const mc = marketCap(supply, coin, t?.last);
        return (
          <div key={coin} data-coin={coin} className={`strip-item bg-${d} ${compact ? 'compact' : ''}`} onClick={(e) => showChart(coin, undefined, e.shiftKey)} title={`Show ${coin} on the chart (shift-click: new window)`}>
            <span className="strip-coin">{coin}</span>
            <span key={t?.ts} className={`strip-px ${t?.tick === 1 ? 'tick-up' : t?.tick === -1 ? 'tick-down' : ''}`}>
              {fmtPrice(coin, t?.last)}
            </span>
            <span className={`strip-chg ${d}`}>
              {arrow(t?.chgPct)} {fmtPct(t?.chgPct)}
            </span>
            {mc != null && (
              <span className="strip-mc" title="Market cap">
                MC {fmtUsd(mc)}
              </span>
            )}
            {myCoins.length > 1 && (
              <button
                className="strip-x"
                title={`Remove ${coin} from the bar`}
                onClick={(e) => {
                  e.stopPropagation();
                  removeMyCoin(coin);
                }}
              >
                ✕
              </button>
            )}
          </div>
        );
      })}
      <div className="strip-add-wrap">
        <button className={`strip-add ${adding ? 'on' : ''}`} onClick={() => setAdding((v) => !v)} title="Search and add a coin">
          ⌕ Add coin
        </button>
        {adding && (
          <CoinSearch
            className="strip-pop"
            active={myCoins}
            onPick={(c) => {
              addMyCoin(c);
              setAdding(false);
            }}
            onClose={() => setAdding(false)}
          />
        )}
      </div>
    </div>
  );
}

const LAUNCH: { label: string; cmd: string; title: string }[] = [
  { label: 'Chart', cmd: 'BTC G', title: 'BTC chart (or type ETH / SOL)' },
  { label: 'Heatmap', cmd: 'HM', title: 'Volume & liquidation heatmap' },
  { label: 'Volume', cmd: 'VOL', title: 'Good vs bad volume benchmark' },
  { label: 'Liqs', cmd: 'LIQ', title: 'Live liquidations' },
  { label: 'Watch', cmd: 'W', title: 'Watchlist' },
  { label: 'Hyperliquid', cmd: 'HL', title: 'Hyperliquid' },
  { label: 'Tile', cmd: 'TILE', title: 'Arrange windows in a grid' },
  { label: 'Reset', cmd: 'RESET', title: 'Default layout' },
  { label: '?', cmd: 'HELP', title: 'Help' },
];

/** Always-visible undo / redo for window changes (closing, moving, resizing, retargeting…). */
function UndoRedo() {
  const h = useStore(history, (s) => s);
  const mac = /Mac/.test(navigator.platform);
  return (
    <div className="undo-btns">
      <button disabled={!h.undo} onClick={doUndo} title={`Undo the last window change — brings back a closed window (${mac ? '⌘Z' : 'Ctrl+Z'})`}>
        ↶
      </button>
      <button disabled={!h.redo} onClick={doRedo} title={`Redo (${mac ? '⇧⌘Z' : 'Ctrl+Y'})`}>
        ↷
      </button>
    </div>
  );
}

/** A minimized window, as one of the top bar's categories: its name and something live from it. */
function DockChip({ win, dragging, onDown, swallowClick }: { win: Win; dragging: boolean; onDown: (e: React.PointerEvent) => void; swallowClick: (e: React.MouseEvent) => void }) {
  const coin = (win.props.coin ?? 'BTC') as Coin;
  const t = useTicker(coin);
  const last = useStore(market, (s) => (win.kind === 'liq' ? s.liqs[s.liqs.length - 1] : undefined));
  const name = win.kind === 'chart' ? `${coin} ${win.props.interval ?? ''}`.trim() : KIND_LABEL[win.kind];
  return (
    <button
      data-cmd={`win:${win.id}`}
      className={`launch-win ${dragging ? 'dragging' : ''}`}
      onPointerDown={onDown}
      onClickCapture={swallowClick}
      onClick={() => focusWindow(win.id)}
      title={`${KIND_LABEL[win.kind]} (minimized) — click it or its ✕ to put it back on the screen; drag to move it`}
    >
      {name}
      {win.kind === 'chart' && t && <small className={dirClass(t.chgPct)}>{fmtPct(t.chgPct)}</small>}
      {last && (
        <small className={last.side === 'long' ? 'down' : 'up'}>
          {last.coin} {fmtUsd(last.usd, 0)}
        </small>
      )}
      <i
        title="Put it back on the screen"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          focusWindow(win.id); // un-minimizes it, in its old place and size
        }}
      >
        ✕
      </i>
    </button>
  );
}

/** Flip the whole screen into one big heatmap — crypto, or every stock — and back. */
function FullMapButtons() {
  const mode = useStore(fullMap, (s) => s.mode);
  return (
    <div className="seg fullmap-btns">
      <button className={mode === 'crypto' ? 'on' : ''} onClick={() => toggleFullMap('crypto')} title="The whole screen as a crypto heatmap (click again or Esc to go back)">
        Crypto map
      </button>
      <button className={mode === 'stocks' ? 'on' : ''} onClick={() => toggleFullMap('stocks')} title="The whole screen as a heatmap of every stock, ETF, index and commodity (click again or Esc to go back)">
        Stock map
      </button>
    </div>
  );
}

/** Prices and charts from Binance futures (perpetual) or Binance spot. */
function PriceSourceSwitch() {
  const [src, setSrc] = useState(getPriceSource());
  useEffect(() => onPriceSource(() => setSrc(getPriceSource())), []);
  return (
    <div className="seg src-switch" title="Where prices and charts come from. SPOT matches Binance's spot page; FUTURES is the perpetual contract (a few dollars apart on BTC).">
      <button className={src === 'futures' ? 'on' : ''} onClick={() => setPriceSource('futures')}>
        FUTURES
      </button>
      <button className={src === 'spot' ? 'on' : ''} onClick={() => setPriceSource('spot')}>
        SPOT
      </button>
    </div>
  );
}

const launchOrder = orderStore(
  'term.launch.v1',
  LAUNCH.map((b) => b.cmd),
  (id) => id.startsWith('win:'), // minimized windows keep their spot
);

/**
 * The categories: the window buttons, and every window that was dragged up onto the top bar (or
 * minimized). All of them can be dragged sideways to another spot.
 */
function Launch() {
  const { order, dragging, box, onDown, swallowClick } = useReorder(launchOrder, 'cmd');
  const wins = useStore(workspace, (s) => s.wins);
  const mins = wins.filter((w) => w.min);
  const key = mins.map((w) => w.id).join();
  // a newly minimized window joins the end of the row; windows that were closed leave the saved order
  useEffect(() => {
    const cur = launchOrder.get().order;
    if (!workspace.get().wins.length) return; // not loaded yet (or nothing open): keep the saved spots
    const ids = new Set(workspace.get().wins.map((w) => `win:${w.id}`));
    const next = [...cur.filter((id) => !id.startsWith('win:') || ids.has(id))];
    for (const w of workspace.get().wins) if (w.min && !next.includes(`win:${w.id}`)) next.push(`win:${w.id}`);
    if (next.join() !== cur.join()) launchOrder.set({ order: next });
  }, [key, wins.length]);
  return (
    <nav className="launch" ref={box}>
      {order.map((cmd) => {
        if (cmd.startsWith('win:')) {
          const w = mins.find((x) => `win:${x.id}` === cmd);
          return w ? <DockChip key={cmd} win={w} dragging={dragging === cmd} onDown={onDown(cmd)} swallowClick={swallowClick} /> : null;
        }
        const b = LAUNCH.find((x) => x.cmd === cmd)!;
        return (
          <button
            key={cmd}
            data-cmd={cmd}
            className={dragging === cmd ? 'dragging' : ''}
            onPointerDown={onDown(cmd)}
            onClickCapture={swallowClick}
            onClick={() => execute(b.cmd)}
            title={`${b.title}  —  ${b.cmd}\nDrag to move it`}
          >
            {b.label}
          </button>
        );
      })}
      <span className="dock-hint">Drop here — it becomes a button</span>
    </nav>
  );
}

type Section = 'strip' | 'liq' | 'undo' | 'src' | 'maps' | 'launch';
const sectionOrder = orderStore('term.topbar.v1', ['strip', 'liq', 'undo', 'src', 'maps', 'launch'] satisfies Section[]);

function TopBar() {
  const now = useNow(1000);
  const conn = useStore(market, (s) => s.conn);
  const liqs = useStore(market, (s) => s.liqs);
  const h1 = liqTotals(liqs, null, now - 3_600_000);
  const up = Object.values(conn).filter(Boolean).length;
  const secs = useReorder(sectionOrder, 'sec');
  const SECTION: Record<Section, ReactElement> = {
    strip: <TickerStrip />,
    liq: (
      <div className="top-liq" title="All liquidations, last hour (BTC+ETH+SOL)">
        <span className="muted">LIQ 1H</span> <span className="down">L {fmtUsd(h1.long)}</span> <span className="up">S {fmtUsd(h1.short)}</span>
      </div>
    ),
    undo: <UndoRedo />,
    src: <PriceSourceSwitch />,
    maps: <FullMapButtons />,
    launch: <Launch />,
  };
  return (
    <header className="top">
      <div className="brand">
        <span className="brand-mark">◆</span> CRAM<span className="brand-dim">TERMINAL</span>
      </div>
      {/* every section can be dragged to another spot (grab it anywhere outside its buttons, or on them and move) */}
      <div className="top-secs" ref={secs.box}>
        {secs.order.map((id) => (
          <div key={id} data-sec={id} className={`top-sec ${secs.dragging === id ? 'dragging' : ''}`} onPointerDown={secs.onDown(id)} onClickCapture={secs.swallowClick}>
            {SECTION[id as Section]}
          </div>
        ))}
      </div>

      <div className="clock" title={`${up}/3 feeds connected`}>
        <span className={`dot ${up === 3 ? 'ok' : up ? 'warn' : 'off'}`}>●</span>
        {new Date(now).toLocaleTimeString('en-GB')}
      </div>
    </header>
  );
}

/** Live price of the tracked coin (the current chart's) in the browser tab title. */
function TabTitle() {
  const tracked = useStore(workspace, (s) => {
    const charts = s.wins.filter((w) => w.kind === 'chart');
    const cur = charts.find((w) => w.id === s.focused) ?? [...charts].sort((a, b) => b.z - a.z)[0];
    return (cur?.props.coin ?? 'BTC') as Coin;
  });
  const t = useTicker(tracked);
  useEffect(() => {
    document.title = t ? `${t.chgPct >= 0 ? '▲' : '▼'} ${fmtPrice(tracked, t.last)} ${tracked} ${fmtPct(t.chgPct)} · CRAM` : 'CRAM TERMINAL';
  }, [t, tracked]);
  return null;
}

function Workspace() {
  const ref = useRef<HTMLDivElement>(null);
  const { wins, focused } = useStore(workspace, (s) => s);
  useEffect(() => {
    const el = ref.current!;
    // measure right away — ResizeObserver callbacks are paused while the tab is in the background
    const r = el.getBoundingClientRect();
    setArea(r.width, r.height);
    restoreWorkspace();
    const ro = new ResizeObserver(([e]) => setArea(e.contentRect.width, e.contentRect.height));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // undo / redo / copy / cut / paste / duplicate, and the right-click menu
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => handleShortcut(e) && e.preventDefault();
    const onMenu = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, .ctx')) return; // text fields keep the browser's own menu
      const coinEl = t.closest<HTMLElement>('[data-coin]');
      const winEl = t.closest<HTMLElement>('[data-win]');
      if (!coinEl && !winEl && !t.closest('.ws')) return;
      e.preventDefault();
      const r = ref.current!.getBoundingClientRect();
      const inMap = t.closest('.fullmap') ? 'fullmap' : t.closest('.hm-map') ? winEl?.dataset.win : undefined;
      openMenu(e.clientX, e.clientY, buildMenu(coinEl?.dataset.coin, winEl?.dataset.win, { x: Math.round(e.clientX - r.left), y: Math.round(e.clientY - r.top) }, inMap));
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('contextmenu', onMenu);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('contextmenu', onMenu);
    };
  }, []);
  return (
    <main className="ws" ref={ref}>
      <FullScreenMap />
      {wins.length === 0 && (
        <div className="ws-empty">
          <div className="ws-empty-title">No windows open</div>
          <div>
            Type <code>BTC</code>, <code>HM</code>, <code>LIQ</code> or <code>RESET</code> — or use the buttons above.
          </div>
        </div>
      )}
      {wins.map((w) => {
        if (w.min) return null;
        const C = RENDER[w.kind];
        return <C key={w.id} win={w} focused={w.id === focused} />;
      })}
    </main>
  );
}

export default function App() {
  return (
    <div className="app">
      <TabTitle />
      <TopBar />
      <CommandBar />
      <Workspace />
      <ContextMenu />
      <Toast />
    </div>
  );
}
