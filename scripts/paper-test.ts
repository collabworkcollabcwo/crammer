/**
 * Checks of the paper-trading rules (src/lib/paperCore.ts). Run: node scripts/paper-test.ts
 */
import { readFileSync } from 'node:fs';
import {
  addFunds,
  advance,
  applyFunding,
  available,
  bookTake,
  cancelOrder,
  closePosition,
  crossWallet,
  deepen,
  DEFAULT_RULES,
  equity,
  exchangeMaxLeverage,
  initialMargin,
  leverageOf,
  liqPrice,
  liqPriceNew,
  maintenance,
  MAX_LEVERAGE,
  maxValue,
  moveOrder,
  newAccount,
  openPnl,
  place,
  replay,
  reviveAccount,
  setPrices,
  setRules,
  setTpSl,
  shareSize,
  START_BALANCE,
  stats,
  TOP_UP,
  toStep,
  unrealised,
  usedMargin,
  type Account,
  type Position,
  type Result,
  type Rules,
} from '../src/lib/paperCore.ts';

let failed = 0;
let passed = 0;
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
function check(name: string, got: unknown, want: unknown) {
  const good = typeof got === 'number' && typeof want === 'number' ? near(got, want) : JSON.stringify(got) === JSON.stringify(want);
  if (good) passed++;
  else {
    failed++;
    console.log(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
}
const must = (r: Result): Account => {
  if (r.error) throw new Error(`unexpected: ${r.error}`);
  return r.acc;
};
/** the wallet must always equal the start plus every final profit and loss, minus every fee */
const conserved = (name: string, a: Account) => check(`${name}: wallet adds up`, a.balance, a.start + a.fills.reduce((n, f) => n + (f.pnl ?? 0) - f.fee, 0));

const T = 1_700_000_000_000;

{
  // 1. a long opened at the market, then closed higher
  let a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'market', size: 0.1, leverage: 10 }, 50_000, T));
  check('open: balance after the fee', a.balance, 10_000 - 2.5);
  check('open: margin', usedMargin(a), 500);
  check('open: available', available(a), 9_497.5);
  check('open: liquidation price', liqPrice(a.positions.BTC), (5_000 - 500) / (0.1 * 0.995));
  check('open: unrealised at 51,000', unrealised(a.positions.BTC, 51_000), 100);
  a = must(closePosition(a, 'BTC', 51_000, T + 1));
  check('close: balance', a.balance, 10_000 - 2.5 + 100 - 2.55);
  check('close: no position left', Object.keys(a.positions).length, 0);
  check('close: fill effect', a.fills[1].effect, 'close');
  check('close: fill pnl', a.fills[1].pnl, 100);
  conserved('long', a);
}
{
  // 2. a short: profit when the price falls, liquidation above
  let a = must(place(newAccount(), { coin: 'ETH', side: 'short', type: 'market', size: 2, leverage: 5 }, 2_000, T));
  check('short: margin', usedMargin(a), 800);
  check('short: liquidation price', liqPrice(a.positions.ETH), (4_000 + 800) / (2 * 1.005));
  check('short: unrealised at 1,900', unrealised(a.positions.ETH, 1_900), 200);
  a = must(closePosition(a, 'ETH', 1_900, T + 1, 0.5));
  check('short: half closed, size', a.positions.ETH.size, 1);
  check('short: half closed, margin', a.positions.ETH.margin, 400);
  check('short: half closed, pnl', a.fills[1].pnl, 100);
  check('short: half closed, effect', a.fills[1].effect, 'reduce');
  conserved('short', a);
}
{
  // 3. a limit buy with a take profit and a stop loss
  let a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'limit', price: 49_000, size: 0.1, leverage: 10, tp: 50_500, sl: 48_500 }, 50_000, T));
  check('limit: waits', a.orders.length, 1);
  check('limit: nothing charged yet', a.balance, 10_000);
  let r = advance(a, 'BTC', 50_000, 49_100, T + 1);
  check('limit: not reached', r.acc.orders.length, 1);
  r = advance(a, 'BTC', 50_000, 48_900, T + 2);
  a = r.acc;
  check('limit: filled', a.orders.length, 0);
  check('limit: filled at its own price', a.positions.BTC.entry, 49_000);
  check('limit: maker fee', a.fills[0].fee, 4_900 * 0.0002);
  check('limit: carries the take profit', a.positions.BTC.tp, 50_500);
  check('limit: carries the stop loss', a.positions.BTC.sl, 48_500);
  r = advance(a, 'BTC', 48_900, 50_600, T + 3);
  a = r.acc;
  check('take profit: closed', a.positions.BTC, undefined);
  check('take profit: at its price', a.fills[1].price, 50_500);
  check('take profit: how', a.fills[1].how, 'tp');
  check('take profit: pnl', a.fills[1].pnl, 150);
  check('take profit: taker fee', a.fills[1].fee, 5_050 * 0.0005);
  conserved('limit + tp', a);
}
{
  // 4. an order's stop loss can go off further along the very move that filled the order
  let a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'limit', price: 49_000, size: 0.1, leverage: 10, sl: 48_950 }, 50_000, T));
  a = advance(a, 'BTC', 50_000, 48_900, T + 1).acc;
  check('same move: closed again', a.positions.BTC, undefined);
  check('same move: two fills', a.fills.map((f) => `${f.how}@${f.price}`), ['limit@49000', 'sl@48950']);
  check('same move: loss', a.fills[1].pnl, -5);
  // …but not a take profit on the other side of the move
  a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'limit', price: 49_000, size: 0.1, leverage: 10, tp: 49_500 }, 50_000, T));
  a = advance(a, 'BTC', 50_000, 48_900, T + 1).acc;
  check('same move: take profit above is not touched on the way down', a.positions.BTC?.size, 0.1);
}
{
  // 5. liquidation: the margin is lost, nothing more
  let a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'market', size: 0.1, leverage: 100 }, 50_000, T));
  const liq = liqPrice(a.positions.BTC);
  check('liq: price', liq, (5_000 - 50) / (0.1 * 0.995));
  check('liq: not yet', advance(a, 'BTC', 50_000, liq + 1, T + 1).acc.positions.BTC?.size, 0.1);
  a = advance(a, 'BTC', 50_000, 49_000, T + 2).acc;
  check('liq: gone', a.positions.BTC, undefined);
  check('liq: balance', a.balance, 10_000 - 2.5 - 50);
  check('liq: how', a.fills[1].how, 'liq');
  conserved('liq', a);
  // a stop loss above the liquidation price goes first
  a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'market', size: 0.1, leverage: 100, sl: 49_900 }, 50_000, T));
  a = advance(a, 'BTC', 50_000, 49_000, T + 2).acc;
  check('liq: the stop loss fires first', a.fills[1].how, 'sl');
  check('liq: stop loss pnl', a.fills[1].pnl, -10);
  // a long without leverage cannot be liquidated
  a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'market', size: 0.1, leverage: 1 }, 50_000, T));
  check('liq: none at 1x', liqPrice(a.positions.BTC), 0);
  check('liq: still there at a tenth of the price', advance(a, 'BTC', 50_000, 5_000, T + 3).acc.positions.BTC?.size, 0.1);
}
{
  // 6. selling more than the long turns it into a short
  let a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'market', size: 0.1, leverage: 10 }, 50_000, T));
  a = must(place(a, { coin: 'BTC', side: 'short', type: 'market', size: 0.3, leverage: 10 }, 50_500, T + 1));
  check('flip: now short', a.positions.BTC.side, 'short');
  check('flip: size', a.positions.BTC.size, 0.2);
  check('flip: entry', a.positions.BTC.entry, 50_500);
  check('flip: fills', a.fills.map((f) => f.effect), ['open', 'close', 'open']);
  check('flip: profit of the long', a.fills[1].pnl, 50);
  conserved('flip', a);
  // adding to a position averages the entry
  a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'market', size: 0.1, leverage: 10 }, 50_000, T));
  a = must(place(a, { coin: 'BTC', side: 'long', type: 'market', size: 0.3, leverage: 10 }, 52_000, T + 1));
  check('add: size', a.positions.BTC.size, 0.4);
  check('add: average entry', a.positions.BTC.entry, 51_500);
  check('add: margin', a.positions.BTC.margin, 500 + 1_560);
}
{
  // 7. reduce only
  let a = newAccount();
  check('reduce only: needs a position', !!place(a, { coin: 'BTC', side: 'short', type: 'limit', price: 51_000, size: 0.1, leverage: 10, reduceOnly: true }, 50_000, T).error, true);
  a = must(place(a, { coin: 'BTC', side: 'long', type: 'market', size: 0.1, leverage: 10 }, 50_000, T));
  a = must(place(a, { coin: 'BTC', side: 'short', type: 'limit', price: 51_000, size: 0.5, leverage: 10, reduceOnly: true }, 50_000, T));
  const r = advance(a, 'BTC', 50_000, 51_100, T + 1);
  check('reduce only: closes and does not flip', r.acc.positions.BTC, undefined);
  check('reduce only: sold only what there was', r.acc.fills[1].size, 0.1);
  // the position closes another way: the reduce-only order goes with it
  const c = closePosition(a, 'BTC', 50_100, T + 2);
  check('reduce only: cancelled with the position', c.acc.orders.length, 0);
  check('reduce only: says so', c.events.some((e) => e.kind === 'cancelled'), true);
}
{
  // 8. stops
  let a = newAccount();
  check('stop: a buy stop below the price is refused', !!place(a, { coin: 'BTC', side: 'long', type: 'stop', price: 49_000, size: 0.1, leverage: 10 }, 50_000, T).error, true);
  check('stop: a sell stop above the price is refused', !!place(a, { coin: 'BTC', side: 'short', type: 'stop', price: 51_000, size: 0.1, leverage: 10 }, 50_000, T).error, true);
  a = must(place(a, { coin: 'BTC', side: 'long', type: 'stop', price: 51_000, size: 0.1, leverage: 10 }, 50_000, T));
  check('stop: not on the way down', advance(a, 'BTC', 50_000, 48_000, T + 1).acc.orders.length, 1);
  a = advance(a, 'BTC', 50_000, 51_200, T + 1).acc;
  check('stop: filled at its price', a.positions.BTC.entry, 51_000);
  check('stop: taker fee', a.fills[0].fee, 5_100 * 0.0005);
  // a sell stop under a long is a stop loss made by hand
  a = must(place(a, { coin: 'BTC', side: 'short', type: 'stop', price: 50_500, size: 0.1, leverage: 10 }, 51_200, T + 2));
  a = advance(a, 'BTC', 51_200, 50_400, T + 3).acc;
  check('stop: sell stop closed the long', a.positions.BTC, undefined);
}
{
  // 9. limits that reach the market, and the balance
  let a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'limit', price: 50_500, size: 0.1, leverage: 10 }, 50_000, T));
  check('marketable limit: filled at once at the market price', a.positions.BTC?.entry, 50_000);
  check('marketable limit: taker fee', a.fills[0].fee, 2.5);
  check('balance: too big is refused', !!place(newAccount(), { coin: 'BTC', side: 'long', type: 'market', size: 3, leverage: 10 }, 50_000, T).error, true);
  check('balance: too big is refused as a limit too', !!place(newAccount(), { coin: 'BTC', side: 'long', type: 'limit', price: 49_000, size: 3, leverage: 10 }, 50_000, T).error, true);
  // two orders that each fit, but not together: the second to fill is cancelled
  a = must(place(newAccount(1_000), { coin: 'BTC', side: 'long', type: 'limit', price: 49_000, size: 0.15, leverage: 10 }, 50_000, T));
  a = must(place(a, { coin: 'ETH', side: 'long', type: 'limit', price: 1_900, size: 4, leverage: 10 }, 2_000, T));
  a = advance(a, 'BTC', 50_000, 48_990, T + 1).acc;
  check('balance: first order filled', a.positions.BTC?.size, 0.15);
  const r = advance(a, 'ETH', 2_000, 1_890, T + 2);
  check('balance: second order cancelled when it cannot fill', r.acc.orders.length, 0);
  check('balance: and no position came of it', r.acc.positions.ETH, undefined);
  check('balance: says why', r.events[0]?.kind, 'cancelled');
  conserved('balance', r.acc);
}
{
  // 10. take profit and stop loss rules
  let a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'market', size: 0.1, leverage: 10 }, 50_000, T));
  check('tp/sl: a long take profit below the price is refused', !!setTpSl(a, 'BTC', { tp: 49_000 }, 50_000).error, true);
  check('tp/sl: a long stop loss above the price is refused', !!setTpSl(a, 'BTC', { sl: 51_000 }, 50_000).error, true);
  check('tp/sl: refused when placing too', !!place(newAccount(), { coin: 'BTC', side: 'short', type: 'market', size: 0.1, leverage: 10, tp: 51_000 }, 50_000, T).error, true);
  a = must(setTpSl(a, 'BTC', { tp: 52_000, sl: 49_000 }, 50_000));
  a = must(setTpSl(a, 'BTC', { sl: 49_500 }, 50_000));
  check('tp/sl: moving one keeps the other', [a.positions.BTC.tp, a.positions.BTC.sl], [52_000, 49_500]);
  a = must(setTpSl(a, 'BTC', { tp: null }, 50_000));
  check('tp/sl: removed', [a.positions.BTC.tp, a.positions.BTC.sl], [undefined, 49_500]);
  a = advance(a, 'BTC', 50_000, 49_400, T + 1).acc;
  check('tp/sl: stop loss closed it', a.fills[1].how, 'sl');
  check('tp/sl: at its price', a.fills[1].price, 49_500);
  // a short's are the other way round
  a = must(place(newAccount(), { coin: 'BTC', side: 'short', type: 'market', size: 0.1, leverage: 10, tp: 49_000, sl: 50_400 }, 50_000, T));
  a = advance(a, 'BTC', 50_000, 50_500, T + 1).acc;
  check('tp/sl: short stopped out above', a.fills[1].pnl, -40);
}
{
  // 11. moving and cancelling orders
  let a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'limit', price: 49_000, size: 0.1, leverage: 10, tp: 50_000 }, 50_500, T));
  const id = a.orders[0].id;
  check('move: above the price is refused', !!moveOrder(a, id, 51_000, 50_500).error, true);
  check('move: past its own take profit is refused', !!moveOrder(a, id, 50_200, 50_500).error, true);
  a = must(moveOrder(a, id, 49_500, 50_500));
  check('move: moved', a.orders[0].price, 49_500);
  a = cancelOrder(a, id).acc;
  check('cancel: gone', a.orders.length, 0);
  check('cancel: nothing happens afterwards', advance(a, 'BTC', 50_500, 40_000, T + 1).acc.fills.length, 0);
}
{
  // 12. catching up on candles
  let a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'limit', price: 49_000, size: 0.1, leverage: 10, tp: 50_800, sl: 48_000 }, 50_000, T));
  // an up candle dips to 48,900 first (fills), then reaches 50,900 (take profit)
  let r = replay(a, 'BTC', 50_000, [{ time: T + 60_000, open: 50_000, low: 48_900, high: 50_900, close: 50_700 }]);
  check('replay: filled then took profit in one candle', r.acc.fills.map((f) => `${f.how}@${f.price}`), ['limit@49000', 'tp@50800']);
  check('replay: ends at the close', r.price, 50_700);
  // a down candle goes up first: the limit below fills on the way down, the take profit is not reached afterwards
  r = replay(a, 'BTC', 50_000, [{ time: T + 60_000, open: 50_000, high: 50_900, low: 48_900, close: 49_200 }]);
  check('replay: down candle fills only', r.acc.fills.map((f) => `${f.how}@${f.price}`), ['limit@49000']);
  // a gap: the market reopens beyond the stop loss, which fills at the open
  a = must(place(newAccount(), { coin: 'NVDA', side: 'long', type: 'market', size: 10, leverage: 5, sl: 95 }, 100, T));
  r = replay(a, 'NVDA', 100, [{ time: T + 60_000, open: 90, high: 91, low: 89, close: 90.5 }]);
  check('replay: gap fills the stop loss at the open', r.acc.fills[1].price, 90);
  check('replay: gap loss', r.acc.fills[1].pnl, -100);
  // a gap beyond the liquidation price still only loses the margin
  a = must(place(newAccount(), { coin: 'NVDA', side: 'long', type: 'market', size: 10, leverage: 20 }, 100, T));
  r = replay(a, 'NVDA', 100, [{ time: T + 60_000, open: 80, high: 81, low: 79, close: 80 }]);
  check('replay: gap liquidation loses the margin only', r.acc.fills[1].pnl, -50);
  conserved('replay', r.acc);
}
{
  // 13. fees off, the numbers on the screens
  let a: Account = { ...newAccount(), fees: false };
  a = must(place(a, { coin: 'BTC', side: 'long', type: 'market', size: 0.1, leverage: 10 }, 50_000, T));
  a = must(closePosition(a, 'BTC', 49_000, T + 1));
  a = must(place(a, { coin: 'BTC', side: 'short', type: 'market', size: 0.1, leverage: 10 }, 49_000, T + 2));
  a = must(closePosition(a, 'BTC', 48_000, T + 3));
  check('no fees: balance', a.balance, 10_000 - 100 + 100);
  const s = stats(a);
  check('stats: closed', s.closed, 2);
  check('stats: wins', s.wins, 1);
  check('stats: realised', s.realised, 0);
  check('stats: best and worst', [s.best, s.worst], [100, -100]);
}
{
  // 14. "Get more money": every account starts with 10,000 and each press adds another 10,000
  check('funds: a new account has 10,000', [newAccount().balance, newAccount().start, START_BALANCE, TOP_UP], [10_000, 10_000, 10_000, 10_000]);
  let a = must(place(newAccount(), { coin: 'BTC', side: 'long', type: 'market', size: 0.1, leverage: 10, tp: 52_000, sl: 49_000 }, 50_000, T));
  a = must(place(a, { coin: 'BTC', side: 'short', type: 'limit', price: 51_000, size: 0.05, leverage: 10, reduceOnly: true }, 50_000, T));
  const before = a;
  const priceOf = () => 50_400;
  const r = addFunds(a);
  a = must(r);
  check('funds: balance up by 10,000', a.balance - before.balance, 10_000);
  check('funds: available up by 10,000', available(a) - available(before), 10_000);
  check('funds: equity up by 10,000', equity(a, priceOf) - equity(before, priceOf), 10_000);
  check('funds: it is not profit', equity(a, priceOf) - a.start, equity(before, priceOf) - before.start);
  check('funds: position, orders and history untouched', [a.positions, a.orders, a.fills], [before.positions, before.orders, before.fills]);
  check('funds: says what happened', r.events, [{ kind: 'funds', amount: 10_000, balance: a.balance }]);
  conserved('funds', a);
  a = must(addFunds(a));
  check('funds: pressed again, another 10,000', [a.balance - before.balance, a.start], [20_000, 30_000]);
  check('funds: a broken amount is refused', [!!addFunds(a, 0).error, !!addFunds(a, -5).error, !!addFunds(a, NaN).error, addFunds(a, NaN).acc === a], [true, true, true, true]);
  // the position still closes the way it would have, and the books still add up
  a = advance(a, 'BTC', 50_000, 52_500, T + 5).acc;
  check('funds: the take profit still fires', [a.positions.BTC, a.orders.length], [undefined, 0]);
  conserved('funds, after the close', a);
  // a wiped-out account can carry on after a top-up
  let b = must(place({ ...newAccount(), fees: false }, { coin: 'BTC', side: 'long', type: 'market', size: 19.9, leverage: 100 }, 50_000, T));
  b = advance(b, 'BTC', 50_000, 40_000, T + 1).acc;
  check('funds: wiped out first', [b.positions.BTC, b.balance < 100], [undefined, true]);
  check('funds: nothing can be opened when broke', !!place(b, { coin: 'BTC', side: 'long', type: 'market', size: 0.1, leverage: 10 }, 40_000, T + 2).error, true);
  b = must(addFunds(b));
  check('funds: trading again after the top-up', !!place(b, { coin: 'BTC', side: 'long', type: 'market', size: 0.1, leverage: 10 }, 40_000, T + 3).error, false);
  // saved and loaded again, the money put in is still known
  check('funds: survives a save', [reviveAccount(JSON.parse(JSON.stringify(a)))?.start, reviveAccount(JSON.parse(JSON.stringify(a)))?.balance], [a.start, a.balance]);
}
/* ---------------- the exchanges' own rules ---------------- */

