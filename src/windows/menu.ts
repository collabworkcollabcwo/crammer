/**
 * The right-click menu and the keyboard shortcuts for windows: open a coin in a new chart,
 * duplicate / copy / cut / paste, turn a window into another kind, reset one window, undo / redo.
 */
import { requestCard } from '../components/AssetCard';
import { toast, type MenuItem } from '../components/ContextMenu';
import { contractOf, copyText } from '../lib/contracts';
import { market } from '../lib/market';
import { addMyCoin, getMyCoins, isPair, plainName, removeMyCoin, type Coin } from '../lib/symbols';
import {
  closeWindow,
  copyWindow,
  cutWindow,
  duplicateWindow,
  focusedWindow,
  hasClip,
  history,
  isNatural,
  KIND_LABEL,
  KINDS,
  openWindow,
  pasteWindow,
  redo,
  resetWindow,
  setWinKind,
  showChart,
  tileWindows,
  undo,
  updateWindow,
  workspace,
  type Win,
} from './workspace';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const key = (k: string) => (MAC ? `⌘${k}` : `Ctrl+${k}`);

const describe = (w: Win) => (w.kind === 'chart' ? `${w.props.coin ?? ''} chart` : KIND_LABEL[w.kind]);

export const doUndo = () => toast(undo() ? 'Undone' : 'Nothing to undo');
/** Close a window, with an Undo button right there in case it was a slip. */
export function closeWithUndo(id: string) {
  const w = workspace.get().wins.find((x) => x.id === id);
  closeWindow(id);
  if (w) toast(`Closed ${describe(w)}`, { label: '↶ Undo', onClick: doUndo });
}
export const doRedo = () => toast(redo() ? 'Redone' : 'Nothing to redo');
const doCopy = (w: Win) => {
  copyWindow(w.id);
  toast(`Copied ${describe(w)} — ${key('V')} to paste`);
};
const doCut = (w: Win) => {
  cutWindow(w.id);
  toast(`Cut ${describe(w)} — ${key('V')} to paste`);
};
const doPaste = (at?: { x: number; y: number }) => {
  if (pasteWindow(at)) toast('Pasted');
};

/** Menu for a right-click: on a coin, on a window, or on the empty workspace (`at` = where, in workspace pixels). */
export function buildMenu(coin: Coin | undefined, winId: string | undefined, at?: { x: number; y: number }, cardTarget?: string): MenuItem[] {
  const win = workspace.get().wins.find((w) => w.id === winId);
  const items: MenuItem[] = [];
  const h = history.get();

  // a coin under the pointer — or, on a chart, the chart's own coin
  const c = coin ?? (win?.kind === 'chart' ? win.props.coin : undefined);
  if (c) {
    const mine = getMyCoins().includes(c);
    items.push({ heading: c });
    // on a heatmap square: the card — the square big, and what it is
    if (coin && cardTarget) items.push({ label: `Open card — what ${c} is`, onClick: () => requestCard(cardTarget, coin) });
    items.push({ label: `Open ${c} in a new chart`, onClick: () => openWindow('chart', { coin: c, interval: (win?.kind === 'chart' && win.props.interval) || '1h', indicators: win?.kind === 'chart' ? win.props.indicators : undefined }, undefined, true) });
    if (coin) items.push({ label: `Show ${c} on the current chart`, onClick: () => showChart(c) });
    items.push({
      label: `Open ${c} in a new browser tab ↗`,
      onClick: () => {
        const tf = win?.kind === 'chart' ? win.props.interval : undefined;
        const q = new URLSearchParams({ coin: c, ...(tf ? { tf } : {}) });
        window.open(`${location.origin}${location.pathname}?${q}`, '_blank', 'noopener');
      },
    });
    if (!isPair(c)) items.push({ label: mine ? `Remove ${c} from my coins` : `Add ${c} to my coins`, disabled: mine && getMyCoins().length <= 1, onClick: () => (mine ? removeMyCoin(c) : addMyCoin(c)) });
    // tokens only: a chain's own coin (BTC, SOL) has no contract
    const ca = contractOf(c, market.get().tickers[c]?.last);
    if (ca)
      items.push({
        label: `Copy ${plainName(c)} contract address`,
        hint: ca.chain,
        onClick: () => void copyText(ca.address).then((ok) => toast(ok ? `${plainName(c)} contract address copied · ${ca.chain}` : "Couldn't copy: the browser didn't allow it")),
      });
  }

  if (win) {
    const back = !!win.stash && isNatural(win);
    items.push({ heading: `This window · ${KIND_LABEL[win.kind]}` });
    items.push({ label: 'Duplicate', hint: key('D'), onClick: () => duplicateWindow(win.id) });
    items.push({ label: 'Copy', hint: key('C'), onClick: () => doCopy(win) });
    items.push({ label: 'Cut', hint: key('X'), onClick: () => doCut(win) });
    items.push({ label: 'Paste', hint: key('V'), disabled: !hasClip(), onClick: () => doPaste() });
    items.push({ label: back ? 'Back to how it was' : 'Reset this window', onClick: () => resetWindow(win.id) });
    items.push({ label: win.max ? 'Restore size' : 'Maximize', onClick: () => updateWindow(win.id, { max: !win.max }) });
    items.push({ label: 'Close', danger: true, onClick: () => closeWithUndo(win.id) });
    items.push({ heading: 'Change this window to' });
    for (const k of KINDS) items.push({ label: KIND_LABEL[k], checked: k === win.kind, disabled: k === win.kind, onClick: () => setWinKind(win.id, k) });
    items.push({ heading: 'Workspace' });
  } else {
    items.push({ heading: 'New window here' });
    for (const k of KINDS) items.push({ label: KIND_LABEL[k], onClick: () => openWindow(k, k === 'chart' ? { coin: c ?? 'BTC', interval: '1h' } : k === 'heatmap' ? { tab: 'gainers' } : {}, at, true) });
    items.push({ heading: 'Workspace' });
    items.push({ label: 'Paste', hint: key('V'), disabled: !hasClip(), onClick: () => doPaste(at) });
    items.push({ label: 'Tile windows', onClick: tileWindows });
  }
  items.push({ label: 'Undo', hint: key('Z'), disabled: !h.undo, onClick: doUndo });
  items.push({ label: 'Redo', hint: MAC ? '⇧⌘Z' : 'Ctrl+Y', disabled: !h.redo, onClick: doRedo });
  return items;
}

/** Ctrl/⌘ + Z, Shift+Z / Y, C, X, V, D. Returns true when the key was used. */
export function handleShortcut(e: KeyboardEvent): boolean {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return false;
  const t = e.target as HTMLElement;
  // typing in a field: the keys keep their normal text meaning
  if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return false;
  const k = e.key.toLowerCase();
  const f = focusedWindow();
  if (k === 'z') (e.shiftKey ? doRedo : doUndo)();
  else if (k === 'y') doRedo();
  else if (k === 'v' && hasClip()) doPaste();
  else if ((k === 'c' || k === 'x') && f && !window.getSelection()?.toString()) (k === 'c' ? doCopy : doCut)(f);
  else if (k === 'd' && f) duplicateWindow(f.id);
  else return false;
  return true;
}
