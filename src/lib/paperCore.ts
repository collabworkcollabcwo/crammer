/**
 * Paper trading: the rules, with no browser in them (lib/paper.ts connects them to the live prices).
 *
 * One pretend account in USDT. Any market with a price is traded like a perpetual contract: long or
 * short, with leverage, isolated margin per position, and one position per market (selling while long
 * reduces it, closes it, or turns it into a short).
 *
 * Every function takes the account and returns a new one; nothing is changed in place.
 */

export type Side = 'long' | 'short';
export type OrderType = 'limit' | 'stop';
/** how a fill came about */
export type How = 'market' | 'limit' | 'stop' | 'tp' | 'sl' | 'liq';

/** Binance USDⓈ-M futures' standard fees, charged on the value traded */
export const TAKER_FEE = 0.0005;
export const MAKER_FEE = 0.0002;
/** a position is liquidated when what is left of its margin falls to this share of its value */
export const MAINTENANCE = 0.005;
export const MAX_LEVERAGE = 125;
export const START_BALANCE = 10_000;
const HISTORY_MAX = 500;

export interface Position {
  coin: string;
  side: Side;
  /** in coins, always above zero */
  size: number;
  /** average entry price */
  entry: number;
  /** USDT set aside for this position: the most it can lose */
  margin: number;
  tp?: number;
  sl?: number;
  openedAt: number;
}

export interface Order {
  id: string;
  coin: string;
  /** long = buy, short = sell */
  side: Side;
  /** limit: fills when the price comes to it. stop: fills when the price runs away through it. */
  type: OrderType;
  price: number;
  /** in coins */
  size: number;
  leverage: number;
  /** set on the position this order opens */
  tp?: number;
  sl?: number;
  /** may only make an open position smaller */
  reduceOnly?: boolean;
  createdAt: number;
}

export interface Fill {
  id: string;
  ts: number;
  coin: string;
  /** long = bought, short = sold */
  side: Side;
  how: How;
  price: number;
  size: number;
  fee: number;
  /** profit or loss this fill made final, before its fee (absent when it only opened or added) */
  pnl?: number;
  effect: 'open' | 'add' | 'reduce' | 'close';
}

export interface Account {
  /** what the account began with (or was last reset to) */
  start: number;
  /** USDT in the wallet: the start, plus every finished profit and loss, minus fees */
  balance: number;
  positions: Record<string, Position>;
  orders: Order[];
  /** oldest first */
  fills: Fill[];
  /** charge Binance's fees */
  fees: boolean;
  seq: number;
}

export type PaperEvent = { kind: 'fill'; fill: Fill } | { kind: 'cancelled'; order: Order; why: string } | { kind: 'note'; coin: string; text: string };

export interface Result {
  acc: Account;
  events: PaperEvent[];
  /** why nothing (or not everything) was done, in plain words */
  error?: string;
}

export interface OrderRequest {
  coin: string;
  side: Side;
  type: 'market' | OrderType;
  /** in coins */
  size: number;
  /** limit and stop orders */
  price?: number;
  leverage: number;
  tp?: number;
  sl?: number;
  reduceOnly?: boolean;
}

export const newAccount = (start = START_BALANCE): Account => ({ start, balance: start, positions: {}, orders: [], fills: [], fees: true, seq: 1 });

export const dirOf = (s: Side) => (s === 'long' ? 1 : -1);
export const opposite = (s: Side): Side => (s === 'long' ? 'short' : 'long');
const ok = (n: unknown): n is number => typeof n === 'number' && isFinite(n) && n > 0;
const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** USDT locked in open positions */
export const usedMargin = (a: Account) => Object.values(a.positions).reduce((n, p) => n + p.margin, 0);
/** USDT free to open new positions with */
export const available = (a: Account) => Math.max(0, a.balance - usedMargin(a));
/** profit or loss of a position at this price, not yet final */
export const unrealised = (p: Position, price: number) => (price - p.entry) * p.size * dirOf(p.side);
export const leverageOf = (p: Position) => (p.entry * p.size) / p.margin;
export const feeRate = (a: Account, how: How) => (a.fees ? (how === 'limit' ? MAKER_FEE : TAKER_FEE) : 0);

