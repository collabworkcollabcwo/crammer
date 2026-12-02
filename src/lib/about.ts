/**
 * "About" summaries: what a company, index, commodity or coin is.
 * Stocks, indexes and commodities come from Wikipedia's page summaries (free, CC BY-SA);
 * coins from CoinGecko's project descriptions (free public API), falling back to Wikipedia.
 * Answers are kept for a week in localStorage.
 */
import { meta, plainName, type Coin } from './symbols';

export interface About {
  title: string;
  /** one line: "American multinational technology company" */
  short: string;
  /** a few sentences */
  text: string;
  image?: string;
  url: string;
  source: 'Wikipedia' | 'CoinGecko' | 'CoinPaprika' | 'Crammer';
  /** extra facts, e.g. categories, website */
  facts?: { k: string; v: string; href?: string }[];
}

// v2: v1 could hold a wrong article for currencies and ticker-only stocks (USDCAD → Dollar Tree)
const LS = 'term.about.v2';
try {
  localStorage.removeItem('term.about.v1');
} catch {
  /* private mode */
}
const TTL = 7 * 86_400_000;
type Cache = Record<string, { t: number; a: About | null }>;
const load = (): Cache => {
  try {
    return JSON.parse(localStorage.getItem(LS) ?? '{}');
  } catch {
    return {};
  }
};
const cache: Cache = load();
const inflight = new Map<Coin, Promise<About | null>>();

export function cachedAbout(coin: Coin): About | null | undefined {
  const hit = cache[coin];
  return hit && Date.now() - hit.t < (hit.a ? TTL : 10 * 60_000) ? hit.a : undefined;
}

export function getAbout(coin: Coin): Promise<About | null> {
  const hit = cachedAbout(coin);
  if (hit !== undefined) return Promise.resolve(hit);
  let p = inflight.get(coin);
  if (!p) {
    p = lookup(coin)
      .catch(() => null)
      .then((a) => {
        cache[coin] = { t: Date.now(), a };
        try {
          localStorage.setItem(LS, JSON.stringify(cache));
        } catch {
          /* storage full — not critical */
        }
        inflight.delete(coin);
        return a;
      });
    inflight.set(coin, p);
  }
  return p;
}

