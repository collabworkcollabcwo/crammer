import {
  IconArrowBackUp,
  IconArrowForwardUp,
  IconChartBar,
  IconChartCandle,
  IconDroplet,
  IconFlame,
  IconHelp,
  IconLayoutGrid,
  IconRestore,
  IconStar,
  IconWallet,
  IconWaveSine,
  IconX,
  type Icon,
} from '@tabler/icons-react';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { CommandBar } from './components/CommandBar';
import { ContextMenu, openMenu, toast, Toast } from './components/ContextMenu';
import { UpdateBanner } from './components/UpdateBanner';
import { getPriceSource, onPriceSource, setPriceSource } from './lib/binance';
import { ensureChanges } from './lib/changes';
import { startSynthetic } from './lib/synthetic';
import { dirClass, fmtPct, fmtPrice, fmtUsd } from './lib/format';
import { useNow } from './lib/hooks';
import { liqTotals, market, startMarket, useTicker } from './lib/market';
import { onPaperMessage, startPaper } from './lib/paper';
import { orderStore, useReorder } from './lib/reorder';
import { useStore } from './lib/store';
import { INTERVALS, type Coin, type Interval } from './lib/symbols';
import { ChartWindow } from './windows/ChartWindow';
import { execute } from './windows/commands';
import { buildMenu, doRedo, doUndo, handleShortcut } from './windows/menu';
import { activeChart, closeWindow, focusWindow, history, KIND_LABEL, updateWindow } from './windows/workspace';
import { closeFullMap } from './windows/fullmap';
import { fullMap, FullScreenMap, HeatmapWindow, toggleFullMap } from './windows/HeatmapWindow';
import { HelpWindow } from './windows/HelpWindow';
import { HyperliquidWindow } from './windows/HyperliquidWindow';
import { LiquidationsWindow } from './windows/LiquidationsWindow';
import { LiqMapWindow } from './windows/LiqMapWindow';
import { PaperWindow } from './windows/PaperWindow';
import { VolumeWindow } from './windows/VolumeWindow';
import { WatchlistWindow } from './windows/WatchlistWindow';
import { restoreWorkspace, setArea, showChart, workspace, type Win, type WinKind } from './windows/workspace';

startMarket();
startSynthetic();
// paper trading: orders fill and positions close as the prices move, whether or not its window is open
startPaper();
// (a fill can come while you are looking at something else: it stays a little longer than other messages)
onPaperMessage((text) => toast(text, undefined, 4500));
// short-window history for every coin loads up front, so the heatmap's 5m / 15m / 1H / 4H are there the moment they're clicked
ensureChanges();

const RENDER: Record<WinKind, (p: { win: Win; focused: boolean }) => ReactElement> = {
  chart: ChartWindow,
  heatmap: HeatmapWindow,
  liq: LiquidationsWindow,
  liqmap: LiqMapWindow,
  vol: VolumeWindow,
  watch: WatchlistWindow,
  hl: HyperliquidWindow,
  paper: PaperWindow,
  help: HelpWindow,
};


const LAUNCH: { label: string; cmd: string; title: string; icon: Icon; kind?: WinKind; beside?: boolean }[] = [
  { label: 'Chart', cmd: 'BTC G', title: 'Chart', icon: IconChartCandle, kind: 'chart' },
  { label: 'Heatmap', cmd: 'LM', title: 'Liquidation heatmap: where leverage would get liquidated', icon: IconFlame, kind: 'liqmap' },
  { label: 'Volume', cmd: 'VOL', title: 'Volume benchmark: good vs bad volume', icon: IconChartBar, kind: 'vol' },
  { label: 'Liqs', cmd: 'LIQ', title: 'Live liquidations', icon: IconDroplet, kind: 'liq' },
  { label: 'Watch', cmd: 'W', title: 'Watchlist', icon: IconStar, kind: 'watch' },
  { label: 'Hyperliquid', cmd: 'HL', title: 'Hyperliquid markets', icon: IconWaveSine, kind: 'hl' },
  // (beside: it opens next to the chart instead of filling the screen, because it is used with the chart in view)
  { label: 'Paper', cmd: 'PAPER', title: 'Paper trading: buy and sell with pretend money on the live prices', icon: IconWallet, kind: 'paper', beside: true },
  // the three below act on the whole screen, so they are icons rather than more words in the row
  { label: 'Tile', cmd: 'TILE', title: 'Tile: arrange every window in a grid', icon: IconLayoutGrid },
  { label: 'Reset', cmd: 'RESET', title: 'Default layout (undo brings yours back)', icon: IconRestore },
  { label: 'Help', cmd: 'HELP', title: 'Help: commands and shortcuts', icon: IconHelp },
];