/** The price at which the position is closed by force and its margin is lost; 0 when that cannot happen (a long without leverage). */
export function liqPrice(p: Pick<Position, 'side' | 'size' | 'entry' | 'margin'>): number {
  const v = p.side === 'long' ? (p.entry * p.size - p.margin) / (p.size * (1 - MAINTENANCE)) : (p.entry * p.size + p.margin) / (p.size * (1 + MAINTENANCE));
  return v > 0 && isFinite(v) ? v : 0;
}

/** The account's worth right now: the wallet plus every open position's profit or loss. */
export function equity(a: Account, priceOf: (coin: string) => number | undefined): number {
  let v = a.balance;
  for (const p of Object.values(a.positions)) {
    const px = priceOf(p.coin);
    if (ok(px)) v += Math.max(unrealised(p, px), -p.margin);
  }
  return v;
}

/** The biggest value (USDT) a new position can have with this much free balance. */
export const maxValue = (free: number, leverage: number, rate: number) => free / (1 / leverage + rate);

function record(acc: Account, f: Omit<Fill, 'id'>): { acc: Account; fill: Fill } {
  const fill: Fill = { ...f, id: `f${acc.seq}` };
  const kept = acc.fills.length >= HISTORY_MAX ? acc.fills.slice(acc.fills.length - HISTORY_MAX + 1) : acc.fills;
  return { acc: { ...acc, fills: [...kept, fill], seq: acc.seq + 1 }, fill };
}

/** Orders that may only reduce a position go when there is nothing left for them to reduce. */
function tidy(acc: Account): { acc: Account; events: PaperEvent[] } {
  const gone = acc.orders.filter((o) => o.reduceOnly && acc.positions[o.coin]?.side !== opposite(o.side));
  if (!gone.length) return { acc, events: [] };
  return { acc: { ...acc, orders: acc.orders.filter((o) => !gone.includes(o)) }, events: gone.map((order) => ({ kind: 'cancelled' as const, order, why: 'the position it was reducing is closed' })) };
}

interface Exec {
  coin: string;
  side: Side;
  size: number;
  leverage: number;
  tp?: number;
  sl?: number;
  reduceOnly?: boolean;
}

/** Buy or sell this much at this price: first against an opposite position, the rest opens or adds. */
function execute(acc0: Account, r: Exec, price: number, how: How, ts: number): Result {
  let acc = acc0;
  const events: PaperEvent[] = [];
  const rate = feeRate(acc, how);
  let left = r.size;
  const pos = acc.positions[r.coin];
  if (pos && pos.side !== r.side) {
    // (a whisker short of the whole position is the whole position: sizes are worked out from money)
    const all = left >= pos.size * (1 - 1e-9);
    const size = all ? pos.size : left;
    const marginOut = all ? pos.margin : pos.margin * (size / pos.size);
    // isolated margin: a position can lose what was set aside for it and no more
    const pnl = Math.max((price - pos.entry) * size * dirOf(pos.side), -marginOut);
    const fee = size * price * rate;
    const positions = { ...acc.positions };
    if (all) delete positions[r.coin];
    else positions[r.coin] = { ...pos, size: pos.size - size, margin: pos.margin - marginOut };
    const rec = record({ ...acc, positions, balance: Math.max(0, acc.balance + pnl - fee) }, { ts, coin: r.coin, side: r.side, how, price, size, fee, pnl, effect: all ? 'close' : 'reduce' });
    acc = rec.acc;
    events.push({ kind: 'fill', fill: rec.fill });
    left = r.reduceOnly ? 0 : r.size - size;
    if (left < r.size * 1e-9) left = 0;
  } else if (r.reduceOnly) {
    return { acc: acc0, events: [], error: 'There is no position to reduce.' };
  }
  let error: string | undefined;
  if (left > 0) {
    const value = left * price;
    const margin = value / r.leverage;
    const fee = value * rate;
    const free = available(acc);
    if (margin + fee > free * (1 + 1e-9)) {
      error = events.length ? 'The position was closed, but there is not enough balance to open the other side.' : `Not enough balance: this needs ${money(margin + fee)} USDT and ${money(free)} is available.`;
    } else {
      const cur = acc.positions[r.coin];
      const next: Position = cur
        ? { ...cur, size: cur.size + left, entry: (cur.entry * cur.size + price * left) / (cur.size + left), margin: cur.margin + margin, tp: r.tp ?? cur.tp, sl: r.sl ?? cur.sl }
        : { coin: r.coin, side: r.side, size: left, entry: price, margin, tp: r.tp, sl: r.sl, openedAt: ts };
      const rec = record({ ...acc, positions: { ...acc.positions, [r.coin]: next }, balance: acc.balance - fee }, { ts, coin: r.coin, side: r.side, how, price, size: left, fee, effect: cur ? 'add' : 'open' });
      acc = rec.acc;
      events.push({ kind: 'fill', fill: rec.fill });
    }
  }
  const t = tidy(acc);
  return { acc: t.acc, events: [...events, ...t.events], error };
}

