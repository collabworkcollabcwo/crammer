/**
 * Paper trading, live: the pretend account (kept in this browser) and the engine that fills orders, hits
 * take profits and stop losses and liquidates positions as the prices move. The rules themselves are in
 * paperCore.ts; this file gives them the terminal's prices.
 *
 * The price of a market is the one the whole terminal shows for it (the store's, see lib/livePrice.ts),
 * so an order fills exactly when the chart's price line reaches its line.
 *
 * Time away (the tab asleep, the laptop closed, the page not open) is caught up from candles: the
 * exchange's own 1-second candles for the first minutes, coarser ones for longer, so an order that
 * was reached while nobody was looking is filled, at its price and at the time it happened.
 *
 * What makes it behave like the exchange (the rules for each are in paperCore.ts):
 *  - a market order is filled through the exchange's real order book of that moment (lib/paperFeeds.ts)
 *  - liquidations go by the exchange's mark price, orders by the traded price
 *  - funding is paid and received at the exchange's funding times, at the rates it published
 */
import { fetchKlines, spotMode } from './binance';
import { fmtPrice } from './format';
import { market, watchLive, type Funding } from './market';
import * as core from './paperCore';
import type { Account, Bar, OrderRequest, PaperEvent, Result, Side } from './paperCore';
import { fetchBook, fundingSince, hasFunding, markBarsAfter } from './paperFeeds';
import { rulesFor } from './paperRules';
import { createStore, useStore } from './store';
import { INTERVAL_MS, isPair, meta, type Coin, type Interval } from './symbols';

export type { Account, Fill, Order, OrderRequest, PaperEvent, Position, Side } from './paperCore';

core.setRules(rulesFor);
// what every market is measured by right now: its mark price, the traded price where it has none
core.setPrices((coin) => markOf(coin) ?? priceOf(coin));

const LS_KEY = 'term.paper.v1';
const SEEN_KEY = 'term.paper.seen.v1';
/** no price for this long: the time in between is looked up from candles instead of guessed */
const GAP_MS = 6000;
/** a catch-up that takes longer than this is given up (the engine carries on from the last price it knew) */
const CATCH_UP_MS = 12_000;

interface PaperState {
  acc: Account;
  /** the leverage the order ticket is set to */
  leverage: number;
  /** the margin mode the order ticket is set to: cross (what the exchanges start with) or isolated */
  cross: boolean;
  /** markets whose time away is being looked up right now (no trading in them for that moment) */
  catching: Coin[];
}

/** where the engine last saw each market with something waiting in it: the price (and the mark price, where there is one), and when */
const seen = new Map<Coin, { px: number; at: number; mark?: number }>();

function load(): { acc: Account; leverage: number; cross: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) ?? 'null');
    const acc = core.reviveAccount(raw?.acc);
    if (acc) return { acc, leverage: Math.min(core.MAX_LEVERAGE, Math.max(1, Math.round(+raw.leverage) || 10)), cross: raw.cross !== false };
  } catch {
    /* a fresh account */
  }
  return { acc: core.newAccount(), leverage: 10, cross: true };
}
function loadSeen() {
  seen.clear();
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}') as Record<string, { px: number; at: number; mark?: number }>;
    for (const [coin, s] of Object.entries(raw)) if (s && s.px > 0 && s.at > 0) seen.set(coin, { px: +s.px, at: +s.at, mark: s.mark && +s.mark > 0 ? +s.mark : undefined });
  } catch {
    /* start from the prices of now */
  }
}

export const paper = createStore<PaperState>({ ...load(), catching: [] });
export const usePaper = <S,>(select: (s: PaperState) => S) => useStore(paper, select);

function save() {
  try {
    const { acc, leverage, cross } = paper.get();
    localStorage.setItem(LS_KEY, JSON.stringify({ v: 1, acc, leverage, cross }));
  } catch {
    /* storage full or blocked: the account lives on in this tab */
  }
}
let seenSavedAt = 0;
function saveSeen(force = false) {
  const now = Date.now();
  if (!force && now - seenSavedAt < 3000) return;
  seenSavedAt = now;
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(seen)));
  } catch {
    /* see save() */
  }
}

/* ---------------- the order form on the chart ---------------- */