const tiers = (rows: [number | null, number, number, number][]) => rows.map(([cap, rate, cum, maxLev]) => ({ cap: cap ?? Infinity, rate, cum, maxLev }));
/** Binance's BTCUSDT table as read on 2026-12-09 */
const BINANCE_BTC: Rules = {
  venue: 'Binance',
  tiers: tiers([
    [300_000, 0.004, 0, 150],
    [800_000, 0.005, 300, 100],
    [3_000_000, 0.0065, 1_500, 75],
    [12_000_000, 0.01, 12_000, 50],
    [70_000_000, 0.02, 132_000, 25],
    [null, 0.025, 482_000, 20],
  ]),
  taker: 0.0005,
  maker: 0.0002,
  liqFee: 0.0125,
  step: 0.001,
};
const one = (rate: number, cum: number, maxLev: number, more: Partial<Rules> = {}): Rules => ({ ...DEFAULT_RULES, tiers: [{ cap: Infinity, rate, cum, maxLev }], ...more });
const table: Record<string, Rules> = {
  BTC: DEFAULT_RULES,
  BNB: BINANCE_BTC,
  // the two steps Binance's own liquidation example is worked out with (see group 16)
  EXA: one(0.1, 135_365, 1_000),
  EXB: one(0.025, 16_300, 1_000),
  // Bybit: 0.5% to keep, nothing back after a liquidation
  BYB: one(0.005, 0, 100, { venue: 'Bybit', taker: 0.00055, liqFee: 'all', step: 0.001 }),
  // Hyperliquid, a 50x market: half the initial margin at 50x has to stay
  HYP: one(1 / 100, 0, 50, { venue: 'Hyperliquid', taker: 0.00045, maker: 0.00015, liqFee: 0.00045 }),
  DOGE: one(0.0065, 0, 75, { venue: 'Binance', liqFee: 0.015, step: 1 }),
};
setRules((coin) => table[coin] ?? DEFAULT_RULES);
const held = (coin: string, side: 'long' | 'short', size: number, entry: number, lev: number, margin = (size * entry) / lev): Position => ({ coin, side, size, entry, margin, lev, openedAt: T });
/** at its liquidation price a position has exactly its maintenance margin left */
const meets = (p: Position) => {
  const liq = liqPrice(p);
  return near(p.margin + unrealised(p, liq), maintenance(p, liq), 1e-9);
};

