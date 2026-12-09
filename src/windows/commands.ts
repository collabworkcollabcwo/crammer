import { fmtPct, fmtPrice } from '../lib/format';
import { market } from '../lib/market';
import { coinsStore, getMyCoins, INTERVAL_LABEL, isCoin, isPair, meta, pairParts, parseInterval, type Coin, type Interval, resolveCoin, plainName, pairScale, ASSET_LABEL, searchRank } from '../lib/symbols';
import { DEFAULT_INDICATORS, indLabel, knownSpecs, looksLikeIndicator, makeSpec, searchIndicators } from '../lib/indicators';
import { closeFullMap } from './fullmap';
import { activeChart, closeAll, closeWindow, focusedWindow, openWindow, resetLayout, setWinProps, showChart, tileWindows, workspace, type WinKind } from './workspace';

export interface FnDef {
  code: string;
  aliases: string[];
  kind?: WinKind;
  desc: string;
  example: string;
  coin?: boolean; // accepts a coin
  tab?: string; // window tab to open on
}

/** Every function the command line understands. */
export const FUNCTIONS: FnDef[] = [
  { code: 'G', aliases: ['CHART', 'GP', 'C'], kind: 'chart', desc: 'Price chart of any coin, or a pair like ETH/BTC (add NEW for another window)', example: 'BTC G 4H', coin: true },
  { code: 'IND', aliases: ['FX', 'INDICATOR', 'INDICATORS', 'STUDY'], desc: 'Add an indicator to the chart — EMA 200, SMA 50, RSI, BB, VWAP, MACD', example: 'EMA 200' },
  { code: 'HM', aliases: ['HEAT', 'HEATMAP', 'MAP', 'MARKET', 'GAINERS'], kind: 'heatmap', desc: 'Heatmap — gainers, losers, volume, top coins, liquidations (squares, any timeframe)', example: 'HM' },
  { code: 'VOL', aliases: ['RVOL', 'VB', 'V'], kind: 'vol', desc: 'Volume benchmark — good vs bad volume', example: 'ETH VOL', coin: true },
  { code: 'LIQ', aliases: ['LIQS', 'LQ', 'L'], kind: 'liq', desc: 'Live liquidations tape (Binance · Bybit · OKX)', example: 'LIQ' },
  { code: 'LM', aliases: ['LIQMAP', 'LIQHEAT', 'LH', 'LHM'], kind: 'liqmap', desc: 'Liquidation heatmap — where leveraged positions would get liquidated (estimate)', example: 'BTC LM', coin: true },
  { code: 'W', aliases: ['WATCH', 'QM', 'WL'], kind: 'watch', desc: 'Watchlist — price, 24h, funding, open interest', example: 'W' },
  { code: 'HL', aliases: ['HYPE', 'HYPERLIQUID'], kind: 'hl', desc: 'Hyperliquid — live markets, funding and open interest', example: 'HL' },
  { code: 'PAPER', aliases: ['PAPERTRADE', 'PAPERTRADING', 'DEMO'], kind: 'paper', desc: 'Paper trading — buy and sell with pretend money on the live prices', example: 'PAPER' },
  { code: 'HELP', aliases: ['?'], kind: 'help', desc: 'Command reference & shortcuts', example: 'HELP' },
  { code: 'TILE', aliases: ['GRID'], desc: 'Arrange all windows in a grid', example: 'TILE' },
  { code: 'RESET', aliases: ['DEFAULT', 'LAYOUT'], desc: 'Restore the default layout', example: 'RESET' },
  { code: 'CLOSE', aliases: ['X', 'Q'], desc: 'Close the focused window', example: 'CLOSE' },
  { code: 'CLEAR', aliases: ['CLR', 'CLOSEALL'], desc: 'Close all windows', example: 'CLEAR' },
];

const FN_BY_NAME = new Map<string, FnDef>();
for (const f of FUNCTIONS) [f.code, ...f.aliases].forEach((a) => FN_BY_NAME.set(a, f));

export interface Parsed {
  fn?: FnDef;
  coin?: Coin;
  interval?: Interval;
  newWindow?: boolean;
  unknown: string[];
}

