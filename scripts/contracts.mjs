#!/usr/bin/env node
/**
 * Rebuilds src/data/contracts.json: the contract address ("CA") of every coin the terminal lists that
 * has one, on the coin's home chain. Run it now and then so new listings are in it:
 *
 *   node scripts/contracts.mjs
 *
 * Sources (all free, no key): Binance and Bybit for what is listed and at what price; CoinGecko for
 * which coin a ticker really is and for its contracts. A ticker can belong to several unrelated coins,
 * so a coin only counts when its ticker AND its price agree with the exchange.
 *
 * It takes a while (about 20 minutes): CoinGecko's free API allows only a handful of calls a minute.
 * `--cache <dir>` keeps every answer in that folder and reuses it on the next run (for trying things
 * out; leave it off for a real refresh, prices have to be current).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const OUT = arg('--out') ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'data', 'contracts.json');
const cacheDir = arg('--cache');
const CG = 'https://api.coingecko.com/api/v3';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/** the ticker on the exchange → the ticker everyone else uses */
const ALIAS = {
  LUNA2: 'LUNA',
  BEAMX: 'BEAM',
  RONIN: 'RON',
  RAYSOL: 'RAY',
  RAYDIUM: 'RAY',
  DODOX: 'DODO',
  NEIROETH: 'NEIRO',
  NEIROCTO: 'NEIRO',
  VELODROME: 'VELO',
  BROCCOLI714: 'BROCCOLI',
  BROCCOLIF3B: 'BROCCOLI',
  PUMPFUN: 'PUMP',
  SOLAYER: 'LAYER',
  SKYAI1: 'SKYAI',
};
const UNIT_RE = /^(1000000|10000|1000|1M)([A-Z].*)$/;
/** "1000PEPE" → PEPE, priced per 1000 (the same rule as unitMult in src/lib/symbols.ts) */
function baseOf(coin) {
  const m = coin.match(UNIT_RE);
  if (!m) return { base: coin, mult: 1 };
  return { base: m[2], mult: m[1] === '1000' ? 1e3 : m[1] === '10000' ? 1e4 : 1e6 };
}
const samePrice = (ref, live) => ref > 0 && live > 0 && ref / live > 0.8 && ref / live < 1.25;