{
  // 16. Binance's own worked example (support FAQ "How to calculate liquidation price of USDⓈ-M futures"):
  // wallet 1,535,443.01; ETHUSDT 3,683.979 @ 1,456.84 (10% − 135,365) and BTCUSDT 109.488 @ 32,481.98 (2.5% − 16,300).
  // For an isolated position the formula is the same with the position's own margin as the wallet and nothing
  // else in it, so each leg is checked as an isolated position holding what the example leaves for it.
  const eth = held('EXA', 'long', 3_683.979, 1_456.84, 0, 1_535_443.01 - 71_200.81144 - 56_354.57);
  const btc = held('EXB', 'long', 109.488, 32_481.98, 0, 1_535_443.01 - 356_512.508 - 448_192.89);
  delete eth.lev;
  delete btc.lev;
  check('Binance example: ETHUSDT maintenance margin at the mark price', Math.abs(maintenance(eth, 1_335.18) - 356_512.508) < 0.5, true);
  check('Binance example: BTCUSDT maintenance margin at the mark price', Math.abs(maintenance(btc, 31_967.27) - 71_200.81144) < 0.5, true);
  check('Binance example: ETHUSDT liquidation price 1153.26', +liqPrice(eth).toFixed(2), 1153.26);
  check('Binance example: BTCUSDT liquidation price 26,316.89', +liqPrice(btc).toFixed(2), 26316.89);
}

{
  // 17. Binance's BTCUSDT table: the position from the report (a 500,000 USDT long)
  const at100 = held('BNB', 'long', 5, 100_000, 100);
  check('500k at 100x: liquidation price', liqPrice(at100), (500_000 - 5_000 - 300) / (5 * (1 - 0.005)));
  check('500k at 100x: what is left there is the maintenance margin', meets(at100), true);
  check('500k at 100x: loss on the way to liquidation', +(-unrealised(at100, liqPrice(at100))).toFixed(2), 2814.07);
  check('500k: Binance gives it 100x at most', exchangeMaxLeverage('BNB', 500_000), 100);
  // above the exchange's own leverage its maintenance margin is scaled by (its highest ÷ the leverage used)
  const at125 = held('BNB', 'long', 5, 100_000, 125);
  check('500k at 125x: liquidation price', liqPrice(at125), (500_000 - 4_000 - 300 * 0.8) / (5 * (1 - 0.005 * 0.8)));
  check('500k at 125x: what is left there is the (scaled) maintenance margin', meets(at125), true);
  const at1000 = held('BNB', 'long', 5, 100_000, 1_000);
  check('500k at 1000x: liquidation price', liqPrice(at1000), (500_000 - 500 - 30) / (5 * (1 - 0.0005)));
  check('500k at 1000x: 0.056% away', +((1 - liqPrice(at1000) / 100_000) * 100).toFixed(3), 0.056);
  check('1000x: about the same share of the margin is lost on the way as at the exchange’s 100x (56%)', [Math.round((-unrealised(at1000, liqPrice(at1000)) / 500) * 100), Math.round((-unrealised(at100, liqPrice(at100)) / 5_000) * 100)], [56, 56]);
  const short = held('BNB', 'short', 5, 100_000, 100);
  check('500k short at 100x: liquidation price', liqPrice(short), (500_000 + 5_000 + 300) / (5 * (1 + 0.005)));

  // the step of the table is the one the position's value falls in AT the liquidation price
  const down = held('BNB', 'long', 3.1, 100_000, 10);
  check('a long opened in the second step is liquidated by the first step’s numbers', liqPrice(down), (310_000 - 31_000) / (3.1 * (1 - 0.004)));
  const up = held('BNB', 'short', 2.9, 100_000, 20);
  check('a short opened in the first step is liquidated by the second step’s numbers', liqPrice(up), (290_000 + 14_500 + 300) / (2.9 * (1 + 0.005)));
  check('both meet the table there', meets(down) && meets(up), true);
  check('a long without leverage cannot be liquidated', liqPrice(held('BNB', 'long', 1, 100_000, 1)), 0);

  // every size, side and leverage: one price, and the table is met there
  let seed = 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  let off = 0;
  for (let i = 0; i < 4_000; i++) {
    const value = 10 ** (2 + rnd() * 6.2);
    const lev = Math.max(1.5, Math.ceil(rnd() ** 2 * 1_000));
    const p = held('BNB', rnd() < 0.5 ? 'long' : 'short', value / 100_000, 100_000, lev);
    const liq = liqPrice(p);
    if (!(liq > 0) || !meets(p) || (p.side === 'long' ? liq >= p.entry : liq <= p.entry)) off++;
  }
  check('4,000 random positions: liquidation on the losing side, table met exactly', off, 0);
}