/** A take profit sits on the winning side of the price it is measured from, a stop loss on the losing side. */
function checkTpSl(side: Side, ref: number, tp: number | undefined, sl: number | undefined, what: string): string | undefined {
  if (tp != null && !ok(tp)) return 'The take profit is not a price.';
  if (sl != null && !ok(sl)) return 'The stop loss is not a price.';
  const long = side === 'long';
  if (tp != null && (long ? tp <= ref : tp >= ref)) return `The take profit of a ${side} goes ${long ? 'above' : 'below'} ${what}.`;
  if (sl != null && (long ? sl >= ref : sl <= ref)) return `The stop loss of a ${side} goes ${long ? 'below' : 'above'} ${what}.`;
  return undefined;
}

/** Place an order. `last` is the market's price right now. */
export function place(acc: Account, req: OrderRequest, last: number, ts: number): Result {
  const fail = (error: string): Result => ({ acc, events: [], error });
  if (!ok(last)) return fail('There is no live price for this market yet.');
  if (!ok(req.size)) return fail('Enter a size.');
  if (!ok(req.leverage) || req.leverage < 1 || req.leverage > MAX_LEVERAGE) return fail(`Leverage goes from 1x to ${MAX_LEVERAGE}x.`);
  const buy = req.side === 'long';
  const pos = acc.positions[req.coin];
  if (req.reduceOnly && pos?.side !== opposite(req.side)) return fail(pos ? `Reduce only: a ${buy ? 'buy' : 'sell'} cannot reduce a ${pos.side}.` : 'Reduce only needs an open position to reduce.');
  const tp = req.reduceOnly ? undefined : req.tp;
  const sl = req.reduceOnly ? undefined : req.sl;

  if (req.type !== 'market') {
    if (!ok(req.price)) return fail('Enter a price.');
    // a limit that the market already reaches is a market order
    const reaches = req.type === 'limit' && (buy ? req.price >= last : req.price <= last);
    if (!reaches) {
      if (req.type === 'stop' && (buy ? req.price <= last : req.price >= last))
        return fail(buy ? 'A buy stop goes above the price: it buys when the price rises to it. To buy lower, use a limit.' : 'A sell stop goes below the price: it sells when the price falls to it. To sell higher, use a limit.');
      const bad = checkTpSl(req.side, req.price, tp, sl, "the order's price");
      if (bad) return fail(bad);
      if (!req.reduceOnly) {
        // what it would open, beyond closing an opposite position
        const opens = pos && pos.side !== req.side ? Math.max(0, req.size - pos.size) : req.size;
        const need = opens * req.price * (1 / req.leverage + feeRate(acc, req.type));
        if (need > available(acc) * (1 + 1e-9)) return fail(`Not enough balance: this needs ${money(need)} USDT and ${money(available(acc))} is available.`);
      }
      const order: Order = { id: `o${acc.seq}`, coin: req.coin, side: req.side, type: req.type, price: req.price, size: req.size, leverage: req.leverage, tp, sl, reduceOnly: req.reduceOnly || undefined, createdAt: ts };
      return { acc: { ...acc, orders: [...acc.orders, order], seq: acc.seq + 1 }, events: [] };
    }
  }
  const bad = checkTpSl(req.side, last, tp, sl, 'the price');
  if (bad) return fail(bad);
  const r = execute(acc, { coin: req.coin, side: req.side, size: req.size, leverage: req.leverage, tp, sl, reduceOnly: req.reduceOnly }, last, 'market', ts);
  return r.events.length ? r : { ...r, acc };
}