/** Where a position opened now would be liquidated: shown on the chart until `until`. */
export interface LiqPreview {
  coin: Coin;
  lev: number;
  /** in coins; 0: no size typed yet (a small position's liquidation price is shown; cross: the biggest the balance opens) */
  size: number;
  /** cross margin: the whole balance stands behind it */
  cross?: boolean;
  /** a limit or stop order's own price; the live price when absent */
  entry?: number;
  until: number;
}

/**
 * What the order form has on the chart while an order is being set up:
 *  - `liq`: where a long and a short opened now would be liquidated, for a few seconds after the leverage
 *    control was moved
 *  - its take profit and stop loss as lines that can be dragged. They are the form's own two fields
 *    (`tp`, `sl`, as typed): dragging a line changes the field and typing in the field moves the line.
 *    A line is only there once its field was clicked into (`tpLine`, `slLine`); `want` asks the chart to
 *    put a first one a little way from the price, where it can be picked up.
 * It belongs to the market of the form that was touched last, and is not saved.
 */
export interface OrderDraft {
  coin: Coin | null;
  tp: string;
  sl: string;
  tpLine: boolean;
  slLine: boolean;
  want: 'tp' | 'sl' | null;
  liq: LiqPreview | null;
}
const NO_DRAFT: OrderDraft = { coin: null, tp: '', sl: '', tpLine: false, slLine: false, want: null, liq: null };
export const orderDraft = createStore<OrderDraft>(NO_DRAFT);
/** Change the draft of this market's order form (another market's draft is dropped first). */
export function setDraft(coin: Coin, patch: Partial<Omit<OrderDraft, 'coin'>>) {
  orderDraft.set((s) => (s.coin === coin ? patch : { ...NO_DRAFT, coin, ...patch }));
}
const LIQ_PREVIEW_MS = 8000;
/** The leverage control was moved: show on the chart where that leverage would be liquidated, for a few seconds. */
export const previewLiq = (p: Omit<LiqPreview, 'until'>) => setDraft(p.coin, { liq: { ...p, until: Date.now() + LIQ_PREVIEW_MS } });
/** The form changed while that preview is up: it follows, without staying any longer. */
export function followLiqPreview(p: Omit<LiqPreview, 'until'>) {
  const cur = orderDraft.get();
  if (cur.coin === p.coin && cur.liq && cur.liq.until > Date.now() && (cur.liq.lev !== p.lev || cur.liq.size !== p.size || cur.liq.entry !== p.entry || !cur.liq.cross !== !p.cross)) orderDraft.set({ liq: { ...p, until: cur.liq.until } });
}
/** Show a preview that was made since `since` for its few seconds again (the phone's order form was covering the chart). */
export function keepLiqPreview(coin: Coin, since: number) {
  const l = orderDraft.get().liq;
  if (orderDraft.get().coin === coin && l && l.until - LIQ_PREVIEW_MS >= since) orderDraft.set({ liq: { ...l, until: Date.now() + LIQ_PREVIEW_MS } });
}

/* ---------------- what happened, for the screens ---------------- */