{
  // 18. what a liquidation costs. Binance: the loss, then its clearance fee (1.25% of the value for BTCUSDT)
  // out of what is left; anything still left comes back
  let a = must(place({ ...newAccount(100_000), fees: false }, { coin: 'BNB', side: 'long', type: 'market', size: 5, leverage: 100 }, 100_000, T));
  const liq = liqPrice(a.positions.BNB);
  a = advance(a, 'BNB', 100_000, liq - 1, T + 1).acc;
  check('Binance small position: liquidated', a.positions.BNB, undefined);
  check('Binance small position: the whole margin is gone (the fee is more than what was left)', a.balance, 95_000);
  check('…as loss + fee', [+(a.fills[1].pnl ?? 0).toFixed(2), +a.fills[1].fee.toFixed(2)], [-2814.07, 2185.93]);
  check('…at the liquidation price', a.fills[1].price, liq);
  conserved('Binance liquidation', a);

  let b = must(place({ ...newAccount(2_000_000), fees: false }, { coin: 'BNB', side: 'long', type: 'market', size: 200, leverage: 20 }, 100_000, T));
  const bl = liqPrice(b.positions.BNB);
  check('20M at 20x: liquidation price', bl, (20_000_000 - 1_000_000 - 132_000) / (200 * (1 - 0.02)));
  b = advance(b, 'BNB', 100_000, bl - 1, T + 1).acc;
  const left = 200 * bl * 0.02 - 132_000;
  const fee = 200 * bl * 0.0125;
  check('Binance big position: what is left after the fee comes back', b.balance, 2_000_000 - 1_000_000 + (left - fee));
  conserved('Binance big liquidation', b);

  // Bybit: Liquidation price = [entry·size − entry·size/leverage − deduction] ÷ [size − size·MMR] (its help centre's formula)
  let c = must(place({ ...newAccount(), fees: false }, { coin: 'BYB', side: 'long', type: 'market', size: 1, leverage: 50 }, 40_000, T));
  check('Bybit: 1 BTC long from 40,000 at 50x, 0.5% to keep', liqPrice(c.positions.BYB), (40_000 - 800) / (1 - 0.005));
  c = advance(c, 'BYB', 40_000, 39_000, T + 1).acc;
  check('Bybit: nothing comes back', c.balance, 10_000 - 800);

  // Hyperliquid: liq = entry − side · margin_available / size / (1 − l · side), l = 1 / (2 × highest leverage)
  const l = 1 / 100;
  for (const side of ['long', 'short'] as const) {
    const p = held('HYP', side, 2, 6_000, 20);
    const d = side === 'long' ? 1 : -1;
    check(`Hyperliquid's own formula, ${side}`, liqPrice(p), 6_000 - (d * (p.margin - 12_000 * l)) / 2 / (1 - l * d));
  }
  let h = must(place({ ...newAccount(), fees: false }, { coin: 'HYP', side: 'long', type: 'market', size: 2, leverage: 20 }, 6_000, T));
  const hl = liqPrice(h.positions.HYP);
  h = advance(h, 'HYP', 6_000, hl - 0.01, T + 1).acc;
  check('Hyperliquid: sold at the usual fee, the rest comes back', h.balance, 10_000 - 600 + (2 * hl * l - 2 * hl * 0.00045));

  // a price that jumped past the liquidation price: closed where the price is, never for more than the margin
  let j = must(place({ ...newAccount(100_000), fees: false }, { coin: 'BNB', side: 'long', type: 'market', size: 5, leverage: 100 }, 100_000, T));
  j = advance(j, 'BNB', 100_000, 90_000, T + 1, true).acc;
  check('a jump past it: the margin and no more', [j.balance, j.fills[1].pnl, j.fills[1].fee], [95_000, -5_000, 0]);
}

{
  // 19. each exchange's own fees, and its steps of size
  const a = must(place(newAccount(), { coin: 'BYB', side: 'long', type: 'market', size: 0.1, leverage: 10 }, 40_000, T));
  check('Bybit taker fee 0.055%', a.fills[0].fee, 4_000 * 0.00055);
  const h = must(place(newAccount(), { coin: 'HYP', side: 'long', type: 'limit', price: 6_100, size: 1, leverage: 10 }, 6_000, T));
  check('a limit that trades at once pays the taker fee (Hyperliquid 0.045%)', h.fills[0].fee, 6_000 * 0.00045);
  let m = must(place(newAccount(), { coin: 'HYP', side: 'long', type: 'limit', price: 5_900, size: 1, leverage: 10 }, 6_000, T));
  m = advance(m, 'HYP', 6_000, 5_890, T + 1).acc;
  check('a limit that waited pays the maker fee (0.015%)', m.fills[0].fee, 5_900 * 0.00015);

  check('sizes go in the market’s steps, rounded down', [toStep(0.123987, 0.001), toStep(1234.9, 1), toStep(0.3, 0.1), toStep(7, 0)], [0.123, 1234, 0.3, 7]);
  const s = must(place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size: 0.0159999, leverage: 10 }, 100_000, T));
  check('an order is rounded down to the step', s.positions.BNB.size, 0.015);
  check('less than one step is refused', place(newAccount(), { coin: 'DOGE', side: 'long', type: 'market', size: 0.4, leverage: 10 }, 0.2, T).error, 'The smallest order in this market is 1 DOGE.');
  // a position from before sizes had steps closes whole all the same
  const odd: Account = { ...newAccount(), positions: { BNB: held('BNB', 'long', 0.0123456, 100_000, 10) } };
  check('an odd-sized position closes whole', Object.keys(must(closePosition(odd, 'BNB', 100_000, T + 1)).positions).length, 0);
  check('…and by an order of exactly its size', Object.keys(must(place(odd, { coin: 'BNB', side: 'short', type: 'market', size: 0.0123456, leverage: 10, reduceOnly: true }, 100_000, T + 1)).positions).length, 0);
  check('half of it, in steps', shareSize(odd.positions.BNB, 0.5), 0.006);
  check('a share is never nothing', shareSize(held('BNB', 'long', 0.001, 100_000, 10), 0.5), 0.001);
}

{
  // 20. leverage up to 1000x
  const a = must(place(newAccount(100_000), { coin: 'BNB', side: 'long', type: 'market', size: 1, leverage: 1_000 }, 100_000, T));
  check('1000x: margin is a thousandth of the value', a.positions.BNB.margin, 100);
  check('1000x: the position remembers it', leverageOf(a.positions.BNB), 1_000);
  check('the highest is 1000x', MAX_LEVERAGE, 1_000);
  check('1001x is refused', place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size: 1, leverage: 1_001 }, 100_000, T).error, 'Leverage goes from 1x to 1000x.');
  check('a new 1000x position is not liquidated where it stands', advance(a, 'BNB', 100_000, 100_000, T + 1).acc.positions.BNB != null, true);
  // adding at another leverage: the two together
  const b = must(place(a, { coin: 'BNB', side: 'long', type: 'market', size: 1, leverage: 10 }, 100_000, T + 1));
  check('adding at 10x to a 1000x position: value over what was set aside', leverageOf(b.positions.BNB), 200_000 / (100 + 10_000));
  check('profit in % is counted on what was set aside', initialMargin(b.positions.BNB), 10_100);
}

{
  // 21. funding: `rate` of the position's value at the mark price; longs pay when it is above zero
  const open = (side: 'long' | 'short', start = 10_000) => must(place({ ...newAccount(start), fees: false }, { coin: 'BNB', side, type: 'market', size: 1, leverage: 20 }, 100_000, T));
  let a = open('long');
  const liq0 = liqPrice(a.positions.BNB);
  let r = applyFunding(a, 'BNB', 0.0001, 101_000, T + 1_000);
  a = r.acc;
  check('a long pays 0.01% of its value at the mark price', a.balance, 10_000 - 10.1);
  check('…out of the free balance: the margin and the liquidation price stay', [a.positions.BNB.margin, liqPrice(a.positions.BNB)], [5_000, liq0]);
  check('…as a line of its own in the history', [a.fills[1].how, a.fills[1].effect, a.fills[1].fee, a.fills[1].price, a.fills[1].pnl], ['funding', 'funding', 10.1, 101_000, undefined]);
  check('…and an event', r.events.length, 1);
  check('the same payment is not made twice', applyFunding(a, 'BNB', 0.0001, 101_000, T + 1_000).acc, a);
  check('nor one from before the position was opened', applyFunding(a, 'BNB', 0.0001, 101_000, T - 5).acc, a);
  a = applyFunding(a, 'BNB', -0.0002, 100_000, T + 2_000).acc;
  check('below zero a long receives', a.balance, 10_000 - 10.1 + 20);
  check('funding so far, on the position', a.positions.BNB.funding, 10.1 - 20);
  check('funding in the numbers: its own total, part of realised, not a fee, not a closed trade', [stats(a).funding, stats(a).realised, stats(a).fees, stats(a).closed], [10.1 - 20, 20 - 10.1, 0, 0]);
  conserved('funding', a);
  const s = applyFunding(open('short'), 'BNB', 0.0001, 100_000, T + 1_000).acc;
  check('a short receives what a long pays', s.balance, 10_010);
  check('no position: nothing', applyFunding(newAccount(), 'BNB', 0.0001, 100_000, T + 1).events.length, 0);
  // the free balance cannot cover it: the rest comes out of the position's margin, and liquidation comes closer
  let tight = open('long', 5_004);
  tight = applyFunding(tight, 'BNB', 0.0001, 100_000, T + 1_000).acc;
  check('free balance 4, funding 10: 6 from the margin', [tight.balance, tight.positions.BNB.margin], [4_994, 4_994]);
  check('…which moves the liquidation price closer', liqPrice(tight.positions.BNB) > liq0, true);
  check('…by exactly the margin taken', liqPrice(tight.positions.BNB), (100_000 - 4_994) / (1 - 0.004));
  conserved('funding from margin', tight);
  // adding to a position does not make it owe old payments again
  let add = applyFunding(open('long', 20_000), 'BNB', 0.0001, 100_000, T + 1_000).acc;
  add = must(place(add, { coin: 'BNB', side: 'long', type: 'market', size: 1, leverage: 20 }, 100_000, T + 1_500));
  check('after adding: an old payment is still not made again', applyFunding(add, 'BNB', 0.0001, 100_000, T + 1_000).acc, add);
  check('…and the next one is on the whole position', applyFunding(add, 'BNB', 0.0001, 100_000, T + 2_000).acc.fills.at(-1)?.fee, 20);
}

