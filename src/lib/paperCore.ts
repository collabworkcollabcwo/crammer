/**
 * Paper trading: the rules, with no browser in them (lib/paper.ts connects them to the live prices).
 *
 * One pretend account in USDT. Any market with a price is traded like a perpetual contract: long or
 * short, with leverage, and one position per market (selling while long reduces it, closes it, or turns
 * it into a short). A position is in one of the exchanges' two margin modes:
 *  - isolated: it has its own margin, which is the most it can lose
 *  - cross: the account's whole balance stands behind it, together with every other cross position; it
 *    is liquidated when that balance no longer covers what the cross positions have to keep, and then
 *    the balance is what is lost
 *
 * The numbers are the exchange's own (see Rules): a market that is a Binance, Bybit or Hyperliquid
 * contract has that exchange's fees, its margin table (how much margin a position of a given size has
 * to keep), its liquidation formula and what a liquidation costs there, and its funding payments.
 *
 * Every function takes the account and returns a new one; nothing is changed in place.
 */

export type Side = 'long' | 'short';
export type OrderType = 'limit' | 'stop';
/** how a fill came about ('funding' is not a trade: a funding payment on an open position) */
export type How = 'market' | 'limit' | 'stop' | 'tp' | 'sl' | 'liq' | 'funding';

/** Binance USDⓈ-M futures' standard fees, charged on the value traded */
export const TAKER_FEE = 0.0005;
export const MAKER_FEE = 0.0002;
/** No exchange gives this much (Binance stops at 150x, Bybit at 200x): see Rules.tiers for what happens above theirs. */
export const MAX_LEVERAGE = 1000;
export const START_BALANCE = 10_000;
/** what one press of "Get more money" adds */
export const TOP_UP = 10_000;
const HISTORY_MAX = 500;

/** One step of an exchange's margin table: a position worth up to `cap` USDT. */
export interface Tier {
  cap: number;
  /** maintenance margin rate: this share of the position's value has to stay in it… */
  rate: number;
  /** …minus this amount (it makes the steps meet: a position just over a step owes no jump in margin) */
  cum: number;
  /** the highest leverage the exchange gives a position of this size */
  maxLev: number;
}

/** A market's rules: those of the exchange it is a contract of. */
export interface Rules {
  /** whose rules these are; '' when the market is no exchange's contract (an index worked out here, a spot coin) */
  venue: string;
  /**
   * The margin table, smallest position first. Maintenance margin = value × rate − cum, at the mark price.
   * A position is liquidated when what is left of its margin (margin + profit or loss) is no more than that.
   *
   * Leverage above the table's own highest (this account allows up to 1000x): the exchange has no rule
   * for it, because it would refuse the order. Here the table's maintenance margin is scaled down by
   * (the exchange's highest leverage for the size ÷ the leverage used), so a position starts as far from
   * its liquidation, measured in its own margin, as it would at the exchange's highest leverage.
   */
  tiers: Tier[];
  /** fee on the value traded: market, stop, take-profit and stop-loss fills */
  taker: number;
  /** …and limit fills */
  maker: number;
  /**
   * What a liquidation costs on top of the loss. A number: that share of the position's value, taken from
   * what is left of the margin, the rest of which comes back (Binance's liquidation clearance fee;
   * Hyperliquid, where the position is sold on the order book, takes only the usual fee). 'all': nothing
   * comes back (Bybit: what is left goes to its insurance fund).
   */
  liqFee: number | 'all';
  /** the smallest step an order's size moves in, in coins (0: any size) */
  step: number;
  /**
   * How far from the best price a market order may trade (0.03 = 3%). Exchanges stop a market order
   * there and cancel what is left of it, so an order far bigger than the order book does not buy at any
   * price. Binance's own number for each contract; 5% where the exchange does not publish one.
   */
  band: number;
}

/** A market that is no exchange's contract: half a percent of its value has to stay in a position, and a liquidation takes all of its margin. */
export const DEFAULT_RULES: Rules = { venue: '', tiers: [{ cap: Infinity, rate: 0.005, cum: 0, maxLev: 100 }], taker: TAKER_FEE, maker: MAKER_FEE, liqFee: 'all', step: 0, band: 0.05 };

let rulesOf: (coin: string) => Rules = () => DEFAULT_RULES;
/** Where the rules of a market come from (lib/paperRules.ts gives the exchanges' own; the tests give theirs). */
export const setRules = (fn: (coin: string) => Rules) => {
  rulesOf = fn;
};
export const rules = (coin: string): Rules => rulesOf(coin) ?? DEFAULT_RULES;

let priceNow: (coin: string) => number | undefined = () => undefined;
/**
 * Where "the price each market is measured by right now" comes from: its mark price, the traded price
 * where it has none (lib/paper.ts gives the live ones; the tests give theirs). Cross margin needs it: the
 * profit or loss of every cross position stands behind all the others.
 */
