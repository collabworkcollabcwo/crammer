/**
 * Paper trading: which exchange's rules a market is traded by (see Rules in paperCore.ts).
 *
 * A market is a contract of the exchange its price comes from, and gets that exchange's own numbers:
 * its margin table (src/data/margin.json, rebuilt with `node scripts/margin.mjs`), its fees for an
 * account without a discount, and what a liquidation costs there. A market that is nobody's contract
 * (an index worked out here, a daily exchange rate, a coin that only trades on the spot market) gets the
 * default rules.
 */
import data from '../data/margin.json';
import { DEFAULT_RULES, type Rules, type Tier } from './paperCore';
import { bybitSymbolFor, meta, type Coin } from './symbols';

type Row = [number | null, number, number, number];
interface Tables {
  tables: Row[][];
  symbols: Record<string, number[]>;
}
const src = data as unknown as { at: string; binance: Tables; bybit: Tables; hyperliquid: Tables };
/** the day the exchanges' tables were read */
export const RULES_DATE = src.at;

const built = new Map<string, Tier[]>();
function tiers(venue: 'binance' | 'bybit' | 'hyperliquid', index: number): Tier[] | null {
  const key = `${venue}:${index}`;
  const have = built.get(key);
  if (have) return have;
  const rows = src[venue].tables[index];
  if (!rows?.length) return null;
  const out = rows.map(([cap, rate, cum, maxLev]) => ({ cap: cap ?? Infinity, rate, cum, maxLev }));
  built.set(key, out);
  return out;
}

/** which exchange a market is a contract of */
export type Venue = 'binance' | 'bybit' | 'hyperliquid' | null;
export function venueOf(coin: Coin): Venue {
  const s = meta(coin).src;
  return s === 'binance' || s === 'bybit' || s === 'hyperliquid' ? s : null;
}

const cache = new Map<string, Rules>();
/** The rules a market is traded by. */
export function rulesFor(coin: Coin): Rules {
  const m = meta(coin);
  const key = `${coin}|${m.src}|${m.binance}`;
  const have = cache.get(key);
  if (have) return have;
  let r = DEFAULT_RULES;
  if (m.src === 'binance') {
    const row = src.binance.symbols[m.binance];
    const t = row && tiers('binance', row[0]);
    // USDⓈ-M futures, no discount: 0.05% taker, 0.02% maker; the contract's own liquidation clearance fee
    if (t) r = { venue: 'Binance', tiers: t, taker: 0.0005, maker: 0.0002, liqFee: row[1] > 0 ? row[1] : 'all', step: row[2] || 0, band: row[3] > 0 ? row[3] : DEFAULT_RULES.band };
  } else if (m.src === 'bybit') {
    const row = src.bybit.symbols[bybitSymbolFor(coin) ?? m.bybit];
    const t = row && tiers('bybit', row[0]);
    // perpetuals, no discount: 0.055% taker, 0.02% maker; a liquidated position's left-over margin goes to Bybit's insurance fund
    if (t) r = { venue: 'Bybit', tiers: t, taker: 0.00055, maker: 0.0002, liqFee: 'all', step: row[1] || 0, band: DEFAULT_RULES.band };
  } else if (m.src === 'hyperliquid') {
    const row = src.hyperliquid.symbols[m.hl];
    const t = row && tiers('hyperliquid', row[0]);
    // base rates: 0.045% taker, 0.015% maker; a liquidation is a sale on the order book at the usual fee, and what is left comes back
    if (t) r = { venue: 'Hyperliquid', tiers: t, taker: 0.00045, maker: 0.00015, liqFee: 0.00045, step: row[1] || 0, band: DEFAULT_RULES.band };
  }
  // (a market the table does not know yet keeps the default rules, and is looked up again next time: the list of markets may still be loading)
  if (r !== DEFAULT_RULES) cache.set(key, r);
  return r;
}