{
  // 22. liquidations go by the mark price, orders by the traded price
  let a = must(place({ ...newAccount(100_000), fees: false }, { coin: 'BNB', side: 'long', type: 'market', size: 5, leverage: 100, sl: 99_800 }, 100_000, T));
  const liq = liqPrice(a.positions.BNB);
  check('the traded price alone does not liquidate (a wick below the liquidation price)', advance({ ...a, positions: { BNB: { ...a.positions.BNB, sl: undefined } } }, 'BNB', 100_000, liq - 50, T + 1, false, 'orders').acc.positions.BNB != null, true);
  check('the mark price alone does not fire a stop loss', advance(a, 'BNB', 100_000, 99_700, T + 1, false, 'liq').acc.positions.BNB != null, true);
  const viaStop = advance(a, 'BNB', 100_000, 99_700, T + 1, false, 'orders').acc;
  check('the traded price fires the stop loss', [viaStop.positions.BNB, viaStop.fills[1].how, viaStop.fills[1].price], [undefined, 'sl', 99_800]);
  const viaMark = advance(a, 'BNB', 100_000, liq - 50, T + 1, false, 'liq').acc;
  check('the mark price liquidates', [viaMark.positions.BNB, viaMark.fills[1].how, viaMark.fills[1].price], [undefined, 'liq', liq]);
  a = advance(a, 'BNB', 100_000, 100_400, T + 1, false, 'orders').acc;
  check('nothing reached: nothing happens', a.fills.length, 1);

  // catching up with both: the traded price's candles for orders, the mark price's for liquidations, funding when it was due
  const flat = { ...newAccount(100_000), fees: false };
  let c = must(place(flat, { coin: 'BNB', side: 'long', type: 'market', size: 5, leverage: 100 }, 100_000, T));
  const bars = [
    { time: T + 60_000, open: 100_000, high: 100_050, low: 99_000, close: 99_900 },
    { time: T + 120_000, open: 99_900, high: 100_500, low: 99_900, close: 100_400 },
  ];
  const calm = [
    { time: T + 60_000, open: 100_000, high: 100_020, low: 99_600, close: 99_900 },
    { time: T + 120_000, open: 99_900, high: 100_450, low: 99_900, close: 100_400 },
  ];
  check('caught up by traded prices only: the wick liquidates', replay(c, 'BNB', 100_000, bars).acc.positions.BNB, undefined);
  const kept = replay(c, 'BNB', 100_000, bars, { mark: { from: 100_000, bars: calm } });
  check('with the mark price’s candles: the wick did not reach it there, the position lives', kept.acc.positions.BNB != null, true);
  check('…and the traded price carries on from the last candle', kept.price, 100_400);
  const wild = replay(c, 'BNB', 100_000, calm, { mark: { from: 100_000, bars } });
  check('the mark price went through it: liquidated, at the liquidation price', [wild.acc.positions.BNB, wild.acc.fills[1].price], [undefined, liqPrice(c.positions.BNB)]);
  const paid = replay(c, 'BNB', 100_000, calm, { mark: { from: 100_000, bars: calm }, funding: [{ time: T + 90_000, rate: 0.0001, price: 99_950 }, { time: T + 500_000, rate: 0.0001 }] });
  check('funding during the time away is paid when it was due, at its mark price', [paid.acc.fills[1].how, paid.acc.fills[1].ts, paid.acc.fills[1].fee], ['funding', T + 90_000, 5 * 99_950 * 0.0001]);
  check('…one after the last candle too, at the last mark price known', [paid.acc.fills[2].ts, paid.acc.fills[2].fee], [T + 500_000, 5 * 100_400 * 0.0001]);
  // a limit order filled during the time away pays the funding that came after it, not the one before
  let o = must(place(flat, { coin: 'BNB', side: 'long', type: 'limit', price: 99_700, size: 1, leverage: 10 }, 100_000, T));
  o = replay(o, 'BNB', 100_000, calm, { funding: [{ time: T + 30_000, rate: 0.0001 }, { time: T + 110_000, rate: 0.0001 }] }).acc;
  check('filled at its price while away', [o.positions.BNB?.entry, o.fills[0].ts], [99_700, T + 60_000]);
  check('pays only the funding after it was opened', o.fills.filter((f) => f.how === 'funding').map((f) => f.ts), [T + 110_000]);
  conserved('catch-up with funding', o);
}

{
  // 23. a market order goes through the order book
  const asks: [number, number][] = [[100, 1], [101, 2], [102, 5]];
  const bids: [number, number][] = [[99, 1], [98, 1]];
  const bookPrice = (levels: [number, number][], size: number) => bookTake(levels, size)?.price;
  check('less than the best offer: the best price', bookTake(asks, 0.5), { size: 0.5, price: 100 });
  check('two levels: the average of what was taken', bookPrice(asks, 2), 100.5);
  check('the whole book', bookPrice(asks, 8), 812 / 8);
  // (past the last level: as much per step of price as the far half of what is shown, here 5 between 101 and 102)
  check('more than the book shows: on as deep as its far half', bookTake(asks, 10), { size: 10, price: (812 + 2 * 102.2) / 10 });
  check('a sale goes down the bids', bookPrice(bids, 3), (197 + 97.75) / 3);
  check('an empty book: nothing', bookTake([], 1), undefined);
  // the exchange stops a market order a set distance from the best price and cancels what is left
  check('1% from the best price: only the levels within it', bookTake(asks, 8, 0.01), { size: 3, price: 302 / 3 });
  check('a book that ends before the 5% band: on as deep as shown, up to the band, the rest unfilled', [+(bookTake(asks, 100, 0.05)?.size ?? 0).toFixed(6), +(bookTake(asks, 100, 0.05)?.price ?? 0).toFixed(6)], [23, +((812 + 15 * 103.5) / 23).toFixed(6)]);
  // a book that is thin at the price and thick further out is carried on at the thick part's depth, not the average
  const thin: [number, number][] = [[100, 1], [101, 1], [102, 1], [103, 9], [104, 9]];
  check('thin at the price, thick behind: the far half counts (9 a step, not 5)', bookTake(thin, 30), { size: 30, price: (100 + 101 + 102 + 9 * 103 + 9 * 104 + 9 * 104.5) / 30 });
  // a finer book carried on with a wider one (Hyperliquid shows 20 levels at a time)
  check('a wider book adds what lies beyond the finer one: asks', deepen([[100, 1], [101, 2]], [[100, 1], [110, 6], [120, 4]], false), [[100, 1], [101, 2], [105.5, 4], [115, 4]]);
  check('…and bids', deepen([[99, 1], [98, 2]], [[90, 5], [80, 3]], true), [[99, 1], [98, 2], [94, 2], [85, 3]]);
  check('a wider book that shows nothing more adds nothing', deepen([[100, 1], [101, 2]], [[100, 1], [110, 2]], false), [[100, 1], [101, 2]]);
  check('a sale stops at the band below', bookTake(bids, 5, 0.005), { size: 1, price: 99 });
  check('within the band nothing changes', bookTake(asks, 2, 0.05), { size: 2, price: 100.5 });
  const a = must(place({ ...newAccount(), fees: false }, { coin: 'BTC', side: 'long', type: 'market', size: 2, leverage: 10 }, 99.5, T, bookPrice(asks, 2)));
  check('the position’s entry is what the book gave', a.positions.BTC.entry, 100.5);
  check('…so it starts a little under water at the price showing', unrealised(a.positions.BTC, 99.5), -2);
  const c = must(closePosition(a, 'BTC', 99.5, T + 1, 1, bookPrice(bids, 2)));
  check('closing sells into the bids', [c.fills[1].price, c.fills[1].pnl], [98.5, -4]);
  const l = must(place({ ...newAccount(), fees: false }, { coin: 'BTC', side: 'long', type: 'limit', price: 100.2, size: 2, leverage: 10 }, 99.5, T, bookPrice(asks, 2)));
  check('a limit that trades at once never pays more than its price', l.positions.BTC.entry, 100.2);
  check('without a book: the price showing', must(place({ ...newAccount(), fees: false }, { coin: 'BTC', side: 'long', type: 'market', size: 2, leverage: 10 }, 99.5, T)).positions.BTC.entry, 99.5);
}