const listeners = new Set<(e: PaperEvent) => void>();
/** Fills and cancellations as they happen (for a short message on screen). */
export function onPaperEvent(fn: (e: PaperEvent) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** $1,234.56 — with a + or − in front when `sign` */
export function fmtMoney(v: number | undefined | null, sign = false): string {
  if (v == null || !isFinite(v)) return '—';
  const a = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // (a loss of less than half a cent is not a loss)
  const neg = v < 0 && a !== '0.00';
  return `${neg ? '−' : sign && v > 0 ? '+' : ''}$${a}`;
}
/** an amount of coins, with as many decimals as its size needs */
export function fmtSize(v: number | undefined | null): string {
  if (v == null || !isFinite(v)) return '—';
  const a = Math.abs(v);
  const d = a >= 1000 ? 1 : a >= 1 ? 3 : a >= 0.01 ? 4 : a >= 0.0001 ? 6 : 8;
  return v.toLocaleString('en-US', { maximumFractionDigits: d });
}
export const HOW_LABEL = { market: 'market', limit: 'limit', stop: 'stop', tp: 'take profit', sl: 'stop loss', liq: 'liquidation', funding: 'funding' } as const;

/** One event as a sentence. */
export function describe(e: PaperEvent): string {
  if (e.kind === 'note') return `${e.coin}: ${e.text}`;
  if (e.kind === 'funds') return `${fmtMoney(e.amount)} added. Balance ${fmtMoney(e.balance)}`;
  if (e.kind === 'cancelled') return `${e.order.coin} ${e.order.side === 'long' ? 'buy' : 'sell'} ${e.order.type} cancelled: ${e.why}`;
  const f = e.fill;
  const px = fmtPrice(f.coin, f.price);
  if (f.how === 'funding') return `${f.coin} funding ${f.fee > 0 ? 'paid' : 'received'}: ${fmtMoney(-f.fee, true)}`;
  // (what a liquidation takes: the loss and the exchange's liquidation fee)
  if (f.how === 'liq') return `${f.coin} ${f.side === 'long' ? 'short' : 'long'} liquidated at ${px}: ${fmtMoney((f.pnl ?? 0) - f.fee)}`;
  const via = f.how === 'market' ? '' : ` (${HOW_LABEL[f.how]})`;
  if (f.pnl == null) return `${f.side === 'long' ? 'Bought' : 'Sold'} ${fmtSize(f.size)} ${f.coin} at ${px}${via}`;
  // closing a long is a sell, closing a short is a buy
  const was = f.side === 'long' ? 'short' : 'long';
  return `${f.coin} ${was} ${f.effect === 'close' ? 'closed' : `reduced by ${fmtSize(f.size)}`} at ${px}${via}: ${fmtMoney(f.pnl - f.fee, true)}`;
}

/**
 * The same as sentences for a message on screen: what happened in one moment comes as one message
 * (a close and the order it cancels; everything that went off while the terminal was shut).
 */
export function onPaperMessage(fn: (text: string) => void): () => void {
  let batch: string[] = [];
  return onPaperEvent((e) => {
    batch.push(describe(e));
    if (batch.length > 1) return;
    queueMicrotask(() => {
      const more = batch.length - 3;
      const text = batch.slice(0, 3).join(' · ') + (more > 0 ? ` · and ${more} more (see History)` : '');
      batch = [];
      fn(text);
    });
  });
}

/* ---------------- the engine ---------------- */

const catching = new Set<Coin>();
let stopWatch: (() => void) | null = null;
let watchKey = '';

/** The markets with something waiting follow every trade, also when no chart shows them. */
function rewatch(acc: Account) {
  const coins = core.activeCoins(acc).sort();
  // (a market with nothing waiting in it any more is forgotten: the next order there starts from the price of then)
  for (const c of [...seen.keys()]) if (!coins.includes(c)) seen.delete(c);
  const key = coins.join(',');
  if (key === watchKey) return;
  watchKey = key;
  stopWatch?.();
  stopWatch = coins.length ? watchLive(coins) : null;
}

function commit(r: Pick<Result, 'acc' | 'events'>) {
  if (r.acc !== paper.get().acc) {
    paper.set({ acc: r.acc });
    save();
    rewatch(r.acc);
  }
  for (const e of r.events) listeners.forEach((l) => l(e));
}

/** The terminal's live price of a market. */
export function priceOf(coin: Coin): number | undefined {
  const t = market.get().tickers[coin];
  return t && t.last > 0 ? t.last : undefined;
}

/** whether this market's price feed is connected right now (while it isn't, the engine waits rather than guesses) */
function feedUp(coin: Coin): boolean {
  const src = meta(coin).src;
  const conn = market.get().conn;
  if (src === 'binance' || src === 'spot') return conn.binance;
  if (src === 'bybit') return conn.bybit;
  return true;
}

/** a mark price that has not been sent again for this long is not a price any more */
const MARK_STALE_MS = 20_000;
const markFresh = new Map<Coin, { f: Funding; at: number }>();

/**
 * The exchange's mark price of a market: what it liquidates by. None for a market that is no exchange's
 * contract, while the terminal shows spot prices (the chart and the liquidation line would be two
 * different markets), or when it stopped coming: then the traded price decides.
 */
export function markOf(coin: Coin): number | undefined {
  const m = meta(coin);
  if (!(m.src === 'bybit' || m.src === 'hyperliquid' || (m.src === 'binance' && !spotMode(m.binance)))) return undefined;
  const f = market.get().funding[coin];
  if (!f || !(f.mark > 0)) return undefined;
  const now = Date.now();
  let seenAt = markFresh.get(coin);
  // (every time the exchange sends it, it comes as a new record)
  if (!seenAt || seenAt.f !== f) markFresh.set(coin, (seenAt = { f, at: now }));
  return now - seenAt.at < MARK_STALE_MS ? f.mark : undefined;
}

function tick() {
  const st = paper.get();
  const coins = core.activeCoins(st.acc);
  if (!coins.length) return;
  const now = Date.now();
  let acc = st.acc;
  const events: PaperEvent[] = [];
  for (const coin of coins) {
    if (catching.has(coin) || !feedUp(coin)) continue;
    const px = priceOf(coin);
    if (!px) continue;
    const s = seen.get(coin);
    if (s && now - s.at > GAP_MS) {
      void catchUp(coin, s);
      continue;
    }
    const mark = markOf(coin);
    // (a market seen for the first time starts from the price of now: only what that price is already through goes off)
    const r = core.advance(acc, coin, s?.px ?? px, px, now, false, mark ? 'orders' : 'all', mark);
    acc = r.acc;
    events.push(...r.events);
    if (mark) {
      // liquidations go by the mark price
      const l = core.advance(acc, coin, s?.mark ?? mark, mark, now, false, 'liq');
      acc = l.acc;
      events.push(...l.events);
    }
    seen.set(coin, { px, at: now, mark: mark ?? s?.mark });
  }
  if (acc !== st.acc || events.length) commit({ acc, events });
  saveSeen();
}

const LADDER: Interval[] = ['1s', '1m', '5m', '15m', '1h', '4h', '1d'];

/**
 * The candles from `since` to now, oldest first, none of them starting before `since`. The finest candles
 * that fit: seconds when it was minutes ago; for longer, seconds up to the next full minute, minutes up
 * to the next five, and so on, so the first moments are still looked at closely.
 */
async function barsAfter(coin: Coin, since: number): Promise<Bar[]> {
  const m = meta(coin);
  // (1-second candles exist on Binance; elsewhere the finest is a minute)
  const levels = m.src === 'binance' || m.src === 'spot' ? LADDER : LADDER.slice(1);
  const out: Bar[] = [];
  let t = since;
  for (let i = 0; i < levels.length; i++) {
    const iv = levels[i];
    const step = INTERVAL_MS[iv];
    const now = Date.now();
    const start = Math.ceil(t / step) * step;
    if (start > now) break;
    const count = Math.ceil((now - start) / step) + 1;
    const coarsest = i === levels.length - 1;
    if (count <= 990 || coarsest) {
      const rows = await fetchKlines(m.binance, iv, Math.min(1000, count + 1));
      // (seconds built from a market's trades only reach back so far: when they do not reach the start,
      // half the time away would go unchecked, so the next size of candle is used instead)
      if (!coarsest && (!rows.length || rows[0].time > start)) {
        t = start;
        continue;
      }
      out.push(...rows.filter((r) => r.time >= start));
      break;
    }
    // too far back for this size of candle: only up to where the next size begins
    const up = INTERVAL_MS[levels[i + 1]];
    const until = Math.ceil(start / up) * up;
    if (until > start) {
      const rows = await fetchKlines(m.binance, iv, Math.round((until - start) / step) + 1, until - 1);
      out.push(...rows.filter((r) => r.time >= start && r.time < until));
    }
    t = until;
  }
  return out.sort((a, b) => a.time - b.time);
}

const publishCatching = () => paper.set({ catching: [...catching] });

async function catchUp(coin: Coin, from: { px: number; at: number; mark?: number }) {
  if (catching.has(coin)) return;
  catching.add(coin);
  publishCatching();
  let bars: Bar[] | null = null;
  // with them: the funding payments of the time away, and the mark price's own candles for liquidations
  const extra = Promise.all([fundingSince(coin, from.at), markBarsAfter(coin, from.at)]);
  try {
    bars = await Promise.race([barsAfter(coin, from.at), new Promise<null>((r) => setTimeout(() => r(null), CATCH_UP_MS))]);
  } catch {
    /* no candles for this market, or the request failed */
  }
  if (bars) {
    const [funding, markBars] = await extra;
    const r = core.replay(paper.get().acc, coin, from.px, bars, { funding: funding ?? undefined, mark: markBars?.length ? { from: from.mark, bars: markBars } : undefined });
    // (the mark price carries on from where it is now)
    seen.set(coin, { px: r.price, at: Date.now() });
    commit(r);
  } else {
    // carry on from the last price known: what the price of now is through goes off, at its own price
    seen.set(coin, { px: from.px, at: Date.now() });
  }
  catching.delete(coin);
  publishCatching();
  saveSeen(true);
  tick();
}

/* ---------------- funding ---------------- */

/** when each market's funding is looked at next, and the payment that look is waiting for */
const fundingLook = new Map<Coin, { at: number; want?: number; tries: number }>();
const fundingBusy = new Set<Coin>();

/**
 * Funding on open positions: what the exchange published for each funding time the position was open
 * at, with its rate (and, on Binance, its mark price), a few seconds after the time. Asked once when
 * the page opens (payments made while it was closed and not already caught up), then after every
 * funding time.
 */
async function settleFunding() {
  for (const pos of Object.values(paper.get().acc.positions)) {
    const coin = pos.coin;
    if (!hasFunding(coin) || fundingBusy.has(coin) || catching.has(coin)) continue;
    const now = Date.now();
    const s = seen.get(coin);
    // (time away is about to be caught up, funding included: see catchUp)
    if (s && now - s.at > GAP_MS) continue;
    const look = fundingLook.get(coin);
    if (look && now < look.at) continue;
    fundingBusy.add(coin);
    const list = await fundingSince(coin, Math.max(pos.fundedAt ?? 0, pos.openedAt) + 1);
    fundingBusy.delete(coin);
    const next = market.get().funding[coin]?.next;
    if (!list) {
      fundingLook.set(coin, { at: Date.now() + 60_000, want: look?.want, tries: look?.tries ?? 0 });
      continue;
    }
    let acc = paper.get().acc;
    const events: PaperEvent[] = [];
    for (const f of list) {
      const r = core.applyFunding(acc, coin, f.rate, f.price ?? markOf(coin) ?? priceOf(coin) ?? 0, f.time);
      acc = r.acc;
      events.push(...r.events);
    }
    if (acc !== paper.get().acc) commit({ acc, events });
    // the payment this look was for is not published yet: look again shortly (for a few minutes)
    const missing = look?.want != null && !list.some((f) => f.time >= look.want! - 60_000);
    if (missing && look.tries < 12) fundingLook.set(coin, { at: Date.now() + 20_000, want: look.want, tries: look.tries + 1 });
    else fundingLook.set(coin, next && next > Date.now() ? { at: next + 5000, want: next, tries: 0 } : { at: Date.now() + 60_000, tries: 0 });
  }
}

let started = false;
/** Start the engine (once per page). */
export function startPaper() {
  if (started) return;
  started = true;
  loadSeen();
  rewatch(paper.get().acc);
  market.subscribe(tick);
  // another tab of the terminal traded: this one shows the same account
  window.addEventListener('storage', (e) => {
    if (e.key !== LS_KEY) return;
    const next = load();
    paper.set({ acc: next.acc, leverage: next.leverage, cross: next.cross });
    rewatch(next.acc);
  });
  setInterval(() => void settleFunding(), 15_000);
  const flush = () => saveSeen(true);
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => document.hidden && flush());
}