export const setPrices = (fn: (coin: string) => number | undefined) => {
  priceNow = fn;
};

export interface Position {
  coin: string;
  side: Side;
  /** in coins, always above zero */
  size: number;
  /** average entry price */
  entry: number;
  /**
   * USDT set aside for this position. Isolated: the most it can lose. Cross: what it takes from the
   * balance free for new orders (its value ÷ leverage); the whole cross balance stands behind it.
   */
  margin: number;
  /** cross margin (absent: isolated) */
  cross?: boolean;
  /** the leverage it was opened with (adding to it at another leverage gives the mix of the two) */
  lev?: number;
  tp?: number;
  sl?: number;
  openedAt: number;
  /** the time of the last funding payment made on it */
  fundedAt?: number;
  /** funding paid on it so far (below zero: received) */
  funding?: number;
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
  /** the position it opens is a cross one (a market with a position open keeps that position's mode) */
  cross?: boolean;
  createdAt: number;
}

export interface Fill {
  id: string;
  ts: number;
  coin: string;
  /** long = bought, short = sold (a funding payment: the side of the position it was made on) */
  side: Side;
  how: How;
  price: number;
  size: number;
  /** the fee paid; a funding payment: the amount paid (below zero: received); a liquidation: what it cost on top of the loss */
  fee: number;
  /** profit or loss this fill made final, before its fee (absent when it only opened or added) */
  pnl?: number;
  effect: 'open' | 'add' | 'reduce' | 'close' | 'funding';
}

export interface Account {
  /** the pretend money put into the account: what it began with (or was last reset to), plus every top-up */
  start: number;
  /** USDT in the wallet: the money put in, plus every finished profit and loss, minus fees and funding */
  balance: number;
  positions: Record<string, Position>;
  orders: Order[];
  /** oldest first */
  fills: Fill[];
  /** charge the exchanges' trading fees */
  fees: boolean;
  seq: number;
}

export type PaperEvent = { kind: 'fill'; fill: Fill } | { kind: 'cancelled'; order: Order; why: string } | { kind: 'note'; coin: string; text: string } | { kind: 'funds'; amount: number; balance: number };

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
  /** cross margin for the position it opens (absent: isolated) */
  cross?: boolean;
}

export const newAccount = (start = START_BALANCE): Account => ({ start, balance: start, positions: {}, orders: [], fills: [], fees: true, seq: 1 });

/**
 * "Get more money": more pretend money into the wallet. It is money put in, not profit, so the total
 * profit and loss stays what it was. Positions and orders are not touched.
 */
export function addFunds(acc: Account, amount = TOP_UP): Result {
  if (!ok(amount)) return { acc, events: [], error: 'That is not an amount.' };
  const next = { ...acc, start: acc.start + amount, balance: acc.balance + amount };
  return { acc: next, events: [{ kind: 'funds', amount, balance: next.balance }] };
}

export const dirOf = (s: Side) => (s === 'long' ? 1 : -1);
export const opposite = (s: Side): Side => (s === 'long' ? 'short' : 'long');
const ok = (n: unknown): n is number => typeof n === 'number' && isFinite(n) && n > 0;
const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** USDT locked in open positions */
export const usedMargin = (a: Account) => Object.values(a.positions).reduce((n, p) => n + p.margin, 0);
/** profit or loss of a position at this price, not yet final */
export const unrealised = (p: Position, price: number) => (price - p.entry) * p.size * dirOf(p.side);
/** …as the screens show it: an isolated position cannot lose more than its margin, a cross one can */
export const openPnl = (p: Position, price: number) => (p.cross ? unrealised(p, price) : Math.max(unrealised(p, price), -p.margin));

/** one market's price given by the caller (the price an order is filling at), instead of the one from setPrices */
type Own = { coin: string; price: number };
/** the price a position is measured by right now; its entry when no price is known */
function nowOf(p: Position, own?: Own): number {
  if (own && own.coin === p.coin && ok(own.price)) return own.price;
  const v = priceNow(p.coin);
  return ok(v) ? v : p.entry;
}
/** The cross balance: the wallet without what is set aside for isolated positions. All of it stands behind every cross position. */
export const crossWallet = (a: Account) => Math.max(0, a.balance - Object.values(a.positions).reduce((n, p) => n + (p.cross ? 0 : p.margin), 0));
const crossUnrealised = (a: Account, own?: Own) => Object.values(a.positions).reduce((n, p) => n + (p.cross ? unrealised(p, nowOf(p, own)) : 0), 0);
/**
 * USDT free to open new positions with: the wallet minus what the open positions have set aside. As on
 * the exchanges, the cross positions' profit right now counts towards it and their loss against it.
 */