{
  // 24. the tables shipped with the terminal (src/data/margin.json): well formed
  const data = JSON.parse(readFileSync(new URL('../src/data/margin.json', import.meta.url), 'utf8')) as Record<string, { tables: [number | null, number, number, number][][]; symbols: Record<string, number[]> }>;
  let gaps = 0;
  let order = 0;
  let over = 0;
  let lost = 0;
  let count = 0;
  for (const venue of ['binance', 'bybit', 'hyperliquid']) {
    for (const rows of data[venue].tables) {
      count++;
      rows.forEach(([cap, rate, cum, maxLev], i) => {
        // keeping margin is always less than setting it aside at the highest leverage: a new position is never liquidated at once
        if (!(rate > 0) || !(maxLev >= 1) || rate >= 1 / maxLev + 1e-9) over++;
        const next = rows[i + 1];
        if (!next) return void (cap !== null && order++);
        if (cap === null || (next[0] !== null && next[0] <= cap)) return void order++;
        // the steps meet: a position just past a step owes no jump in margin
        if (Math.abs(cap * rate - cum - (cap * next[1] - next[2])) > Math.max(1, cap * 1e-6)) gaps++;
      });
    }
    for (const row of Object.values(data[venue].symbols)) if (!data[venue].tables[row[0]]) lost++;
  }
  check('margin tables: there are some', count > 100 && data.binance.symbols.BTCUSDT != null && data.bybit.symbols.BTCUSDT != null, true);
  check('margin tables: steps in order, the last without end', order, 0);
  check('margin tables: steps meet', gaps, 0);
  check('margin tables: maintenance below initial margin everywhere', over, 0);
  check('margin tables: every contract has its table', lost, 0);
}

{
  // 25. a long random run: the wallet always adds up, margin never exceeds it, nothing goes negative
  let seed = 42;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  let a = newAccount();
  let px = 50_000;
  let bad = 0;
  for (let i = 0; i < 20_000; i++) {
    const next = Math.max(1_000, px * (1 + (rnd() - 0.5) * 0.02));
    a = advance(a, 'BTC', px, next, T + i).acc;
    px = next;
    const k = rnd();
    const side = rnd() < 0.5 ? 'long' : 'short';
    const size = (rnd() * 2_000 + 10) / px;
    const lev = Math.ceil(rnd() * 50);
    let r: Result | null = null;
    if (k < 0.1) r = place(a, { coin: 'BTC', side, type: 'market', size, leverage: lev }, px, T + i);
    else if (k < 0.2) r = place(a, { coin: 'BTC', side, type: 'limit', price: px * (side === 'long' ? 0.99 : 1.01), size, leverage: lev, reduceOnly: rnd() < 0.2 }, px, T + i);
    else if (k < 0.25) r = place(a, { coin: 'BTC', side, type: 'stop', price: px * (side === 'long' ? 1.01 : 0.99), size, leverage: lev }, px, T + i);
    else if (k < 0.3 && a.positions.BTC) r = setTpSl(a, 'BTC', a.positions.BTC.side === 'long' ? { tp: px * 1.02, sl: px * 0.985 } : { tp: px * 0.98, sl: px * 1.015 }, px);
    else if (k < 0.33 && a.positions.BTC) r = closePosition(a, 'BTC', px, T + i, rnd() < 0.5 ? 1 : 0.5);
    else if (k < 0.35 && a.orders.length) r = cancelOrder(a, a.orders[0].id);
    else if (k < 0.352) r = addFunds(a);
    if (r) a = r.acc;
    const sum = a.start + a.fills.reduce((n, f) => n + (f.pnl ?? 0) - f.fee, 0);
    if (a.fills.length < 500 && !near(a.balance, sum, 1e-9)) bad++;
    if (a.balance < 0 || usedMargin(a) > a.balance * (1 + 1e-9) || Object.values(a.positions).some((p) => !(p.size > 0) || !(p.margin > 0))) bad++;
  }
  check('random run: nothing inconsistent', bad, 0);
  check('random run: it did trade', a.fills.length > 100, true);
}

{
  // 26. the same on Binance's table: any leverage up to 1000x, positions of every size, funding, and
  // liquidations by a mark price that is not quite the traded price
  let seed = 99;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  let a = newAccount(1_000_000);
  let px = 100_000;
  let mark = px;
  let bad = 0;
  let liqs = 0;
  for (let i = 0; i < 20_000; i++) {
    const next = Math.max(1_000, px * (1 + (rnd() - 0.5) * 0.004));
    const nextMark = next * (1 + (rnd() - 0.5) * 0.0004);
    const before = a.fills.length;
    a = advance(a, 'BNB', px, next, T + i, false, 'orders').acc;
    if (a.fills.slice(before).some((f) => f.how === 'liq')) bad++; // the traded price must never liquidate here
    a = advance(a, 'BNB', mark, nextMark, T + i, false, 'liq').acc;
    liqs += a.fills.slice(before).filter((f) => f.how === 'liq').length;
    px = next;
    mark = nextMark;
    const k = rnd();
    const side = rnd() < 0.5 ? 'long' : 'short';
    const size = 10 ** (2 + rnd() * 4) / px;
    const lev = Math.ceil(rnd() ** 3 * 1_000);
    let r: Result | null = null;
    if (k < 0.1) r = place(a, { coin: 'BNB', side, type: 'market', size, leverage: lev }, px, T + i, px * (side === 'long' ? 1.0001 : 0.9999));
    else if (k < 0.2) r = place(a, { coin: 'BNB', side, type: 'limit', price: px * (side === 'long' ? 0.998 : 1.002), size, leverage: lev, reduceOnly: rnd() < 0.2 }, px, T + i);
    else if (k < 0.25) r = place(a, { coin: 'BNB', side, type: 'stop', price: px * (side === 'long' ? 1.002 : 0.998), size, leverage: lev }, px, T + i);
    else if (k < 0.3 && a.positions.BNB) r = setTpSl(a, 'BNB', a.positions.BNB.side === 'long' ? { tp: px * 1.004, sl: px * 0.997 } : { tp: px * 0.996, sl: px * 1.003 }, px);
    else if (k < 0.33 && a.positions.BNB) r = closePosition(a, 'BNB', px, T + i, rnd() < 0.5 ? 1 : 0.5, px * (a.positions.BNB.side === 'long' ? 0.9999 : 1.0001));
    else if (k < 0.35 && a.orders.length) r = cancelOrder(a, a.orders[0].id);
    else if (k < 0.4) r = applyFunding(a, 'BNB', (rnd() - 0.4) * 0.002, mark, T + i);
    else if (k < 0.401) r = addFunds(a, 100_000);
    if (r) a = r.acc;
    const sum = a.start + a.fills.reduce((n, f) => n + (f.pnl ?? 0) - f.fee, 0);
    if (a.fills.length < 500 && !near(a.balance, sum, 1e-9)) bad++;
    if (a.balance < 0 || usedMargin(a) > a.balance * (1 + 1e-9) || Object.values(a.positions).some((p) => !(p.size > 0) || !(p.margin >= 0))) bad++;
    // a position that is still open has more left than it has to keep (or the mark price would have closed it)
    const p = a.positions.BNB;
    if (p && p.margin + unrealised(p, mark) < maintenance(p, mark) * (1 - 1e-9) && liqPrice(p) > 0 && (p.side === 'long' ? mark > liqPrice(p) : mark < liqPrice(p))) bad++;
  }
  check('random run on Binance’s table: nothing inconsistent', bad, 0);
  check('random run on Binance’s table: it traded, and positions were liquidated', a.fills.length >= 500 && liqs > 20, true);
}