/* ---------------- what the screens can do ---------------- */

const PAIR = 'A pair chart is one market priced in another. Pick one of the two to trade.';
const busy = (coin: Coin) => (catching.has(coin) ? `Catching up on ${coin} prices from while you were away. Try again in a moment.` : null);

/** Bring one market up to this very price before the user acts on it. */
function settle(coin: Coin): number | undefined {
  tick();
  return priceOf(coin);
}

function act(coin: Coin, run: (acc: Account, last: number) => Result): string | null {
  if (isPair(coin)) return PAIR;
  const last = settle(coin);
  const wait = busy(coin);
  if (wait) return wait;
  if (!last) return 'There is no live price for this market yet.';
  const acc = paper.get().acc;
  // a market with nothing in it yet: the engine follows it from this price, this moment on
  if (!core.hasTriggers(acc, coin)) seen.set(coin, { px: last, at: Date.now() });
  const r = run(acc, last);
  commit(r);
  rewatch(paper.get().acc);
  saveSeen(true);
  return r.error ?? null;
}

type Levels = [number, number][];
/**
 * The side of the exchange's own order book that a market order meets right now: a buy takes the offers,
 * cheapest first, a sell the bids. Undefined when there is no book to ask (the price showing is used
 * then), or when the book is not this market's (its middle is somewhere else than the price).
 */