export function parse(input: string): Parsed {
  const out: Parsed = { unknown: [] };
  const whole = input.trim().toUpperCase();
  if (/\s/.test(whole)) {
    const one = resolveCoin(whole.replace(/\s+/g, ''));
    if (one) return { ...out, coin: one };
  }
  for (const raw of input.trim().toUpperCase().split(/\s+/).filter(Boolean)) {
    // functions and timeframes win over coin names ("W" is also a coin, "S" is Sonic)
    if (raw === 'NEW' || raw === '+') out.newWindow = true;
    else if (!out.fn && FN_BY_NAME.has(raw)) out.fn = FN_BY_NAME.get(raw);
    else if (!out.interval && parseInterval(raw)) out.interval = parseInterval(raw)!;
    else if (raw === 'USD' || raw === 'USDT' || raw === 'VS' || raw === '/' || raw === 'IN') continue;
    else {
      const c = toCoinOrPair(raw);
      if (!c) out.unknown.push(raw);
      else if (!out.coin) out.coin = c;
      // a second coin makes a pair: "ETH BTC" → ETH/BTC
      else if (!isPair(out.coin) && !isPair(c) && c !== out.coin) out.coin = `${plainName(out.coin)}/${plainName(c)}`;
      else out.unknown.push(raw);
    }
  }
  return out;
}

/** "DOGE", "DOGEUSDT", "ETH/BTC", "ETH-BTC", "ETHBTC" → a coin or a pair; null if it's neither. */
export function toCoinOrPair(raw: string): Coin | null {
  const one = resolveCoin(raw) ?? (raw.endsWith('USDT') ? resolveCoin(raw.slice(0, -4)) : null);
  if (one) return one;
  // pairs are written with plain names (FARTCOIN/PEPE) and priced per real coin
  const pair = (a: string, b: string) => {
    const ra = resolveCoin(a);
    const rb = resolveCoin(b);
    return ra && rb && ra !== rb ? `${plainName(ra)}/${plainName(rb)}` : null;
  };
  const parts = raw.split(/[/\-:]/);
  if (parts.length === 2) return pair(parts[0], parts[1]);
  if (parts.length === 1) {
    // glued together: ETHBTC → ETH + BTC, FARTCOINPEPE → FARTCOIN + PEPE (try every split point)
    for (let i = 1; i < raw.length; i++) {
      const p = pair(raw.slice(0, i), raw.slice(i));
      if (p) return p;
    }
  }
  return null;
}

/** Run a command. Returns a short status message for the command bar. */
/** Run what was typed (or a button's command). Whatever it opens is shown: a full-screen map in front of it steps aside. */
export function execute(input: string): { ok: boolean; msg: string } {
  const r = run(input);
  if (r.ok) closeFullMap();
  return r;
}

function run(input: string): { ok: boolean; msg: string } {
  // indicators: "200 ema", "RSI", "BTC SMA 50", "IND BB"
  const stripped = input.replace(/\b(IND|FX|INDICATORS?|STUDY)\b/gi, ' ').trim();
  if (looksLikeIndicator(stripped)) return addIndicatorCmd(stripped);
  if (/^\s*(IND|FX|INDICATORS?|STUDY)\s*$/i.test(input)) return { ok: false, msg: 'Name one, e.g. EMA 200 · SMA 50 · RSI · BB · VWAP · MACD — or click ƒx on a chart' };

  const p = parse(input);
  if (p.unknown.length) return { ok: false, msg: `Unknown: ${p.unknown.join(' ')} — type HELP` };

  // a bare timeframe retimes the focused chart: "4H"
  if (!p.fn && !p.coin && p.interval) {
    const f = activeChart();
    if (f) {
      setWinProps(f.id, { interval: p.interval });
      return { ok: true, msg: `${f.props.coin} → ${INTERVAL_LABEL[p.interval]}` };
    }
    return { ok: false, msg: 'Open a chart first, or type e.g. BTC 4H' };
  }

  // a bare coin opens its chart: "SOL"
  const fn = p.fn ?? (p.coin ? FN_BY_NAME.get('G') : undefined);
  if (!fn) return { ok: false, msg: 'Type a coin (BTC, ETH, SOL) or a function — HELP lists them' };

  switch (fn.code) {
    case 'TILE':
      tileWindows();
      return { ok: true, msg: 'Windows tiled' };
    case 'RESET':
      resetLayout();
      return { ok: true, msg: 'Default layout restored' };
    case 'CLOSE': {
      const f = focusedWindow();
      if (f) closeWindow(f.id);
      return { ok: true, msg: 'Closed' };
    }
    case 'CLEAR':
      closeAll();
      return { ok: true, msg: 'All windows closed' };
  }

  const kind = fn.kind!;
  if (kind === 'chart') {
    const coin = p.coin ?? (activeChart()?.props.coin as Coin | undefined) ?? 'BTC';
    if (p.newWindow) openWindow('chart', { coin, interval: p.interval ?? '1h' });
    else showChart(coin, p.interval);
    return { ok: true, msg: `${coin} chart${p.interval ? ` ${INTERVAL_LABEL[p.interval]}` : ''}${p.newWindow ? ' (new window)' : ''}` };
  }
  // the other windows work per coin — for a pair, use its first coin
  const single = p.coin ? (pairParts(p.coin)?.[0] ?? p.coin) : undefined;
  // paper trading follows the chart: "SOL PAPER" puts SOL on it
  if (kind === 'paper' && single) showChart(single);
  openWindow(kind, { ...(single ? { coin: single } : {}), ...(fn.tab ? { tab: fn.tab } : {}) });
  return { ok: true, msg: fn.desc.split(' — ')[0] };
}