{
  // 27. the open loss: a position that opens at a worse price than the mark price sets the difference aside
  //     on top of its margin (Binance: cost = initial margin + open loss), so it starts with all of its room
  const mark = 100_000;
  const r = place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size: 0.5, leverage: 1000 }, 100_020, T, 100_060, mark);
  const a = must(r);
  const p = a.positions.BNB;
  check('a 1000x long filled 60 above the mark price: margin is the 1000th of its value plus the open loss', p.margin, (0.5 * 100_060) / 1000 + 0.5 * 60);
  check('profit in % is still counted on the 1000th alone', initialMargin(p), (0.5 * 100_060) / 1000);
  check('and its leverage is still 1000x', leverageOf(p), 1000);
  check('without the open loss it would be liquidated the moment it opens (its liquidation price is above the mark price)', liqPrice(held('BNB', 'long', 0.5, 100_060, 1000)) > mark, true);
  check('with it, it is not', advance(a, 'BNB', mark, mark, T + 1, false, 'liq').acc.positions.BNB != null, true);
  check('it is liquidated where a long opened AT the mark price would be', Math.abs(liqPrice(p) - liqPrice(held('BNB', 'long', 0.5, mark, 1000))) < 0.1, true);
  check('that is below the mark price: room to breathe', liqPrice(p) < mark - 30, true);
  check('at that price it has exactly what it has to keep', meets(p), true);
  const gone = advance(a, 'BNB', mark, liqPrice(p) - 1, T + 2, false, 'liq').acc;
  check('the mark price falling there liquidates it', gone.positions.BNB, undefined);
  check('and the margin with its open loss is what it cost', gone.balance, START_BALANCE - 0.5 * 100_060 * 0.0005 - p.margin);
  conserved('open loss, liquidated', gone);

  const sh = must(place(newAccount(), { coin: 'BNB', side: 'short', type: 'market', size: 0.5, leverage: 1000 }, 99_980, T, 99_940, mark)).positions.BNB;
  check('a short filled 60 below the mark price: the same', sh.margin, (0.5 * 99_940) / 1000 + 0.5 * 60);
  check('its liquidation price is above the mark price', liqPrice(sh) > mark + 30, true);
  const better = must(place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size: 0.5, leverage: 1000 }, 100_000, T, 99_990, mark)).positions.BNB;
  check('a long filled below the mark price has no open loss', better.margin, (0.5 * 99_990) / 1000);
  const noMark = must(place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size: 0.5, leverage: 1000 }, 100_000, T, 100_030)).positions.BNB;
  check('a market without a mark price: measured by the price showing', noMark.margin, (0.5 * 100_030) / 1000 + 0.5 * 30);

  const more = must(place(a, { coin: 'BNB', side: 'long', type: 'market', size: 0.5, leverage: 1000 }, 100_020, T + 3, 100_080, mark)).positions.BNB;
  check('adding to it: the second order sets its own open loss aside too', more.margin, p.margin + (0.5 * 100_080) / 1000 + 0.5 * 80);
  check('the leverage of the two together is still 1000x', leverageOf(more), 1000);

  // an order that fills later is measured by the mark price of that moment
  const waiting = must(place(newAccount(), { coin: 'BNB', side: 'long', type: 'stop', price: 100_100, size: 0.5, leverage: 1000 }, 100_000, T));
  const filled = advance(waiting, 'BNB', 100_000, 100_100, T + 4, false, 'orders', 100_050).acc.positions.BNB;
  check('a stop that fills 50 above the mark price sets that aside', filled.margin, (0.5 * 100_100) / 1000 + 0.5 * 50);
}

{
  // 28. the most the balance covers, sized at the price showing, still goes through when the order book
  //     gives a worse price (or there is an open loss): it is cut to what the balance covers
  const last = 100_000;
  const size = (maxValue(START_BALANCE, 1000, 0.0005) * 0.9995) / last;
  const r = place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size, leverage: 1000 }, last, T, 100_080, 99_990);
  check('100% of the balance at 1000x, filled 0.08% higher: no refusal', r.error, undefined);
  const a = r.acc;
  const p = a.positions.BNB;
  const per = 100_080 * (1 / 1000 + 0.0005) + 90;
  check('its size is what the balance covers at the price it got, in the market’s steps', p.size, toStep(START_BALANCE / per, 0.001));
  check('nothing is owed: margin and fee fit the wallet', usedMargin(a) <= a.balance * (1 + 1e-9), true);
  check('and nearly all of it is used', available(a) < 1, true);
  check('it is not liquidated at the mark price it opened at', advance(a, 'BNB', 99_990, 99_990, T + 1, false, 'liq').acc.positions.BNB != null, true);
  conserved('cut to fit', a);
  check('an order the balance does not cover at the price showing is still refused', place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size: size * 2, leverage: 1000 }, last, T, 100_080, 99_990).error?.startsWith('Not enough balance'), true);
  check('with more money the same press works again (10,000 more, twice the size)', place(must(addFunds(newAccount())), { coin: 'BNB', side: 'long', type: 'market', size: size * 2, leverage: 1000 }, last, T, 100_150, 99_990).error, undefined);

  // a waiting order sized for the whole balance at its own price: filled, not cancelled, when the mark price is a little lower then
  const lim = must(place(newAccount(), { coin: 'BNB', side: 'long', type: 'limit', price: 99_000, size: (maxValue(START_BALANCE, 100, 0.0002) * 0.9995) / 99_000, leverage: 100 }, last, T));
  const got = advance(lim, 'BNB', last, 98_900, T + 2, false, 'orders', 98_990);
  check('a limit for the whole balance fills when the mark price is below it', got.acc.positions.BNB != null && !got.events.some((e) => e.kind === 'cancelled'), true);
  check('and what it needs fits the wallet', usedMargin(got.acc) <= got.acc.balance * (1 + 1e-9), true);
}