async function bookSide(coin: Coin, side: Side): Promise<Levels | undefined> {
  if (!priceOf(coin) || isPair(coin)) return undefined;
  const book = await fetchBook(coin);
  const now = priceOf(coin);
  if (!book || !now) return undefined;
  const mid = (book.bids[0][0] + book.asks[0][0]) / 2;
  const levels = side === 'long' ? book.asks : book.bids;
  // a book from a moment ago (the exchange did not answer in time): as deep as it was, around the price of now
  if (Date.now() - book.at > 3000) return levels.map(([p, q]) => [p + now - mid, q]);
  return Math.abs(mid / now - 1) > 0.01 ? undefined : levels;
}
/** What a market order of this size gets from it: how much is filled, and at what average price. */
async function bookFill(coin: Coin, side: Side, size: number): Promise<core.Take | undefined> {
  if (!(size > 0)) return undefined;
  const levels = await bookSide(coin, side);
  return levels && core.bookTake(levels, size, core.rules(coin).band);
}

/**
 * An order sized at the price showing can be more than the balance covers at the price the order book
 * gives for that much (a big order climbs the book, and what it pays above the mark price has to be
 * covered too). The exchange would refuse it; here it is cut to what the balance does cover. A smaller
 * order climbs less far and so gets a better price, which lets it be a little bigger again: the size
 * where the two meet is found by halving. (Cutting it at the price of the whole order instead would
 * leave a small position with the bad price of a huge one.)
 */