/** Close a position (or this share of it) at the market price. */
export function closePosition(acc: Account, coin: string, last: number, ts: number, share = 1): Result {
  const pos = acc.positions[coin];
  if (!pos) return { acc, events: [], error: 'There is no open position in this market.' };
  if (!ok(last)) return { acc, events: [], error: 'There is no live price for this market yet.' };
  return execute(acc, { coin, side: opposite(pos.side), size: pos.size * Math.min(1, Math.max(0, share)), leverage: 1, reduceOnly: true }, last, 'market', ts);
}

/** Set, move or remove (null) a position's take profit and stop loss. */
export function setTpSl(acc: Account, coin: string, patch: { tp?: number | null; sl?: number | null }, last: number): Result {
  const pos = acc.positions[coin];
  if (!pos) return { acc, events: [], error: 'There is no open position in this market.' };
  const tp = patch.tp === undefined ? pos.tp : (patch.tp ?? undefined);
  const sl = patch.sl === undefined ? pos.sl : (patch.sl ?? undefined);
  // only what is being changed has to make sense against the price right now
  const bad = checkTpSl(pos.side, last, patch.tp == null ? undefined : tp, patch.sl == null ? undefined : sl, 'the price');
  if (bad) return { acc, events: [], error: bad };
  return { acc: { ...acc, positions: { ...acc.positions, [coin]: { ...pos, tp, sl } } }, events: [] };
}

/** Move a waiting order to another price. It has to stay a waiting order: a move that would fill it is refused. */
export function moveOrder(acc: Account, id: string, price: number, last: number): Result {
  const o = acc.orders.find((x) => x.id === id);
  if (!o) return { acc, events: [], error: 'That order is no longer there.' };
  if (!ok(price)) return { acc, events: [], error: 'That is not a price.' };
  const buy = o.side === 'long';
  const below = o.type === 'limit' ? buy : !buy; // which side of the price this order waits on
  if (below ? price >= last : price <= last) return { acc, events: [], error: `A ${buy ? 'buy' : 'sell'} ${o.type} stays ${below ? 'below' : 'above'} the price.` };
  const bad = checkTpSl(o.side, price, o.tp, o.sl, "the order's price");
  if (bad) return { acc, events: [], error: bad };
  return { acc: { ...acc, orders: acc.orders.map((x) => (x.id === id ? { ...x, price } : x)) }, events: [] };
}

export function cancelOrder(acc: Account, id: string): Result {
  const order = acc.orders.find((x) => x.id === id);
  if (!order) return { acc, events: [] };
  return { acc: { ...acc, orders: acc.orders.filter((x) => x.id !== id) }, events: [{ kind: 'cancelled', order, why: 'cancelled' }] };
}

/* ---------------- the price moves ---------------- */

interface Trigger {
  level: number;
  /** 1: fires when the price is at or above the level; -1: at or below */
  dir: 1 | -1;
  kind: 'liq' | 'sl' | 'tp' | 'order';
  order?: Order;
}
const URGENCY = { liq: 0, sl: 1, tp: 2, order: 3 } as const;