export const available = (a: Account, own?: Own) => Math.max(0, a.balance - usedMargin(a) + crossUnrealised(a, own));
type Sized = Pick<Position, 'size' | 'entry' | 'margin' | 'lev'>;
export const leverageOf = (p: Sized) => (ok(p.lev) ? p.lev : (p.entry * p.size) / p.margin);
/** what was set aside when the position was opened (funding can have taken from `margin` since): profit in % is counted on this, as exchanges do */
export const initialMargin = (p: Sized) => (p.entry * p.size) / leverageOf(p);
export const feeRate = (a: Account, how: How, coin: string) => (a.fees ? (how === 'limit' ? rules(coin).maker : rules(coin).taker) : 0);

const tierAt = (tiers: Tier[], value: number) => tiers.find((t) => value <= t.cap) ?? tiers[tiers.length - 1];
/** The highest leverage the exchange itself gives a position worth this much. */
export const exchangeMaxLeverage = (coin: string, value: number) => tierAt(rules(coin).tiers, value).maxLev;
/** how much of the table's maintenance margin applies to this position: all of it up to the exchange's highest leverage for its size (see Rules.tiers) */
function scaleOf(R: Rules, p: Sized): number {
  const max = tierAt(R.tiers, p.entry * p.size).maxLev;
  const lev = leverageOf(p);
  return lev > max ? max / lev : 1;
}
type Held = Sized & Pick<Position, 'coin' | 'side' | 'cross'>;

/** The margin a position has to keep at this (mark) price: it is liquidated when margin + profit or loss is no more than this. */
export function maintenance(p: Held, price: number): number {
  const R = rules(p.coin);
  const value = p.size * price;
  const t = tierAt(R.tiers, value);
  return Math.max(0, value * t.rate - t.cum) * scaleOf(R, p);
}

/**
 * The (mark) price at which the position is closed by force; 0 when that cannot happen (a long without leverage).
 *
 * It is the price P where what is left of the margin equals the maintenance margin of the position's value there:
 *   margin + side × (P − entry) × size = (P × size × rate − cum) × scale
 * which is Binance's and Bybit's own formula for an isolated position, (margin + cum − side·size·entry) /
 * (size·rate − side·size), with `rate` and `cum` from the step of the table the position's value AT THAT
 * PRICE falls in (not the step it was opened in), as the exchanges say to work it out.
 *
 * A cross position (give the account it is in): instead of its own margin, what stands behind it is the
 * cross balance, plus the profit or loss of the other cross positions, minus the margin those have to
 * keep, at their prices right now. That is the same formula with Binance's cross terms (wallet balance −
 * maintenance margin of the other contracts + their unrealised PnL), so its liquidation price moves
 * with the balance and with the other cross positions.
 */
export function liqPrice(p: Held, acc?: Account): number {
  const R = rules(p.coin);
  const s = dirOf(p.side);
  const k = scaleOf(R, p);
  const value = p.entry * p.size;
  const margin = p.cross && acc ? crossBacking(acc, p.coin) : p.margin;
  const at = (t: Tier) => (s * value - margin - t.cum * k) / (p.size * (s - t.rate * k));
  let from = 0;
  for (const t of R.tiers) {
    const P = at(t);
    const v = P * p.size;
    if (v > from * (1 - 1e-12) && v <= t.cap * (1 + 1e-12)) return P > 0 && isFinite(P) ? P : 0;
    from = t.cap;
  }
  // (the left-over margin and the table always meet at exactly one price; a long that never meets it above zero cannot be liquidated)
  return 0;
}

/** what stands behind the cross position of market `coin` against its loss (see liqPrice) */
function crossBacking(acc: Account, coin: string): number {
  let v = crossWallet(acc);
  for (const q of Object.values(acc.positions)) {
    if (!q.cross || q.coin === coin) continue;
    const px = nowOf(q);
    v += unrealised(q, px) - maintenance(q, px);
  }
  return v;
}

/**
 * Where a position opened now would be liquidated: the order form's estimate. `fee`: what opening it
 * costs (it comes out of the balance that stands behind a cross position). A position already open in
 * this market is left out: the estimate is for this order alone.
 */
export function liqPriceNew(acc: Account, n: { coin: string; side: Side; size: number; entry: number; lev: number; cross?: boolean }, fee = 0): number {
  const held = { ...n, margin: (n.size * n.entry) / n.lev };
  if (!n.cross) return liqPrice(held);
  const positions = { ...acc.positions };
  delete positions[n.coin];
  return liqPrice(held, { ...acc, positions, balance: Math.max(0, acc.balance - fee) });
}