function addIndicatorCmd(text: string): { ok: boolean; msg: string } {
  const toks = text.toUpperCase().split(/\s+/);
  const coinTok = toks.find((t) => isCoin(t) && !looksLikeIndicator(t)) as Coin | undefined;
  const query = toks.filter((t) => t !== coinTok).join(' ');
  const hit = searchIndicators(query)[0];
  if (!hit) return { ok: false, msg: `No indicator matches "${query}"` };
  let target = activeChart(coinTok);
  if (!target) {
    const id = coinTok ? showChart(coinTok) : openWindow('chart', { coin: 'BTC', interval: '1h' });
    target = workspace.get().wins.find((w) => w.id === id);
  }
  if (!target) return { ok: false, msg: 'No chart to add it to' };
  const cur = target.props.indicators ? knownSpecs(target.props.indicators) : DEFAULT_INDICATORS();
  if (cur.some((x) => x.type === hit.type && x.period === hit.period)) return { ok: true, msg: `${hit.label} is already on ${target.props.coin}` };
  setWinProps(target.id, { indicators: [...cur, makeSpec(hit.type, hit.period, cur)] });
  return { ok: true, msg: `+ ${indLabel(hit)} on ${target.props.coin} chart` };
}

export interface Suggestion {
  cmd: string;
  desc: string;
}

/** All runnable commands for your coins, used for autocomplete. */
function candidates(): Suggestion[] {
  const list: Suggestion[] = [];
  for (const coin of getMyCoins()) {
    const name = meta(coin).name;
    list.push({ cmd: `${coin} NEW`, desc: `${name} in a new chart window` });
    list.push({ cmd: `${coin} G 1S`, desc: `${name} chart, 1 second (spot)` });
    list.push({ cmd: `${coin} G 15`, desc: `${name} chart, 15 minute` });
    list.push({ cmd: `${coin} G 4H`, desc: `${name} chart, 4 hour` });
    list.push({ cmd: `${coin} G D`, desc: `${name} chart, daily` });
    list.push({ cmd: `${coin} VOL`, desc: `${name} volume benchmark` });
  }
  for (const f of FUNCTIONS) if (f.code !== 'G' && f.code !== 'IND') list.push({ cmd: f.code, desc: f.desc });
  return list;
}