/** whether this button's window is the one filling the screen right now (the button shows as selected) */
function isFull(b: (typeof LAUNCH)[number], wins: Win[], focused: string | null, mapOn: boolean) {
  if (!b.kind || b.beside || mapOn) return false;
  const cur = b.kind === 'chart' ? activeChart() : wins.find((w) => w.kind === b.kind);
  return !!cur && !!cur.max && !cur.min && focused === cur.id;
}

/** windows a top-bar button opened (they weren't open before): Home, or the button again, puts them away */
const openedByBar = new Set<string>();

/** Home: the normal screen — no full-screen map, nothing filling the screen, and windows that a top-bar
 *  button opened put away again (the rest of the layout stays as it was). */
function goHome() {
  fullMap.set({ mode: null });
  for (const id of openedByBar) closeWindow(id);
  openedByBar.clear();
  const s = workspace.get();
  if (s.wins.some((w) => w.max)) workspace.set({ wins: s.wins.map((w) => (w.max ? { ...w, max: false } : w)) });
}

/**
 * A window button in the top bar: the window fills the whole screen (opening it if needed, bringing
 * it back from the top bar if it was tucked there). Pressed again while it fills the screen, it goes
 * back to its own spot.
 */
function openFull(b: (typeof LAUNCH)[number]) {
  closeFullMap(); // the window must not open hidden behind a full-screen map
  if (!b.kind || b.beside) return execute(b.cmd);
  const s = workspace.get();
  const cur = b.kind === 'chart' ? activeChart() : s.wins.find((w) => w.kind === b.kind);
  if (cur && cur.max && !cur.min && s.focused === cur.id) {
    // pressed again: a window this button opened goes away again; one from the layout goes back to its spot
    if (openedByBar.delete(cur.id)) closeWindow(cur.id);
    else updateWindow(cur.id, { max: false });
    return;
  }
  if (cur) focusWindow(cur.id);
  else execute(b.cmd);
  const id = cur?.id ?? workspace.get().focused;
  if (!cur && id) openedByBar.add(id);
  if (id) updateWindow(id, { max: true });
}

/** Always-visible undo / redo for window changes (closing, moving, resizing, retargeting…). */
function UndoRedo() {
  const h = useStore(history, (s) => s);
  const mac = /Mac/.test(navigator.platform);
  return (
    <div className="undo-btns">
      <button disabled={!h.undo} onClick={doUndo} title={`Undo the last window change — brings back a closed window (${mac ? '⌘Z' : 'Ctrl+Z'})`}>
        <IconArrowBackUp size={16} stroke={1.75} />
      </button>
      <button disabled={!h.redo} onClick={doRedo} title={`Redo (${mac ? '⇧⌘Z' : 'Ctrl+Y'})`}>
        <IconArrowForwardUp size={16} stroke={1.75} />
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
      onClick={() => {
        closeFullMap();
        focusWindow(win.id);
      }}
      title={`${KIND_LABEL[win.kind]} (tucked away) — click to put it back on the screen; drag to move it`}
    >
      <span>{name}</span>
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
          closeFullMap();
          focusWindow(win.id); // un-minimizes it, in its old place and size
        }}
      >
        <IconX size={11} stroke={2.25} />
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

// the "Heatmap" button is the liquidation heatmap now (the squares map lives on in Crypto map / Stock map):
// a saved button order gets it in the old Heatmap's spot
try {
  const saved: string[] = JSON.parse(localStorage.getItem('term.launch.v1') || '[]');
  const i = saved.indexOf('HM');
  if (i >= 0) localStorage.setItem('term.launch.v1', JSON.stringify(saved.filter((x) => x !== 'LM').map((x) => (x === 'HM' ? 'LM' : x))));
} catch {
  /* keep the default order */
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
  const focused = useStore(workspace, (s) => s.focused);
  const mapOn = useStore(fullMap, (s) => !!s.mode);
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
            className={`${b.kind ? '' : 'util'} ${isFull(b, wins, focused, mapOn) ? 'on' : ''} ${dragging === cmd ? 'dragging' : ''}`}
            aria-label={b.label}
            onPointerDown={onDown(cmd)}
            onClickCapture={swallowClick}
            onClick={() => openFull(b)}
            title={b.kind && !b.beside ? `${b.title}\nClick to fill the screen, again to put it back. Drag to reorder.` : `${b.title}\nDrag to reorder.`}
          >
            <b.icon size={15} stroke={1.75} />
            <span>{b.label}</span>
          </button>
        );
      })}
      <span className="dock-hint">Drop here — it becomes a button</span>
    </nav>
  );
}