/** The account's worth right now: the wallet plus every open position's profit or loss. */
export function equity(a: Account, priceOf: (coin: string) => number | undefined): number {
  let v = a.balance;
  let cross = 0;
  for (const p of Object.values(a.positions)) {
    const px = priceOf(p.coin);
    if (!ok(px)) continue;
    if (p.cross) cross += unrealised(p, px);
    else v += Math.max(unrealised(p, px), -p.margin);
  }
  // (the cross positions can lose the cross balance between them, and no more)
  return v + Math.max(cross, -crossWallet(a));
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
  cross?: boolean;
  /** the price its size was worked out at (the one showing when it was sent, an order's own): see `execute` */
  sizedAt?: number;
}

/**
 * Buy or sell this much at this price: first against an opposite position, the rest opens or adds.
 *
 * `ref`: the price the market is measured by at this moment (its mark price; the traded price where it has
 * none). A position that opens at a worse price than that starts with a loss, the "open loss", and
 * exchanges make the order pay for it on top of the margin (Binance: cost = initial margin + open loss,
 * open loss = size × how far the order's price is on the wrong side of the mark price), because otherwise
 * a position with high leverage would be liquidated the moment it opens. So it is here: the open loss is
 * set aside with the margin, and the position starts with all of its room, measured from `ref`.
 *
 * A cross position needs no such thing set aside: the order still has to be able to pay for its open loss
 * (as on Binance), but from then on that loss is simply part of the balance that stands behind it.
 *
 * An order that the balance covered at the price it was sized at, but not at the price it got (the order
 * book gave a worse one, or there is an open loss to set aside), is cut to what the balance covers.
 */