export function suggest(input: string): Suggestion[] {
  const q = input.trim().toUpperCase();
  if (!q) return [];
  const toks = q.split(/\s+/);
  const scored: [number, Suggestion][] = [];
  const first = toks[0];
  const tickers = market.get().tickers;
  const quote = (c: Coin) => {
    const t = tickers[c];
    return t ? ` · ${fmtPrice(c, t.last)} · ${fmtPct(t.chgPct)}` : '';
  };
  const vol = (c: Coin) => tickers[c]?.quoteVol24 ?? 0;
  const all = coinsStore.get().searchable;

  // a pair, however it was typed: "ETH BTC", "ETHBTC", "ETH/BTC"
  const parsed = parse(q);
  if (parsed.coin && isPair(parsed.coin) && !parsed.fn) {
    const [a, b] = pairParts(parsed.coin)!;
    const ta = tickers[a];
    const tb = tickers[b];
    const px = ta && tb ? ` · ${fmtPrice(parsed.coin, (ta.last / tb.last) * pairScale(parsed.coin))}` : '';
    scored.push([99, { cmd: parsed.coin, desc: `${meta(parsed.coin).name}${px} · ratio chart` }]);
    scored.push([98, { cmd: `${parsed.coin} 4H`, desc: `${parsed.coin} ratio chart, 4 hour` }]);
    scored.push([97, { cmd: `${parsed.coin} NEW`, desc: `${parsed.coin} in a new chart window` }]);
  }

  // every coin, as you type: exact match first, then prefix matches by volume
  if (first && toks.length === 1) {
    const exactCoin = resolveCoin(first);
    const exact = exactCoin ? [exactCoin] : [];
    // whole query as words too: "S&P 500", "NATURAL GAS"
    const prefix = all.filter((c) => c !== exactCoin && searchRank(c, first) >= 2).sort((x, y) => vol(y) - vol(x));
    const byName = first.length >= 3 ? all.filter((c) => c !== exactCoin && searchRank(c, first) === 1).sort((x, y) => vol(y) - vol(x)) : [];
    [...exact, ...prefix, ...byName].slice(0, 7).forEach((c, i) => {
      const tag = meta(c).asset !== 'crypto' ? ` · ${ASSET_LABEL[meta(c).asset].toLowerCase()}` : '';
      scored.push([(i === 0 && exact.length ? 96 : 78) - i, { cmd: c, desc: `${meta(c).name}${tag}${quote(c)}` }]);
    });
    // an exact coin also offers its pairs against the majors
    if (exact.length) {
      const ec = exactCoin!;
      const pn = plainName(ec);
      ['BTC', 'ETH', 'SOL'].filter((m) => m !== ec && tickers[m] && tickers[ec]).forEach((m, i) => {
        const pc = `${pn}/${m}`;
        scored.push([70 - i, { cmd: pc, desc: `${pn} priced in ${m} · ${fmtPrice(pc, (tickers[ec]!.last / tickers[m]!.last) * pairScale(pc))} · ratio chart` }]);
      });
      scored.push([66, { cmd: `${ec} NEW`, desc: `${meta(ec).name} in a new chart window` }]);
    }
  }
  // "ETH B…" → complete the second coin into a pair
  if (toks.length === 2 && isCoin(first) && !isCoin(toks[1]) && !FN_BY_NAME.has(toks[1]) && !parseInterval(toks[1])) {
    const a = plainName(resolveCoin(first)!);
    all
      .filter((c) => c !== resolveCoin(first) && (c.startsWith(toks[1]) || plainName(c).startsWith(toks[1])))
      .sort((x, y) => vol(y) - vol(x))
      .slice(0, 5)
      .forEach((c, i) => scored.push([90 - i, { cmd: `${a}/${plainName(c)}`, desc: `${a} priced in ${plainName(c)} · ratio chart` }]));
  }
  // several words: markets whose name or words match the whole text ("S&P 500", "natural gas")
  if (toks.length > 1) {
    all
      .filter((c) => searchRank(c, q) >= 2 || searchRank(c, q.replace(/\s+/g, '')) === 3)
      .sort((x, y) => searchRank(y, q.replace(/\s+/g, '')) - searchRank(x, q.replace(/\s+/g, '')) || vol(y) - vol(x))
      .slice(0, 5)
      .forEach((c, i) => scored.push([95 - i, { cmd: c, desc: `${meta(c).name}${quote(c)}` }]));
  }
  for (const s of candidates()) {
    const c = s.cmd.toUpperCase();
    const ctoks = c.split(' ');
    let score = -1;
    if (c === q) score = 100;
    else if (c.startsWith(q)) score = 80 - c.length;
    else if (toks.every((t) => ctoks.some((ct) => ct.startsWith(t)))) score = 50 - c.length;
    else if (s.desc.toUpperCase().includes(q) && q.length >= 3) score = 10;
    if (score >= 0) scored.push([score, s]);
  }
  // also map aliases (e.g. "HEAT" → HM)
  const alias = FN_BY_NAME.get(toks[toks.length - 1]);
  if (alias && !scored.some(([, s]) => s.cmd === alias.code)) scored.push([60, { cmd: alias.code, desc: alias.desc }]);
  // indicators: "20" + "0 e" … "200 EMA"
  const indQuery = toks.filter((t) => !(isCoin(t) && !looksLikeIndicator(t)) && t !== 'IND' && t !== 'FX').join(' ');
  if (/[A-Z]{2,}/.test(indQuery) || looksLikeIndicator(indQuery)) {
    const strong = looksLikeIndicator(indQuery);
    searchIndicators(indQuery).forEach((r, i) => scored.push([(strong ? 90 : 30) - i, { cmd: r.label, desc: `+ add to chart · ${r.desc}` }]));
  }
  // one row per command, best score first
  const seen = new Set<string>();
  return scored
    .sort((a, b) => b[0] - a[0])
    .filter(([, s]) => !seen.has(s.cmd) && seen.add(s.cmd))
    .slice(0, 10)
    .map(([, s]) => s);
}