{
  // 29. cross margin: the whole balance stands behind the position
  const now: Record<string, number> = {};
  setPrices((c) => now[c]);
  now.BNB = 100_000;
  const a = must(place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size: 5, leverage: 100, cross: true }, 100_000, T));
  const p = a.positions.BNB;
  check('cross: the position is one', p.cross, true);
  check('cross: it takes its value ÷ leverage from the free balance', p.margin, 5_000);
  check('cross: what is free after it', available(a), 10_000 - 250 - 5_000);
  // Binance's formula with the wallet in place of the position's own margin: (value − wallet − cum) / (size × (1 − rate))
  const liq = liqPrice(p, a);
  check('cross: its liquidation price is worked out from the whole balance', liq, (500_000 - 9_750 - 300) / (5 * 0.995));
  check('cross: isolated, the same position would go much sooner', liqPrice({ ...p, cross: undefined }), (500_000 - 5_000 - 300) / (5 * 0.995));
  check('cross: at that price the balance with its loss is exactly what it has to keep', near(a.balance + unrealised(p, liq), maintenance(p, liq), 1e-9), true);
  check('cross: the order form’s estimate is that same price', liqPriceNew(newAccount(), { coin: 'BNB', side: 'long', size: 5, entry: 100_000, lev: 100, cross: true }, 250), liq);
  check('…and for isolated the form’s estimate is the isolated price', liqPriceNew(newAccount(), { coin: 'BNB', side: 'long', size: 5, entry: 100_000, lev: 100 }, 250), (500_000 - 5_000 - 300) / (5 * 0.995));
  const small = must(place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size: 0.05, leverage: 100, cross: true }, 100_000, T));
  check('cross: a long worth less than the balance cannot be liquidated', liqPrice(small.positions.BNB, small), 0);
  const sh = must(place(newAccount(), { coin: 'BNB', side: 'short', type: 'market', size: 5, leverage: 100, cross: true }, 100_000, T));
  check('cross: a short’s is above, as far away', liqPrice(sh.positions.BNB, sh), (500_000 + 9_750 + 300) / (5 * 1.005));

  now.BNB = 98_600;
  check('cross: it can lose more than its own margin', openPnl(p, 98_600), -7_000);
  check('cross: the account is worth the balance with all of that loss', equity(a, (c) => now[c]), 2_750);
  check('cross: the loss counts against what is free', available(a), 0);
  now.BNB = 101_000;
  check('cross: profit counts towards what is free', available(a), 9_750 - 5_000 + 5_000);
  const closed = must(closePosition(a, 'BNB', 98_600, T + 3));
  check('cross: closing with a loss bigger than its margin takes all of that loss', closed.fills[1].pnl, -7_000);
  check('…from the balance', closed.balance, 9_750 - 7_000 - 5 * 98_600 * 0.0005);
  conserved('cross, closed at a loss', closed);

  now.BNB = 100_000;
  check('cross: still open just above its liquidation price', advance(a, 'BNB', 100_000, liq + 1, T + 1).acc.positions.BNB != null, true);
  const gone = advance(a, 'BNB', 100_000, liq - 1, T + 2);
  check('cross: liquidated when the price gets there', gone.acc.positions.BNB, undefined);
  check('cross: at that price', [gone.acc.fills[1].how, gone.acc.fills[1].price], ['liq', liq]);
  check('cross: and the balance is gone (Binance’s fee is more than what was left)', gone.acc.balance, 0);
  conserved('cross liquidation', gone.acc);

  // an isolated position next to it keeps its own money
  now.DOGE = 0.5;
  let b = must(place(newAccount(), { coin: 'DOGE', side: 'long', type: 'market', size: 4_000, leverage: 10 }, 0.5, T));
  b = must(place(b, { coin: 'BNB', side: 'long', type: 'market', size: 5, leverage: 100, cross: true }, 100_000, T));
  check('next to an isolated position: the cross balance is the wallet without that one’s margin', crossWallet(b), 10_000 - 1 - 250 - 200);
  const liqB = liqPrice(b.positions.BNB, b);
  check('…and that is what the cross liquidation price is worked out from', liqB, (500_000 - 9_549 - 300) / (5 * 0.995));
  const afterB = advance(b, 'BNB', 100_000, liqB - 1, T + 1).acc;
  check('a cross liquidation leaves the isolated position open', afterB.positions.DOGE != null && afterB.positions.BNB == null, true);
  check('…with its margin still in the wallet', afterB.balance, 200);
  conserved('cross liquidation next to isolated', afterB);

  // two cross positions stand behind each other
  now.BNB = 100_000;
  now.BYB = 2_000;
  let c = must(place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size: 2, leverage: 100, cross: true }, 100_000, T));
  c = must(place(c, { coin: 'BYB', side: 'short', type: 'market', size: 50, leverage: 50, cross: true }, 2_000, T));
  const wallet = 10_000 - 100 - 55;
  check('two cross positions: one’s liquidation price counts what the other has to keep', liqPrice(c.positions.BNB, c), (200_000 - (wallet - 500)) / (2 * 0.996));
  now.BYB = 2_100;
  check('…and the other’s loss brings it closer', liqPrice(c.positions.BNB, c), (200_000 - (wallet - 5_000 - 525)) / (2 * 0.996));
  now.BYB = 2_000;
  const lb = liqPrice(c.positions.BYB, c);
  check('the short’s own: the balance minus what the long has to keep', lb, (100_000 + wallet - 800) / (50 * 1.005));
  const both = advance(c, 'BYB', 2_000, lb + 1, T + 5);
  check('one market running there closes every cross position', Object.keys(both.acc.positions).length, 0);
  check('…the one that set it off first, the other at its price right now', both.acc.fills.slice(-2).map((f) => `${f.coin} ${f.how} ${f.price}`), [`BYB liq ${lb}`, 'BNB liq 100000']);
  check('…and nothing is left', both.acc.balance, 0);
  conserved('two cross positions liquidated', both.acc);
  // the price jumping far past: the cross balance is all that can be lost
  const jumped = advance(c, 'BYB', 2_000, 3_000, T + 5, true).acc;
  check('a jump past the liquidation price cannot lose more than the balance', jumped.balance, 0);
  conserved('cross liquidation after a jump', jumped);

  // what a cross liquidation costs follows the exchange, as an isolated one does
  now.HYP = 1_000;
  const h = must(place(newAccount(), { coin: 'HYP', side: 'long', type: 'market', size: 100, leverage: 20, cross: true }, 1_000, T));
  const lh = liqPrice(h.positions.HYP, h);
  check('Hyperliquid cross: liquidation price', lh, (100_000 - 9_955) / (100 * 0.99));
  check('Hyperliquid cross: what is left after its fee comes back', advance(h, 'HYP', 1_000, lh - 0.01, T + 1).acc.balance, 100 * lh * 0.01 - 100 * lh * 0.00045);

  // waiting cross orders go with a cross liquidation; an isolated one stays
  let w = must(place(a, { coin: 'BNB', side: 'long', type: 'limit', price: 90_000, size: 0.01, leverage: 100, cross: true }, 100_000, T));
  w = must(place(w, { coin: 'DOGE', side: 'long', type: 'limit', price: 0.4, size: 100, leverage: 10 }, 0.5, T));
  const wl = advance(w, 'BNB', 100_000, liq - 1, T + 2);
  check('a cross liquidation cancels the waiting cross order, not the isolated one', wl.acc.orders.map((o) => o.coin), ['DOGE']);
  check('…and says so', wl.events.filter((e) => e.kind === 'cancelled').length, 1);
  // a waiting cross order opens a cross position
  now.BYB = 2_000;
  const wo = advance(must(place(newAccount(), { coin: 'BYB', side: 'long', type: 'limit', price: 1_900, size: 1, leverage: 10, cross: true }, 2_000, T)), 'BYB', 2_000, 1_890, T + 1).acc;
  check('a waiting cross order opens a cross position', wo.positions.BYB.cross, true);

  // a market keeps the mode of the position open in it
  const add = must(place(a, { coin: 'BNB', side: 'long', type: 'market', size: 0.1, leverage: 100 }, 100_000, T + 1)).positions.BNB;
  check('an isolated order into a cross position adds to it as cross', [add.cross, add.margin], [true, 5_100]);
  const iso = must(place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size: 0.1, leverage: 100 }, 100_000, T));
  check('a cross order into an isolated position stays isolated', must(place(iso, { coin: 'BNB', side: 'long', type: 'market', size: 0.1, leverage: 100, cross: true }, 100_000, T + 1)).positions.BNB.cross, undefined);

  // the open loss: the order has to be able to pay for it, but it is not set aside
  const ol = must(place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size: 0.5, leverage: 1000, cross: true }, 100_020, T, 100_060, 100_000)).positions.BNB;
  check('cross: the open loss is not added to its margin', ol.margin, (0.5 * 100_060) / 1000);
  now.BNB = 99_990;
  const size = (maxValue(START_BALANCE, 1000, 0.0005) * 0.9995) / 100_000;
  const full = place(newAccount(), { coin: 'BNB', side: 'long', type: 'market', size, leverage: 1000, cross: true }, 100_000, T, 100_080, 99_990);
  check('cross: 100% of the balance at 1000x, filled 0.08% higher: no refusal', full.error, undefined);
  check('…cut to what the balance covers there', full.acc.positions.BNB.size, toStep(START_BALANCE / (100_080 * (1 / 1000 + 0.0005) + 90), 0.001));
  check('…nothing is left free', available(full.acc) < 1, true);
  check('…and it is not liquidated at the mark price it opened at', advance(full.acc, 'BNB', 99_990, 99_990, T + 1, false, 'liq').acc.positions.BNB != null, true);
  now.BNB = 100_000;

  // funding comes out of the cross balance, the position's margin stays what it is
  const f = must(applyFunding(a, 'BNB', 0.0001, 100_000, T + 10));
  check('cross funding: paid from the balance', f.balance, 9_750 - 50);
  check('cross funding: the margin stays', f.positions.BNB.margin, 5_000);
  check('a saved cross position comes back as one', reviveAccount(JSON.parse(JSON.stringify(a)))?.positions.BNB.cross, true);
}

{
  // 30. a long random run with cross and isolated positions in two markets: the wallet always adds up,
  //     nothing goes negative, and a cross liquidation leaves no cross position behind
  const now: Record<string, number> = { BTC: 50_000, BNB: 100_000 };
  setPrices((c) => now[c]);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  let a = newAccount();
  let bad = 0;
  let liqs = 0;
  for (let i = 0; i < 20_000; i++) {
    for (const coin of ['BTC', 'BNB']) {
      const next = Math.max(1_000, now[coin] * (1 + (rnd() - 0.5) * 0.02));
      const r = advance(a, coin, now[coin], next, T + i);
      now[coin] = next;
      if (r.events.some((e) => e.kind === 'fill' && e.fill.how === 'liq' && r.acc.fills.length && a.positions[e.fill.coin]?.cross)) {
        liqs++;
        if (Object.values(r.acc.positions).some((p) => p.cross) || r.acc.orders.some((o) => o.cross)) bad++;
      }
      a = r.acc;
    }
    const coin = rnd() < 0.5 ? 'BTC' : 'BNB';
    const px = now[coin];
    const k = rnd();
    const side = rnd() < 0.5 ? 'long' : 'short';
    // (positions several times the balance, so cross ones do get liquidated)
    const size = Math.max(0.001, (rnd() * a.balance * 8 + 10) / px);
    const lev = Math.ceil(rnd() * 200);
    const cross = rnd() < 0.6;
    let r: Result | null = null;
    if (k < 0.1) r = place(a, { coin, side, type: 'market', size, leverage: lev, cross }, px, T + i, px * (side === 'long' ? 1.0004 : 0.9996), px);
    else if (k < 0.2) r = place(a, { coin, side, type: 'limit', price: px * (side === 'long' ? 0.99 : 1.01), size, leverage: lev, cross, reduceOnly: rnd() < 0.2 }, px, T + i);
    else if (k < 0.25) r = place(a, { coin, side, type: 'stop', price: px * (side === 'long' ? 1.01 : 0.99), size, leverage: lev, cross }, px, T + i);
    else if (k < 0.33 && a.positions[coin]) r = closePosition(a, coin, px, T + i, rnd() < 0.5 ? 1 : 0.5);
    else if (k < 0.35 && a.orders.length) r = cancelOrder(a, a.orders[0].id);
    else if (k < 0.36 && a.positions[coin]) r = applyFunding(a, coin, (rnd() - 0.5) * 0.002, px, T + i);
    else if (k < 0.4 && a.balance < 500) r = addFunds(a);
    if (r) a = r.acc;
    const sum = a.start + a.fills.reduce((n, f) => n + (f.pnl ?? 0) - f.fee, 0);
    if (a.fills.length < 500 && !near(a.balance, sum, 1e-9)) bad++;
    if (!(a.balance >= 0) || !(available(a) >= 0) || !(equity(a, (c) => now[c]) >= -1e-6) || Object.values(a.positions).some((p) => !(p.size > 0) || !(p.margin >= 0) || !isFinite(liqPrice(p, a)))) bad++;
  }
  check('cross random run: nothing inconsistent', bad, 0);
  check('cross random run: it did trade, and cross positions were liquidated', [a.fills.length > 100, liqs > 3], [true, true]);
  setPrices(() => undefined);
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
