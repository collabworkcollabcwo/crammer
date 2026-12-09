#!/usr/bin/env node
/**
 * Rebuilds src/data/margin.json: the exchanges' own margin tables, which paper trading uses to work out
 * where a position is liquidated. Exchanges change these tables now and then; run it to stay current:
 *
 *   node scripts/margin.mjs
 *
 * Sources (all public, no key):
 *  - Binance USDⓈ-M: the "Leverage & Margin" tables (position value up to → maintenance margin rate,
 *    maintenance amount, highest leverage) and each contract's liquidation clearance fee
 *  - Bybit linear: the risk limit tables (the same four numbers)
 *  - Hyperliquid (the stock-index markets): each market's margin tiers (lower bound → highest leverage;
 *    the maintenance margin is half the initial margin at that leverage)
 *
 * A table is a list of [value up to (USDT), maintenance margin rate, maintenance amount, highest leverage],
 * smallest first; the last one's "up to" is null (no end). Many contracts share one table, so the file
 * keeps each table once and gives every contract the number of its table, followed by (Binance only) its
 * liquidation clearance fee, the smallest step its order size moves in, and (Binance only) how far from
 * the price a market order may trade before the exchange stops it.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'data', 'margin.json');
const UA = { 'user-agent': 'Mozilla/5.0 (margin tables refresh)', 'content-type': 'application/json' };
const get = async (url, init) => {
  const r = await fetch(url, { headers: UA, ...init });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
};
/** a number without the noise of binary fractions (0.004 stays 0.004) */
const n = (v) => +(+v).toPrecision(12);

/** every table once: returns the number of this one */
function keeper() {
  const tables = [];
  const index = new Map();
  return {
    tables,
    add(rows) {
      const key = JSON.stringify(rows);
      if (!index.has(key)) index.set(key, tables.push(rows) - 1);
      return index.get(key);
    },
  };
}

async function binance() {
  const [br, info] = await Promise.all([get('https://www.binance.com/bapi/futures/v1/friendly/future/common/brackets'), get('https://fapi.binance.com/fapi/v1/exchangeInfo')]);
  const live = new Map(
    info.symbols.filter((s) => s.status === 'TRADING' && s.contractType.includes('PERPETUAL')).map((s) => [s.symbol, { fee: +s.liquidationFee, step: +(s.filters.find((f) => f.filterType === 'LOT_SIZE')?.stepSize ?? 0), bound: +s.marketTakeBound || 0 }]),
  );
  const keep = keeper();
  const symbols = {};
  for (const b of br.data.brackets) {
    if (!live.has(b.symbol)) continue;
    const tiers = [...b.riskBrackets].sort((x, y) => x.bracketNotionalCap - y.bracketNotionalCap);
    const rows = tiers.map((t, i) => [i === tiers.length - 1 ? null : n(t.bracketNotionalCap), n(t.bracketMaintenanceMarginRate), n(t.cumFastMaintenanceAmount), n(t.maxOpenPosLeverage)]);
    symbols[b.symbol] = [keep.add(rows), n(live.get(b.symbol).fee), n(live.get(b.symbol).step), n(live.get(b.symbol).bound)];
  }
  return { tables: keep.tables, symbols };
}

async function bybit() {
  const bySymbol = new Map();
  let cursor = '';
  for (let page = 0; page < 200; page++) {
    // (the cursor comes ready for the address bar: it is passed on as it is)
    const j = await get(`https://api.bybit.com/v5/market/risk-limit?category=linear${cursor ? `&cursor=${cursor}` : ''}`);
    if (j.retCode !== 0) throw new Error(`Bybit risk limits: ${j.retMsg}`);
    for (const r of j.result.list) {
      // (the terminal only lists Bybit's USDT contracts)
      if (!r.symbol.endsWith('USDT')) continue;
      if (!bySymbol.has(r.symbol)) bySymbol.set(r.symbol, []);
      bySymbol.get(r.symbol).push(r);
    }
    cursor = j.result.nextPageCursor;
    if (!cursor) break;
  }
  // the smallest step an order's size can be given in
  const steps = new Map();
  cursor = '';
  for (let page = 0; page < 50; page++) {
    const j = await get(`https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000${cursor ? `&cursor=${cursor}` : ''}`);
    for (const s of j.result.list) steps.set(s.symbol, +s.lotSizeFilter?.qtyStep || 0);
    cursor = j.result.nextPageCursor;
    if (!cursor) break;
  }
  const keep = keeper();
  const symbols = {};
  for (const [symbol, list] of bySymbol) {
    if (!steps.has(symbol)) continue; // no longer traded
    const tiers = list.sort((x, y) => +x.riskLimitValue - +y.riskLimitValue);
    const rows = tiers.map((t, i) => [i === tiers.length - 1 ? null : n(t.riskLimitValue), n(t.maintenanceMargin), n(t.mmDeduction || 0), n(t.maxLeverage)]);
    symbols[symbol] = [keep.add(rows), n(steps.get(symbol))];
  }
  return { tables: keep.tables, symbols };
}

async function hyperliquid() {
  const keep = keeper();
  const symbols = {};
  for (const dex of ['xyz']) {
    const m = await get('https://api.hyperliquid.xyz/info', { method: 'POST', body: JSON.stringify({ type: 'meta', dex }) });
    const tables = new Map(m.marginTables ?? []);
    for (const u of m.universe) {
      if (u.isDelisted) continue;
      // a market without a table of its own: one tier at its highest leverage
      const tiers = tables.get(u.marginTableId)?.marginTiers ?? [{ lowerBound: '0', maxLeverage: u.maxLeverage }];
      const sorted = [...tiers].sort((x, y) => +x.lowerBound - +y.lowerBound);
      let cum = 0;
      const rows = sorted.map((t, i) => {
        // maintenance margin = half the initial margin at the tier's highest leverage; the amount keeps it continuous where tiers meet
        const rate = 1 / (2 * t.maxLeverage);
        if (i > 0) cum += +t.lowerBound * (rate - 1 / (2 * sorted[i - 1].maxLeverage));
        return [i === sorted.length - 1 ? null : n(sorted[i + 1].lowerBound), n(rate), n(cum), n(t.maxLeverage)];
      });
      symbols[u.name] = [keep.add(rows), n(10 ** -(u.szDecimals ?? 0))];
    }
  }
  return { tables: keep.tables, symbols };
}

const out = { at: new Date().toISOString().slice(0, 10), binance: await binance(), bybit: await bybit(), hyperliquid: await hyperliquid() };
const text = JSON.stringify(out);
writeFileSync(OUT, text + '\n');
for (const k of ['binance', 'bybit', 'hyperliquid']) console.log(`${k}: ${Object.keys(out[k].symbols).length} contracts, ${out[k].tables.length} different tables`);
console.log(`${OUT}: ${(text.length / 1024).toFixed(0)} KB`);