function covered(req: OrderRequest, take: core.Take, levels: Levels, band: number): core.Take {
  const acc = paper.get().acc;
  const pos = acc.positions[req.coin];
  const last = priceOf(req.coin);
  // (an order that first closes the other side: the rules cut what is left of it)
  if (req.reduceOnly || !last || (pos && pos.side !== req.side)) return take;
  const buy = req.side === 'long';
  const ref = markOf(req.coin) ?? last;
  const rate = core.feeRate(acc, 'market', req.coin);
  const free = core.available(acc, { coin: req.coin, price: ref });
  // (a limit that trades at once never pays more than its own price)
  const priceOfTake = (t: core.Take) => (req.type === 'limit' && req.price ? (buy ? Math.min(t.price, req.price) : Math.max(t.price, req.price)) : t.price);
  const needs = (t: core.Take) => t.size * (priceOfTake(t) * (1 / req.leverage + rate) + Math.max(0, (priceOfTake(t) - ref) * (buy ? 1 : -1)));
  if (needs(take) <= free * (1 + 1e-9)) return take;
  // it did not even fit at the price showing: the rules refuse it, and say what it needs
  if (take.size * last * (1 / req.leverage + rate) > free * (1 + 1e-9)) return take;
  let lo = 0;
  let hi = take.size;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    const t = core.bookTake(levels, mid, band);
    if (t && needs(t) <= free) lo = mid;
    else hi = mid;
  }
  const size = core.toStep(lo, core.rules(req.coin).step);
  return (size > 0 && core.bookTake(levels, size, band)) || take;
}
/** the order was bigger than the order book within reach of the price: the exchange fills what is there and cancels the rest */
const partly = (coin: Coin, take: core.Take, size: number) =>
  `Only ${fmtSize(take.size)} of ${fmtSize(size)} ${coin} filled: the order book has no more within ${+(core.rules(coin).band * 100).toFixed(1)}% of the price, and the exchange cancels the rest of a market order there.`;