async function lookup(coin: Coin): Promise<About | null> {
  const m = meta(coin);
  if (m.asset === 'crypto') {
    // CoinPaprika first (free, rarely busy), then CoinGecko, then Wikipedia — only an article named after the coin
    const cp = await coinpaprika(coin).catch(() => null);
    if (cp) return cp;
    const cg = await coingecko(coin).catch(() => null);
    if (cg) return cg;
    const name = m.name !== coin ? m.name : plainName(coin);
    const named = new RegExp(name.split(/\s+/)[0].replace(/[^a-z0-9]/gi, ''), 'i');
    const a = (await wikiPage(name, /crypto|blockchain|token/i)) ?? (await wiki(`${name} cryptocurrency`, /crypto|blockchain|token/i));
    return a && named.test(a.title) ? a : null;
  }
  // calculated markets: what they are, in plain words (a search would find something else)
  if (coin === 'DXY') return wikiPage('U.S. Dollar Index', /index|dollar/i);
  if (/\.D$/.test(coin)) {
    const what = coin === 'BTC.D' ? 'Bitcoin' : coin === 'ALT.D' ? 'every coin except Bitcoin (Ethereum and stablecoins included)' : coin === 'USDT.D' ? 'Tether (USDT)' : 'USD Coin (USDC)';
    return {
      title: m.name,
      short: 'Market share',
      text: `The share of the whole crypto market's value held by ${what}: its market cap divided by the total crypto market cap (CoinPaprika), moved live with Binance prices between updates.`,
      url: 'https://coinpaprika.com/market-overview/',
      source: 'Crammer',
    };
  }
  // a currency pair: the article about the currency itself (Canadian dollar, Turkish lira…), never a company search
  if (m.asset === 'forex') {
    const parts = m.name.replace(/\s*\(.*?\)\s*/g, ' ').split('/').map((x) => x.trim());
    const other = parts.find((x) => x && !/^(US dollar|Tether|USDT)/i.test(x)) ?? parts[1];
    return other ? wikiPage(other, /currency|money|monetary/i) : null;
  }
  const name = m.name.replace(/\s+(index|Derivatives)$/i, '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
  if (m.asset === 'index') return wiki(`${name} stock market index`, /index/i);
  if (m.asset === 'commodity') return wiki(name, /./);
  // a stock known only by its ticker can't be matched safely (NOK → a Thai airline): no summary rather than a wrong one
  if (name.toUpperCase() === plainName(coin).toUpperCase()) return null;
  const a = await wiki(/ETF|fund|trust/i.test(name) ? name : `${name} company`, /compan|corporat|conglomerate|manufactur|fund|ETF|trust|bank|holding|group|airline|retailer|maker|provider|developer|firm/i);
  // the article must be about this company: its title shares the company's first proper word
  const key = name.split(/\s+/).find((w) => w.replace(/[^a-z0-9]/gi, '').length >= 3)?.replace(/[^a-z0-9]/gi, '');
  return a && key && new RegExp(key, 'i').test(a.title) ? a : null;
}

/** One Wikipedia article by title, if it is about the right kind of thing. */
async function wikiPage(title: string, mustMatch: RegExp): Promise<About | null> {
  const r = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
  if (!r.ok) return null;
  const d = await r.json();
  if (d.type === 'disambiguation' || !d.extract || !mustMatch.test(`${d.description ?? ''} ${d.extract}`)) return null;
  return { title: d.title, short: d.description ?? '', text: d.extract, image: d.thumbnail?.source, url: d.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`, source: 'Wikipedia' };
}

/** Best Wikipedia article for a search, checked against what it should be about. */
async function wiki(query: string, mustMatch: RegExp): Promise<About | null> {
  const s = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=4&format=json&origin=*`).then((r) => r.json());
  const titles: string[] = (s.query?.search ?? []).map((x: { title: string }) => x.title);
  for (const title of titles) {
    const a = await wikiPage(title, mustMatch).catch(() => null);
    if (a) return a;
  }
  return null;
}

/** The coin's description on CoinPaprika (matched by ticker, the best-ranked coin with that ticker). */
async function coinpaprika(coin: Coin): Promise<About | null> {
  const sym = plainName(coin).toUpperCase();
  const s = await fetch(`https://api.coinpaprika.com/v1/search/?q=${encodeURIComponent(sym)}&c=currencies&limit=10`).then((r) => (r.ok ? r.json() : null));
  const hits = ((s?.currencies ?? []) as { id: string; symbol: string; rank: number }[]).filter((c) => c.symbol.toUpperCase() === sym);
  hits.sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9));
  const id = hits[0]?.id;
  if (!id) return null;
  const d = await fetch(`https://api.coinpaprika.com/v1/coins/${id}`).then((r) => (r.ok ? r.json() : null));
  const text: string = (d?.description ?? '').replace(/\s+/g, ' ').trim();
  if (!d || !text) return null;
  const facts: About['facts'] = [];
  const tags: string[] = (d.tags ?? []).map((t: { name: string }) => t.name).slice(0, 4);
  if (tags.length) facts.push({ k: 'Category', v: tags.join(', ') });
  const home: string | undefined = d.links?.website?.find((u: string) => u);
  if (home) facts.push({ k: 'Website', v: home.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), href: home });
  if (d.started_at) facts.push({ k: 'Launched', v: String(d.started_at).slice(0, 10) });
  if (d.proof_type) facts.push({ k: 'Consensus', v: d.proof_type });
  return { title: d.name, short: tags[0] ?? (d.type === 'token' ? 'Token' : 'Cryptocurrency'), text, image: d.logo, url: `https://coinpaprika.com/coin/${id}/`, source: 'CoinPaprika', facts };
}

/** The coin's own description on CoinGecko (matched by ticker, the biggest coin with that ticker). */
async function coingecko(coin: Coin): Promise<About | null> {
  const sym = plainName(coin).toLowerCase();
  const s = await fetch(`https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(sym)}`).then((r) => (r.ok ? r.json() : null));
  const hits = ((s?.coins ?? []) as { id: string; symbol: string; market_cap_rank: number | null }[]).filter((c) => c.symbol.toLowerCase() === sym);
  hits.sort((a, b) => (a.market_cap_rank ?? 1e9) - (b.market_cap_rank ?? 1e9));
  const id = hits[0]?.id;
  if (!id) return null;
  const d = await fetch(`https://api.coingecko.com/api/v3/coins/${id}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`).then((r) => (r.ok ? r.json() : null));
  const html: string = d?.description?.en ?? '';
  if (!d || !html.trim()) return null;
  // plain text, first few sentences
  const text = new DOMParser().parseFromString(html, 'text/html').body.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const sentences = text.match(/[^.!?]+[.!?]+/g) ?? [text];
  let out = '';
  for (const sen of sentences) {
    if ((out + sen).length > 700 && out) break;
    out += sen;
  }
  const facts: About['facts'] = [];
  const cats: string[] = (d.categories ?? []).filter(Boolean).slice(0, 4);
  if (cats.length) facts.push({ k: 'Category', v: cats.join(', ') });
  const home: string | undefined = d.links?.homepage?.find((u: string) => u);
  if (home) facts.push({ k: 'Website', v: home.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), href: home });
  if (d.genesis_date) facts.push({ k: 'Launched', v: d.genesis_date });
  return { title: d.name, short: cats[0] ?? 'Cryptocurrency', text: out.trim(), image: d.image?.small, url: `https://www.coingecko.com/en/coins/${id}`, source: 'CoinGecko', facts };
}