function triggersOf(acc: Account, coin: string): Trigger[] {
  const out: Trigger[] = [];
  const p = acc.positions[coin];
  if (p) {
    const d = dirOf(p.side);
    const liq = liqPrice(p);
    if (liq > 0) out.push({ level: liq, dir: -d as 1 | -1, kind: 'liq' });
    if (p.sl != null) out.push({ level: p.sl, dir: -d as 1 | -1, kind: 'sl' });
    if (p.tp != null) out.push({ level: p.tp, dir: d as 1 | -1, kind: 'tp' });
  }
  for (const o of acc.orders) {
    if (o.coin !== coin) continue;
    const d = dirOf(o.side);
    // a buy limit waits below the price, a buy stop above it (sells the other way round)
    out.push({ level: o.price, dir: (o.type === 'limit' ? -d : d) as 1 | -1, kind: 'order', order: o });
  }
  return out;
}

/** Whether anything in this market is waiting on the price. */
export const hasTriggers = (acc: Account, coin: string) => !!acc.positions[coin] || acc.orders.some((o) => o.coin === coin);
/** Every market with a position or a waiting order. */
export const activeCoins = (acc: Account) => [...new Set([...Object.keys(acc.positions), ...acc.orders.map((o) => o.coin)])];

function fire(acc: Account, coin: string, t: Trigger, price: number, ts: number): Result {
  if (t.kind === 'order') {
    const o = t.order!;
    const without = { ...acc, orders: acc.orders.filter((x) => x.id !== o.id) };
    const r = execute(without, { coin, side: o.side, size: o.size, leverage: o.leverage, tp: o.tp, sl: o.sl, reduceOnly: o.reduceOnly }, price, o.type, ts);
    if (!r.error) return r;
    // it could not fill (the balance went elsewhere since it was placed): the order is gone either way
    if (!r.events.some((e) => e.kind === 'fill')) {
      const t2 = tidy(without);
      return { acc: t2.acc, events: [{ kind: 'cancelled', order: o, why: r.error }, ...t2.events] };
    }
    return { acc: r.acc, events: [...r.events, { kind: 'note', coin, text: r.error }] };
  }
  const pos = acc.positions[coin];
  if (!pos) return { acc, events: [] };
  if (t.kind === 'liq') {
    const positions = { ...acc.positions };
    delete positions[coin];
    const rec = record({ ...acc, positions, balance: Math.max(0, acc.balance - pos.margin) }, { ts, coin, side: opposite(pos.side), how: 'liq', price: t.level, size: pos.size, fee: 0, pnl: -pos.margin, effect: 'close' });
    const t2 = tidy(rec.acc);
    return { acc: t2.acc, events: [{ kind: 'fill', fill: rec.fill }, ...t2.events] };
  }
  return execute(acc, { coin, side: opposite(pos.side), size: pos.size, leverage: 1, reduceOnly: true }, price, t.kind, ts);
}

/**
 * The price of a market went from `from` to `to`: everything it reached on the way happens, nearest first
 * (a limit order fills, a stop triggers, a take profit or stop loss closes the position, a position is
 * liquidated), each at its own price. What one of them sets up (a filled order's stop loss) can go off
 * further along the same move.
 *
 * `jump`: the price did not trade through the levels in between (a market that reopened somewhere else):
 * everything it passed happens at `to`.
 */
export function advance(acc0: Account, coin: string, from: number, to: number, ts: number, jump = false): Result {
  let acc = acc0;
  const events: PaperEvent[] = [];
  if (!ok(from) || !ok(to)) return { acc, events };
  let p = from;
  for (let guard = 0; guard < 500; guard++) {
    const list = triggersOf(acc, coin);
    if (!list.length) break;
    // one whose level the price is already at or through goes off here and now
    let hit = list.filter((t) => (t.dir > 0 ? p >= t.level : p <= t.level)).sort((a, b) => URGENCY[a.kind] - URGENCY[b.kind])[0];
    if (!hit) {
      if (to === p) break;
      const up = to > p;
      hit = list.filter((t) => t.dir === (up ? 1 : -1) && (up ? t.level <= to : t.level >= to)).sort((a, b) => (up ? a.level - b.level : b.level - a.level) || URGENCY[a.kind] - URGENCY[b.kind])[0];
      if (!hit) break;
      p = jump ? to : hit.level;
    }
    const r = fire(acc, coin, hit, p, ts);
    acc = r.acc;
    events.push(...r.events);
  }
  return { acc, events };
}