/** Place an order; gives why not (or what was left undone), or null when it went through. */
export async function placeOrder(req: OrderRequest): Promise<string | null> {
  const last = priceOf(req.coin);
  // an order that trades at once (a market order, or a limit the price already reaches) goes through the order book
  const atOnce = req.type === 'market' || (req.type === 'limit' && last != null && req.price != null && (req.side === 'long' ? req.price >= last : req.price <= last));
  const levels = atOnce && req.size > 0 ? await bookSide(req.coin, req.side) : undefined;
  const band = core.rules(req.coin).band;
  const reach = levels && core.bookTake(levels, req.size, band);
  const take = reach && levels ? covered(req, reach, levels, band) : reach;
  const less = take != null && take.size < req.size * (1 - 1e-9);
  // (the order book ran out before the balance did)
  const part = less && reach != null && take.size >= reach.size * (1 - 1e-9);
  const err = act(req.coin, (acc, now) => core.place(acc, less ? { ...req, size: take.size } : req, now, Date.now(), take?.price, markOf(req.coin)));
  return err ?? (part ? partly(req.coin, take, req.size) : null);
}
export async function closePosition(coin: Coin, share = 1): Promise<string | null> {
  const pos = paper.get().acc.positions[coin];
  const size = pos ? core.shareSize(pos, share) : 0;
  const take = pos ? await bookFill(coin, core.opposite(pos.side), size) : undefined;
  if (pos && take && take.size < size * (1 - 1e-9)) {
    const err = act(coin, (acc, now) => core.place(acc, { coin, side: core.opposite(pos.side), type: 'market', size: take.size, leverage: 1, reduceOnly: true }, now, Date.now(), take.price));
    return err ?? partly(coin, take, size);
  }
  return act(coin, (acc, now) => core.closePosition(acc, coin, now, Date.now(), share, take?.price));
}
export const setTpSl = (coin: Coin, patch: { tp?: number | null; sl?: number | null }) => act(coin, (acc, last) => core.setTpSl(acc, coin, patch, last));
export function moveOrder(id: string, price: number): string | null {
  const o = paper.get().acc.orders.find((x) => x.id === id);
  return o ? act(o.coin, (acc, last) => core.moveOrder(acc, id, price, last)) : 'That order is no longer there.';
}
export function cancelOrder(id: string) {
  commit({ acc: core.cancelOrder(paper.get().acc, id).acc, events: [] });
}
export function cancelAllOrders() {
  let acc = paper.get().acc;
  for (const o of acc.orders) acc = core.cancelOrder(acc, o.id).acc;
  commit({ acc, events: [] });
}
export function setLeverage(n: number) {
  const leverage = Math.min(core.MAX_LEVERAGE, Math.max(1, Math.round(n) || 1));
  if (leverage === paper.get().leverage) return;
  paper.set({ leverage });
  save();
}
/** The order form's margin mode: cross or isolated. */
export function setCross(on: boolean) {
  if (on === paper.get().cross) return;
  paper.set({ cross: on });
  save();
}
/**
 * A text of the prices the cross positions are measured by. A cross position's liquidation price and the
 * balance free for new orders move with them: a screen that shows either reads this to follow along.
 */
export function useCrossPrices(): string {
  const acc = usePaper((s) => s.acc);
  return useStore(market, (s) => {
    let out = '';
    for (const p of Object.values(acc.positions)) if (p.cross) out += `${s.funding[p.coin]?.mark || s.tickers[p.coin]?.last || 0},`;
    return out;
  });
}
export function setFees(on: boolean) {
  commit({ acc: { ...paper.get().acc, fees: on }, events: [] });
}
/** "Get more money": more pretend money in the wallet, as often as it is asked for (10,000 when no amount is given). */
export function addFunds(amount?: number) {
  commit(core.addFunds(paper.get().acc, amount));
}
/** Start over: a fresh account with 10,000 in it (positions, orders and history are dropped). */
export function resetAccount(start: number = core.START_BALANCE) {
  const acc = { ...core.newAccount(start > 0 && isFinite(start) ? start : core.START_BALANCE), fees: paper.get().acc.fees };
  seen.clear();
  commit({ acc, events: [] });
  saveSeen(true);
}
