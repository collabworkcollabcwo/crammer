/**
 * Checks of the paper-trading rules (src/lib/paperCore.ts). Run: node scripts/paper-test.ts
 */
import { advance, available, cancelOrder, closePosition, liqPrice, moveOrder, newAccount, place, replay, setTpSl, stats, unrealised, usedMargin, type Account, type Result } from '../src/lib/paperCore.ts';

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
  // 14. a long random run: the wallet always adds up, margin never exceeds it, nothing goes negative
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
    if (r) a = r.acc;
    const sum = a.start + a.fills.reduce((n, f) => n + (f.pnl ?? 0) - f.fee, 0);
    if (a.fills.length < 500 && !near(a.balance, sum, 1e-9)) bad++;
    if (a.balance < 0 || usedMargin(a) > a.balance * (1 + 1e-9) || Object.values(a.positions).some((p) => !(p.size > 0) || !(p.margin > 0))) bad++;
  }
  check('random run: nothing inconsistent', bad, 0);
  check('random run: it did trade', a.fills.length > 100, true);
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