function execute(acc0: Account, r: Exec, price: number, how: How, ts: number, ref?: number): Result {
  let acc = acc0;
  const events: PaperEvent[] = [];
  const rate = feeRate(acc, how, r.coin);
  let left = r.size;
  const pos = acc.positions[r.coin];
  // a market keeps the margin mode of the position open in it (exchanges do not let it be changed then)
  const cross = pos ? !!pos.cross : !!r.cross;
  if (pos && pos.side !== r.side) {
    // (a whisker short of the whole position is the whole position: sizes are worked out from money)
    const all = left >= pos.size * (1 - 1e-9);
    const size = all ? pos.size : left;
    const marginOut = all ? pos.margin : pos.margin * (size / pos.size);
    // isolated margin: a position can lose what was set aside for it and no more; cross: the cross balance
    const pnl = Math.max((price - pos.entry) * size * dirOf(pos.side), pos.cross ? -crossWallet(acc) : -marginOut);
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
    const free = available(acc, { coin: r.coin, price: ok(ref) ? ref : price });
    // what one coin of it needs: its margin, its fee, and its open loss
    const lossPer = ok(ref) ? Math.max(0, (price - ref) * dirOf(r.side)) : 0;
    const per = price * (1 / r.leverage + rate) + lossPer;
    if (left * per > free * (1 + 1e-9) && ok(r.sizedAt) && left * r.sizedAt * (1 / r.leverage + rate) <= free * (1 + 1e-9)) left = toStep((free / per) * (1 - 1e-12), rules(r.coin).step);
    const value = left * price;
    const margin = value / r.leverage;
    const fee = value * rate;
    const openLoss = left * lossPer;
    if (!(left > 0) || margin + openLoss + fee > free * (1 + 1e-9)) {
      error = events.length ? 'The position was closed, but there is not enough balance to open the other side.' : `Not enough balance: this needs ${money(margin + openLoss + fee)} USDT and ${money(free)} is available.`;
    } else {
      const cur = acc.positions[r.coin];
      const next: Position = cur
        ? // (the leverage of the two together: their value over what was set aside for them)
          { ...cur, size: cur.size + left, entry: (cur.entry * cur.size + price * left) / (cur.size + left), margin: cur.margin + margin + (cross ? 0 : openLoss), lev: (cur.entry * cur.size + value) / (initialMargin(cur) + margin), tp: r.tp ?? cur.tp, sl: r.sl ?? cur.sl }
        : { coin: r.coin, side: r.side, size: left, entry: price, margin: margin + (cross ? 0 : openLoss), cross: cross || undefined, lev: r.leverage, tp: r.tp, sl: r.sl, openedAt: ts };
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

/** A size the market takes: a whole number of its steps, rounded down. */
export function toStep(size: number, step: number): number {
  if (!(step > 0)) return size;
  const decimals = Math.min(12, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
  return +(Math.floor(size / step + 1e-9) * step).toFixed(decimals);
}

/** What a market order got from an order book: how much of it was filled, and at what average price. */
export interface Take {
  size: number;
  price: number;
}

/**
 * A market order of `size` coins against one side of an order book (`levels`: [price, amount], best
 * first): it takes each level's amount in turn, and its price is the average of what it took.
 *
 * `band`: it trades no further than this from the best price (see Rules.band); what is left is not
 * filled. Where the book shown ends before that, it is taken to carry on as deep as the far half of what
 * is shown (an order book is thinnest right at the price, so the near half would make it look too thin).
 */
export function bookTake(levels: [number, number][], size: number, band = Infinity): Take | undefined {
  if (!ok(size)) return undefined;
  let left = size;
  let cost = 0;
  let first = 0;
  let far = 0;
  let stopped = false;
  const seen: [number, number][] = [];
  for (const [px, amount] of levels) {
    if (!ok(px) || !ok(amount)) continue;
    if (!first) first = px;
    if (Math.abs(px / first - 1) > band * (1 + 1e-9)) {
      stopped = true;
      break;
    }
    far = px;
    seen.push([px, amount]);
    const take = Math.min(left, amount);
    cost += take * px;
    left -= take;
    if (left <= size * 1e-12) return { size, price: cost / size };
  }
  if (!first) return undefined;
  // past the last level shown, up to the band: as much per step of price as there was up to here
  if (!stopped && far !== first) {
    const down = far < first;
    const end = isFinite(band) ? first * (down ? 1 - band : 1 + band) : down ? 0 : Infinity;
    const half = Math.abs(far - first) / 2;
    const perPrice = seen.reduce((n, [px, amount]) => n + (Math.abs(px - first) > half ? amount : 0), 0) / half;
    const more = Math.min(left, perPrice * Math.abs(end - far));
    if (more > 0) {
      cost += more * (far + ((down ? -1 : 1) * (more / perPrice)) / 2);
      left -= more;
    }
  }
  const got = size - left;
  return got > 0 ? { size: left <= size * 1e-12 ? size : got, price: cost / got } : undefined;
}

/**
 * A book shown level by level, carried on with the same book shown in wider steps of price (each of
 * those levels is everything between it and the one before): the wider one's part beyond the first one's
 * last level, each step at the middle of the prices it covers. `down`: bids (prices falling).
 */
export function deepen(near: [number, number][], wide: [number, number][], down: boolean): [number, number][] {
  if (!near.length) return wide;
  const far = near[near.length - 1][0];
  let have = near.reduce((n, l) => n + l[1], 0);
  let cum = 0;
  let edge = far;
  const out = [...near];
  for (const [p, q] of wide) {
    cum += q;
    if (down ? p >= far : p <= far) continue;
    // (what the wider book has up to here that the finer one did not show)
    const more = cum - have;
    if (more > 0) out.push([(edge + p) / 2, more]);
    have = Math.max(have, cum);
    edge = p;
  }
  return out;
}

/**
 * Place an order. `last` is the market's price right now. `fill`: what an order that trades at once gets
 * per coin (from the exchange's order book, see bookTake); the price right now when not given. `mark`: the
 * market's mark price right now, where it has one (what a position that opens is measured by, see execute).
 */
export function place(acc: Account, req0: OrderRequest, last: number, ts: number, fill?: number, mark?: number): Result {
  const fail = (error: string): Result => ({ acc, events: [], error });
  if (!ok(last)) return fail('There is no live price for this market yet.');
  if (!ok(req0.size)) return fail('Enter a size.');
  if (!ok(req0.leverage) || req0.leverage < 1 || req0.leverage > MAX_LEVERAGE) return fail(`Leverage goes from 1x to ${MAX_LEVERAGE}x.`);
  const buy = req0.side === 'long';
  const pos = acc.positions[req0.coin];
  if (req0.reduceOnly && pos?.side !== opposite(req0.side)) return fail(pos ? `Reduce only: a ${buy ? 'buy' : 'sell'} cannot reduce a ${pos.side}.` : 'Reduce only needs an open position to reduce.');
  // the market's own steps of size (an order for exactly the whole opposite position closes all of it, whatever its size)
  const step = rules(req0.coin).step;
  const whole = pos && pos.side !== req0.side && Math.abs(req0.size - pos.size) <= pos.size * 1e-9;
  const req = whole ? req0 : { ...req0, size: toStep(req0.size, step) };
  if (!ok(req.size)) return fail(`The smallest order in this market is ${step} ${req0.coin}.`);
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
        const need = opens * req.price * (1 / req.leverage + feeRate(acc, req.type, req.coin));
        if (need > available(acc) * (1 + 1e-9)) return fail(`Not enough balance: this needs ${money(need)} USDT and ${money(available(acc))} is available.`);
      }
      const order: Order = { id: `o${acc.seq}`, coin: req.coin, side: req.side, type: req.type, price: req.price, size: req.size, leverage: req.leverage, tp, sl, reduceOnly: req.reduceOnly || undefined, cross: req.cross || undefined, createdAt: ts };
      return { acc: { ...acc, orders: [...acc.orders, order], seq: acc.seq + 1 }, events: [] };
    }
  }
  const bad = checkTpSl(req.side, last, tp, sl, 'the price');
  if (bad) return fail(bad);
  // (a limit order that trades at once never gets worse than its own price)
  let at = ok(fill) ? fill : last;
  if (req.type === 'limit' && ok(req.price)) at = buy ? Math.min(at, req.price) : Math.max(at, req.price);
  const r = execute(acc, { coin: req.coin, side: req.side, size: req.size, leverage: req.leverage, tp, sl, reduceOnly: req.reduceOnly, cross: req.cross, sizedAt: last }, at, 'market', ts, ok(mark) ? mark : last);
  return r.events.length ? r : { ...r, acc };
}

/** How much of a position a share of it is, in the market's steps of size (never nothing, never more than all). */
export function shareSize(pos: Position, share: number): number {
  if (share >= 1) return pos.size;
  const step = rules(pos.coin).step;
  return Math.min(pos.size, Math.max(toStep(pos.size * Math.max(0, share), step), step));
}

/** Close a position (or this share of it) at the market price (`fill`: what the order book gives for it, see place). */
export function closePosition(acc: Account, coin: string, last: number, ts: number, share = 1, fill?: number): Result {
  const pos = acc.positions[coin];
  if (!pos) return { acc, events: [], error: 'There is no open position in this market.' };
  if (!ok(last)) return { acc, events: [], error: 'There is no live price for this market yet.' };
  return execute(acc, { coin, side: opposite(pos.side), size: shareSize(pos, share), leverage: 1, reduceOnly: true }, ok(fill) ? fill : last, 'market', ts);
}

/**
 * A funding payment on an open position: `rate` of its value at `price` (the mark price at the funding
 * time). With a rate above zero longs pay and shorts receive; below zero the other way round.
 *
 * As on Binance and Bybit, what is paid comes out of the free balance first, and only what that cannot
 * cover out of the position's own margin (which brings its liquidation closer); what is received goes
 * to the balance. A cross position pays from the cross balance, all of which stands behind it anyway.
 * One payment is never made twice (`ts` at or before the last one made is ignored), and a position pays
 * only for funding times it was open at.
 */
export function applyFunding(acc: Account, coin: string, rate: number, price: number, ts: number): Result {
  const pos = acc.positions[coin];
  if (!pos || !isFinite(rate) || !ok(price) || ts <= Math.max(pos.fundedAt ?? 0, pos.openedAt)) return { acc, events: [] };
  const due = pos.size * price * rate * dirOf(pos.side);
  if (!due) return { acc: { ...acc, positions: { ...acc.positions, [coin]: { ...pos, fundedAt: ts } } }, events: [] };
  const amount = pos.cross ? Math.min(due, crossWallet(acc)) : due;
  const short = pos.cross ? 0 : Math.max(0, amount - available(acc));
  const next: Position = { ...pos, margin: Math.max(0, pos.margin - short), fundedAt: ts, funding: (pos.funding ?? 0) + amount };
  const rec = record({ ...acc, positions: { ...acc.positions, [coin]: next }, balance: Math.max(0, acc.balance - amount) }, { ts, coin, side: pos.side, how: 'funding', price, size: pos.size, fee: amount, effect: 'funding' });
  return { acc: rec.acc, events: [{ kind: 'fill', fill: rec.fill }] };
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

/**
 * Which of a market's waiting things a price can set off. Exchanges liquidate by the MARK price (a
 * smoothed price that a single wild trade cannot move) and fill orders by the traded price, so a market
 * with a mark price is moved along twice: its traded price with 'orders', its mark price with 'liq'.
 */
export type What = 'all' | 'orders' | 'liq';

function triggersOf(acc: Account, coin: string, what: What = 'all'): Trigger[] {
  const out: Trigger[] = [];
  const p = acc.positions[coin];
  if (p) {
    const d = dirOf(p.side);
    const liq = what === 'orders' ? 0 : liqPrice(p, acc);
    if (liq > 0) out.push({ level: liq, dir: -d as 1 | -1, kind: 'liq' });
    if (what === 'liq') return out;
    if (p.sl != null) out.push({ level: p.sl, dir: -d as 1 | -1, kind: 'sl' });
    if (p.tp != null) out.push({ level: p.tp, dir: d as 1 | -1, kind: 'tp' });
  }
  if (what === 'liq') return out;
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

function fire(acc: Account, coin: string, t: Trigger, price: number, ts: number, ref?: number): Result {
  if (t.kind === 'order') {
    const o = t.order!;
    const without = { ...acc, orders: acc.orders.filter((x) => x.id !== o.id) };
    const r = execute(without, { coin, side: o.side, size: o.size, leverage: o.leverage, tp: o.tp, sl: o.sl, reduceOnly: o.reduceOnly, cross: o.cross, sizedAt: o.price }, price, o.type, ts, ref);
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
    if (pos.cross) return liquidateCross(acc, coin, price, ts);
    // closed by force at this price: the loss, then what the exchange takes for liquidating (see Rules.liqFee)
    const R = rules(coin);
    const pnl = Math.max(unrealised(pos, price), -pos.margin);
    const left = pos.margin + pnl;
    const fee = R.liqFee === 'all' ? left : Math.min(left, pos.size * price * R.liqFee);
    const positions = { ...acc.positions };
    delete positions[coin];
    const rec = record({ ...acc, positions, balance: Math.max(0, acc.balance + pnl - fee) }, { ts, coin, side: opposite(pos.side), how: 'liq', price, size: pos.size, fee, pnl, effect: 'close' });
    const t2 = tidy(rec.acc);
    return { acc: t2.acc, events: [{ kind: 'fill', fill: rec.fill }, ...t2.events] };
  }
  return execute(acc, { coin, side: opposite(pos.side), size: pos.size, leverage: 1, reduceOnly: true }, price, t.kind, ts);
}

/**
 * A cross liquidation: the cross balance no longer covers what the cross positions have to keep. The
 * exchange cancels the waiting cross orders and closes every cross position, each at its price right now
 * (the one whose market set it off: at `price`). What is left of the cross balance after the losses is
 * shared between the positions by their value, and each exchange takes of its share what a liquidation
 * costs there (see Rules.liqFee). Isolated positions and their margin are not touched.
 */
function liquidateCross(acc: Account, coin: string, price: number, ts: number): Result {
  const list = Object.values(acc.positions)
    .filter((q) => q.cross)
    .sort((a, b) => +(b.coin === coin) - +(a.coin === coin));
  const at = (q: Position) => (q.coin === coin ? price : nowOf(q));
  const sum = (xs: number[]) => xs.reduce((n, x) => n + x, 0);
  const wallet = crossWallet(acc);
  const raw = list.map((q) => unrealised(q, at(q)));
  // the cross balance is all there is to lose: losses beyond it (the price jumped past) are cut down to it
  const over = Math.max(0, -(wallet + sum(raw)));
  const lost = sum(raw.map((x) => Math.max(0, -x)));
  const pnls = raw.map((x) => (x < 0 && over > 0 ? x * (1 - over / lost) : x));
  const left = Math.max(0, wallet + sum(pnls));
  const values = list.map((q) => q.size * at(q));
  const worth = sum(values);
  const positions = { ...acc.positions };
  for (const q of list) delete positions[q.coin];
  let next: Account = { ...acc, positions };
  const events: PaperEvent[] = [];
  let balance = acc.balance;
  list.forEach((q, i) => {
    const R = rules(q.coin);
    const share = worth > 0 ? left * (values[i] / worth) : 0;
    const fee = R.liqFee === 'all' ? share : Math.min(share, values[i] * R.liqFee);
    balance += pnls[i] - fee;
    const rec = record(next, { ts, coin: q.coin, side: opposite(q.side), how: 'liq', price: at(q), size: q.size, fee, pnl: pnls[i], effect: 'close' });
    next = rec.acc;
    events.push({ kind: 'fill', fill: rec.fill });
  });
  const gone = next.orders.filter((o) => o.cross);
  next = { ...next, balance: Math.max(0, balance), orders: next.orders.filter((o) => !o.cross) };
  events.push(...gone.map((order) => ({ kind: 'cancelled' as const, order, why: 'the cross margin balance was liquidated' })));
  const t2 = tidy(next);
  return { acc: t2.acc, events: [...events, ...t2.events] };
}

/**
 * The price of a market went from `from` to `to`: everything it reached on the way happens, nearest first
 * (a limit order fills, a stop triggers, a take profit or stop loss closes the position, a position is
 * liquidated), each at its own price. What one of them sets up (a filled order's stop loss) can go off
 * further along the same move.
 *
 * `jump`: the price did not trade through the levels in between (a market that reopened somewhere else):
 * everything it passed happens at `to`.
 *
 * `what`: see What (the traded price of a market that has a mark price only moves its orders along).
 *
 * `mark`: the market's mark price right now, where it has one: what a position opened by an order that
 * fills on this move is measured by (see execute).
 */
export function advance(acc0: Account, coin: string, from: number, to: number, ts: number, jump = false, what: What = 'all', mark?: number): Result {
  let acc = acc0;
  const events: PaperEvent[] = [];
  if (!ok(from) || !ok(to)) return { acc, events };
  let p = from;
  for (let guard = 0; guard < 500; guard++) {
    const list = triggersOf(acc, coin, what);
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
    const r = fire(acc, coin, hit, p, ts, mark);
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

/** One funding payment of a market: the rate, when, and the mark price then if the exchange says. */
export interface FundingEvent {
  time: number;
  rate: number;
  price?: number;
}

export interface ReplayExtra {
  /** the mark price over the same time (see What): liquidations go by it, `from` being the mark price last seen */
  mark?: { from?: number; bars: Bar[] };
  /** the funding payments of that time */
  funding?: FundingEvent[];
}

/** the way through a candle: open → low → high → close when it closed up, open → high → low → close when it closed down */
const pathOf = (c: Bar) => (c.close >= c.open ? [c.open, c.low, c.high, c.close] : [c.open, c.high, c.low, c.close]);

/**
 * Catch up on candles the page was not there for. Inside a candle the price is taken to have gone
 * open → low → high → close when it closed up, and open → high → low → close when it closed down.
 * Funding payments of that time are made when they were due, and with the mark price's own candles
 * liquidations go by the mark price, as they do live.
 */
export function replay(acc0: Account, coin: string, from: number, bars: Bar[], extra: ReplayExtra = {}): Result & { price: number } {
  let acc = acc0;
  const events: PaperEvent[] = [];
  let p = from;
  const mbars = extra.mark?.bars.length ? extra.mark.bars : null;
  let mi = 0;
  let mp = extra.mark?.from;
  const funding = [...(extra.funding ?? [])].sort((a, b) => a.time - b.time);
  let fi = 0;
  const take = (r: Result) => {
    acc = r.acc;
    events.push(...r.events);
  };
  const walk = (c: Bar, start: number | undefined, what: What): number => {
    let at = start;
    pathOf(c).forEach((px, i) => {
      if (!ok(px)) return;
      // (from the last price known to this candle's open is a jump: nothing traded in between that we saw)
      take(advance(acc, coin, at ?? px, px, c.time, i === 0, what));
      at = px;
    });
    return at ?? (start as number);
  };
  const pay = (until: number) => {
    for (; fi < funding.length && funding[fi].time <= until; fi++) take(applyFunding(acc, coin, funding[fi].rate, funding[fi].price ?? mp ?? p, funding[fi].time));
  };
  for (const c of bars) {
    pay(c.time);
    if (!hasTriggers(acc, coin)) break;
    // the mark price up to this moment first: a liquidation there comes before what the traded price does next
    for (; mbars && mi < mbars.length && mbars[mi].time <= c.time; mi++) mp = walk(mbars[mi], mp, 'liq');
    p = walk(c, p, mbars ? 'orders' : 'all');
  }
  for (; mbars && mi < mbars.length && hasTriggers(acc, coin); mi++) mp = walk(mbars[mi], mp, 'liq');
  pay(Infinity);
  return { acc, events, price: p };
}

/* ---------------- numbers for the screens ---------------- */

export interface Stats {
  /** fills that closed or reduced a position */
  closed: number;
  wins: number;
  /** profit and loss made final, after fees and funding */
  realised: number;
  fees: number;
  /** funding paid, all payments together (below zero: more was received than paid) */
  funding: number;
  best: number;
  worst: number;
}

export function stats(acc: Account): Stats {
  const s: Stats = { closed: 0, wins: 0, realised: 0, fees: 0, funding: 0, best: 0, worst: 0 };
  for (const f of acc.fills) {
    if (f.how === 'funding') {
      s.funding += f.fee;
      s.realised -= f.fee;
      continue;
    }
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
    if (!p || typeof p.coin !== 'string' || (p.side !== 'long' && p.side !== 'short') || !ok(p.size) || !ok(p.entry) || !(p.margin >= 0) || !isFinite(p.margin)) continue;
    // (margin can be nothing: funding took it, and the next price liquidates the position)
    positions[p.coin] = {
      coin: p.coin,
      side: p.side,
      size: p.size,
      entry: p.entry,
      margin: p.margin,
      cross: p.cross === true ? true : undefined,
      lev: ok(p.lev) ? p.lev : undefined,
      tp: ok(p.tp) ? p.tp : undefined,
      sl: ok(p.sl) ? p.sl : undefined,
      openedAt: +p.openedAt || 0,
      fundedAt: ok(p.fundedAt) ? p.fundedAt : undefined,
      funding: typeof p.funding === 'number' && isFinite(p.funding) ? p.funding : undefined,
    };
  }
  const orders = (Array.isArray(a.orders) ? a.orders : []).filter(
    (o) => o && typeof o.id === 'string' && typeof o.coin === 'string' && (o.side === 'long' || o.side === 'short') && (o.type === 'limit' || o.type === 'stop') && ok(o.price) && ok(o.size) && ok(o.leverage),
  );
  const fills = (Array.isArray(a.fills) ? a.fills : []).filter((f) => f && typeof f.id === 'string' && typeof f.coin === 'string' && ok(f.price) && ok(f.size)).slice(-HISTORY_MAX);
  return { start: a.start, balance: a.balance, positions, orders, fills, fees: a.fees !== false, seq: Math.max(1, Math.floor(+(a.seq ?? 1)) || 1, fills.length + orders.length + 1) };
}