export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/**
 * Catch up on candles the page was not there for. Inside a candle the price is taken to have gone
 * open → low → high → close when it closed up, and open → high → low → close when it closed down.
 */
export function replay(acc0: Account, coin: string, from: number, bars: Bar[]): Result & { price: number } {
  let acc = acc0;
  const events: PaperEvent[] = [];
  let p = from;
  for (const c of bars) {
    if (!hasTriggers(acc, coin)) break;
    const path = c.close >= c.open ? [c.open, c.low, c.high, c.close] : [c.open, c.high, c.low, c.close];
    for (let i = 0; i < path.length; i++) {
      if (!ok(path[i])) continue;
      // (from the last price known to this candle's open is a jump: nothing traded in between that we saw)
      const r = advance(acc, coin, p, path[i], c.time, i === 0);
      acc = r.acc;
      events.push(...r.events);
      p = path[i];
    }
  }
  return { acc, events, price: p };
}

/* ---------------- numbers for the screens ---------------- */

export interface Stats {
  /** fills that closed or reduced a position */
  closed: number;
  wins: number;
  /** profit and loss made final, after fees */
  realised: number;
  fees: number;
  best: number;
  worst: number;
}

export function stats(acc: Account): Stats {
  const s: Stats = { closed: 0, wins: 0, realised: 0, fees: 0, best: 0, worst: 0 };
  for (const f of acc.fills) {
    s.fees += f.fee;
    s.realised -= f.fee;
    if (f.pnl == null) continue;
    s.closed++;
    s.realised += f.pnl;
    const net = f.pnl - f.fee;
    if (net > 0) s.wins++;
    s.best = Math.max(s.best, net);
    s.worst = Math.min(s.worst, net);
  }
  return s;
}

/** A saved account, checked field by field (a broken save must never break the page). */
export function reviveAccount(raw: unknown): Account | null {
  const a = raw as Partial<Account> | null;
  if (!a || typeof a !== 'object' || !ok(a.start) || typeof a.balance !== 'number' || !isFinite(a.balance) || a.balance < 0) return null;
  const positions: Record<string, Position> = {};
  for (const p of Object.values(a.positions ?? {})) {
    if (!p || typeof p.coin !== 'string' || (p.side !== 'long' && p.side !== 'short') || !ok(p.size) || !ok(p.entry) || !ok(p.margin)) continue;
    positions[p.coin] = { coin: p.coin, side: p.side, size: p.size, entry: p.entry, margin: p.margin, tp: ok(p.tp) ? p.tp : undefined, sl: ok(p.sl) ? p.sl : undefined, openedAt: +p.openedAt || 0 };
  }
  const orders = (Array.isArray(a.orders) ? a.orders : []).filter(
    (o) => o && typeof o.id === 'string' && typeof o.coin === 'string' && (o.side === 'long' || o.side === 'short') && (o.type === 'limit' || o.type === 'stop') && ok(o.price) && ok(o.size) && ok(o.leverage),
  );
  const fills = (Array.isArray(a.fills) ? a.fills : []).filter((f) => f && typeof f.id === 'string' && typeof f.coin === 'string' && ok(f.price) && ok(f.size)).slice(-HISTORY_MAX);
  return { start: a.start, balance: a.balance, positions, orders, fills, fees: a.fees !== false, seq: Math.max(1, Math.floor(+(a.seq ?? 1)) || 1, fills.length + orders.length + 1) };
}