let lastCall = 0;
/** one CoinGecko call, spaced out, waiting out "too many requests" */
async function gecko(path) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const wait = lastCall + 10_000 - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    const res = await fetch(CG + path, { headers: { accept: 'application/json' } });
    if (res.ok) return res.json();
    if (res.status !== 429) throw new Error(`CoinGecko ${res.status} for ${path}`);
    log('  busy, waiting a minute…');
    await sleep(65_000);
  }
  throw new Error(`CoinGecko kept refusing ${path}`);
}
if (cacheDir) mkdirSync(cacheDir, { recursive: true });
async function cached(name, path) {
  const file = cacheDir && join(cacheDir, name);
  if (file && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const data = await gecko(path);
  if (file) writeFileSync(file, JSON.stringify(data));
  return data;
}

// ---- what the exchanges list, and at what price ----
/** ticker as the terminal names it → { base, price of ONE coin } */
const listed = new Map();
{
  const info = await (await fetch('https://fapi.binance.com/fapi/v1/exchangeInfo')).json();
  const prices = new Map((await (await fetch('https://fapi.binance.com/fapi/v1/ticker/price')).json()).map((p) => [p.symbol, +p.price]));
  for (const s of info.symbols ?? []) {
    if (s.quoteAsset !== 'USDT' || s.status !== 'TRADING' || s.contractType !== 'PERPETUAL' || s.underlyingType !== 'COIN') continue;
    const { base, mult } = baseOf(s.baseAsset);
    const price = prices.get(s.symbol);
    if (price) listed.set(s.baseAsset, { base, price: price / mult });
  }
  log('Binance perps:', listed.size);
  const have = new Set([...listed.values()].map((l) => l.base));
  const tickers = new Map();
  const tj = await (await fetch('https://api.bybit.com/v5/market/tickers?category=linear')).json();
  for (const t of tj.result?.list ?? []) tickers.set(t.symbol, +t.lastPrice);
  let cursor = '';
  let added = 0;
  do {
    const j = await (await fetch(`https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)).json();
    for (const s of j.result?.list ?? []) {
      if (s.quoteCoin !== 'USDT' || s.status !== 'Trading' || s.contractType !== 'LinearPerpetual') continue;
      if ((s.symbolType ?? '') !== '' && s.symbolType !== 'innovation') continue;
      const { base, mult } = baseOf(s.baseCoin);
      const price = tickers.get(s.symbol);
      if (!price || have.has(base) || listed.has(s.baseCoin) || /\d{3,}$/.test(s.baseCoin)) continue;
      listed.set(s.baseCoin, { base, price: price / mult });
      have.add(base);
      added++;
    }
    cursor = j.result?.nextPageCursor ?? '';
  } while (cursor);
  log('Bybit-only perps:', added);
}

// ---- which coin each ticker is ----
/** ticker → the coin on CoinGecko with that ticker and that price */
const found = new Map();
const wanted = () => [...listed].filter(([coin]) => !found.has(coin)).map(([coin, l]) => ({ coin, sym: (ALIAS[l.base] ?? l.base).toUpperCase(), price: l.price }));
function take(rows) {
  for (const w of wanted()) {
    // every coin with this ticker: the one whose price matches, the biggest if several do
    const r = rows.filter((x) => x.symbol?.toUpperCase() === w.sym && samePrice(x.current_price, w.price)).sort((a, b) => (b.market_cap ?? 0) - (a.market_cap ?? 0))[0];
    if (r) found.set(w.coin, { id: r.id, name: r.name });
  }
}
for (let page = 1; page <= 4; page++) {
  take(await cached(`markets-${page}.json`, `/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${page}`));
  log(`top ${page * 250}: ${found.size} of ${listed.size} matched`);
}
for (const mode of ['top', 'all']) {
  const size = mode === 'top' ? 50 : 12;
  const todo = wanted().filter((w) => /^[A-Z0-9]+$/.test(w.sym));
  for (let i = 0; i < todo.length; i += size) {
    const syms = [...new Set(todo.slice(i, i + size).map((w) => w.sym.toLowerCase()))];
    take(await cached(`markets-${mode}-${syms[0]}-${syms.length}.json`, `/coins/markets?vs_currency=usd&per_page=250&include_tokens=${mode}&symbols=${syms.join(',')}`));
    log(`by ticker (${mode}): ${found.size} of ${listed.size} matched`);
  }
}

// ---- their contracts ----
const list = await cached('list.json', '/coins/list?include_platform=true');
const platforms = await cached('platforms.json', '/asset_platforms');
const byId = new Map(list.map((c) => [c.id, c]));
const chainName = new Map(platforms.map((p) => [p.id, p.name]));
/** chain → the coin that is that chain's own currency (ethereum → ethereum, binance-smart-chain → binancecoin) */
const nativeOf = new Map(platforms.map((p) => [p.id, p.native_coin_id]));
const natives = new Set([...nativeOf.values()].filter(Boolean));
/** chains that run on ETH or BTC: their own token is an ordinary contract there (ZK on zkSync, SCR on Scroll) */
const BORROWED = new Set(['ethereum', 'bitcoin', 'wrapped-bitcoin']);
/** a chain's own currency "on" its own chain (SUI on sui) is not a contract to paste anywhere */
const isOwn = (id, chain) => nativeOf.get(chain) === id || (chain === id && !BORROWED.has(nativeOf.get(chain)));
/**
 * Some "addresses" on CoinGecko are not contracts: a Cosmos coin seen from another chain (ibc/…) or its
 * unit name (uusd), an inscription on Bitcoin, a chain's built-in system address, NEO's own two assets.
 * (The same test is in src/lib/contracts.ts for coins looked up while the app runs.)
 */
const notContract = (chain, a) => /^ibc\//.test(a) || /^u[a-z]{2,}$/.test(a) || /^0x0{30,}/.test(a) || chain === 'ordinals' || (chain === 'neo' && !a.startsWith('0x'));

/** The coin's own page says for sure which chain is home, and whether it is a token at all. */
async function fromPage(id) {
  const d = await cached(`coin-${id}.json`, `/coins/${id}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`);
  const chain = d.asset_platform_id;
  const address = chain ? d.contract_address || d.platforms?.[chain] : null;
  return chain && address && !isOwn(id, chain) && !notContract(chain, address) ? [chain, address] : null;
}

const checkN = +(arg('--check') ?? 12);
const coins = {};
const chains = {};
const unsure = [];
const several = [];
for (const [coin, f] of [...found].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
  const { base } = baseOf(coin);
  const entries = Object.entries(byId.get(f.id)?.platforms ?? {}).filter(([k, v]) => k && v);
  // the first one listed is the coin's home chain
  const home = entries[0];
  if (!home || notContract(home[0], home[1])) {
    coins[base] = [f.id];
    continue;
  }
  if (natives.has(f.id) || isOwn(f.id, home[0])) {
    // a chain's own currency: usually no contract (BNB), but some are tokens elsewhere first (APE, IMX)
    unsure.push([base, f.id]);
    continue;
  }
  coins[base] = [f.id, home[0], home[1]];
  if (entries.length > 1) several.push([base, f.id]);
}
log(`${unsure.length} coins are some chain's own currency: reading each one's page…`);
for (const [base, id] of unsure) {
  const ca = await fromPage(id).catch(() => null);
  coins[base] = ca ? [id, ...ca] : [id];
}
// spot check of "the first chain listed is home" on coins that are on several chains
let wrong = 0;
for (const [base, id] of several.filter((_, i) => i % Math.max(1, Math.floor(several.length / checkN)) === 0).slice(0, checkN)) {
  const ca = await fromPage(id).catch(() => null);
  if (!ca) continue;
  if (ca[0] !== coins[base][1] || ca[1] !== coins[base][2]) {
    wrong++;
    log(`  ${base}: its page says ${ca[0]}, the list's first is ${coins[base][1]} (using the page)`);
    coins[base] = [id, ...ca];
  }
}
log(`spot check: ${wrong} of ${Math.min(checkN, several.length)} differed`);

const sorted = Object.fromEntries(Object.entries(coins).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
for (const v of Object.values(sorted)) if (v.length === 3) chains[v[1]] = chainName.get(v[1]) ?? v[1];
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString().slice(0, 10), chains, coins: sorted }) + '\n');
log(`wrote ${OUT}: ${Object.keys(sorted).length} coins, ${Object.values(sorted).filter((v) => v.length === 3).length} with a contract`);
const missing = wanted().map((w) => w.coin);
log(`not identified (${missing.length}): ${missing.join(' ')}`);