type Section = 'liq' | 'undo' | 'src' | 'maps' | 'launch';
const sectionOrder = orderStore('term.topbar.v1', ['liq', 'undo', 'src', 'maps', 'launch'] satisfies Section[]);

function TopBar() {
  const now = useNow(1000);
  const conn = useStore(market, (s) => s.conn);
  const liqs = useStore(market, (s) => s.liqs);
  const h1 = liqTotals(liqs, null, now - 3_600_000);
  const up = Object.values(conn).filter(Boolean).length;
  const secs = useReorder(sectionOrder, 'sec');
  const SECTION: Record<Section, ReactElement> = {
    liq: (
      <div className="top-liq" title="Liquidated in the last hour, your watchlist coins (Binance, Bybit, OKX): longs wiped out in red, shorts in green">
        <span className="top-liq-k">Liquidated 1h</span>
        <span className="down">
          <i>Longs</i> {fmtUsd(h1.long)}
        </span>
        <span className="up">
          <i>Shorts</i> {fmtUsd(h1.short)}
        </span>
      </div>
    ),
    undo: <UndoRedo />,
    src: <PriceSourceSwitch />,
    maps: <FullMapButtons />,
    launch: <Launch />,
  };
  return (
    <header className="top">
      <button className="brand" onClick={goHome} title="Home: back to your normal screen (closes the full-screen map and windows opened from the top bar, puts full-screen windows back)">
        <img className="brand-logo" src={`${import.meta.env.BASE_URL}icons/logo.svg`} alt="" draggable={false} />
        <span className="brand-word">CRAM</span>
        <span className="brand-dim">TERMINAL</span>
      </button>
      {/* every section can be dragged to another spot (grab it anywhere outside its buttons, or on them and move) */}
      <div className="top-secs" ref={secs.box}>
        {secs.order.map((id) => (
          <div key={id} data-sec={id} className={`top-sec ${secs.dragging === id ? 'dragging' : ''}`} onPointerDown={secs.onDown(id)} onClickCapture={secs.swallowClick}>
            {SECTION[id as Section]}
          </div>
        ))}
      </div>

      <div
        className="clock"
        title={`Live data: ${up} of 3 feeds connected\nBinance ${conn.binance ? '✓' : '— reconnecting'}  ·  Bybit ${conn.bybit ? '✓' : '— reconnecting'}  ·  OKX ${conn.okx ? '✓' : '— reconnecting'}`}
      >
        <span className={`dot ${up === 3 ? 'ok' : up ? 'warn' : 'off'}`} />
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

/**
 * Opened from "Open … in a new browser tab" (?coin=SOL&tf=15m): that coin goes on the chart. Read once when
 * the page loads, then the address bar is tidied.
 */
const LINKED = (() => {
  const q = new URLSearchParams(location.search);
  const coin = q.get('coin');
  if (!coin) return null;
  const tf = q.get('tf') as Interval | null;
  q.delete('coin');
  q.delete('tf');
  window.history.replaceState(window.history.state, '', `${location.pathname}${q.size ? `?${q}` : ''}`);
  return { coin: coin as Coin, tf: tf && INTERVALS.includes(tf) ? tf : undefined };
})();

function Workspace() {
  const ref = useRef<HTMLDivElement>(null);
  const { wins, focused } = useStore(workspace, (s) => s);
  useEffect(() => {
    const el = ref.current!;
    // measure right away — ResizeObserver callbacks are paused while the tab is in the background
    const r = el.getBoundingClientRect();
    setArea(r.width, r.height);
    restoreWorkspace();
    if (LINKED) showChart(LINKED.coin, LINKED.tf);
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
          <img src={`${import.meta.env.BASE_URL}icons/logo.svg`} alt="" width={56} height={56} draggable={false} />
          <div className="ws-empty-title">Nothing open</div>
          <div className="ws-empty-sub">Open a window from the top bar, or just start typing a coin name.</div>
          <div className="ws-empty-actions">
            <button className="btn primary" onClick={() => execute('BTC G')}>
              Open a chart
            </button>
            <button className="btn" onClick={() => execute('RESET')}>
              Default layout
            </button>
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
      <UpdateBanner />
      <Toast />
    </div>
  );
}
