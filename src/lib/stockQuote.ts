/**
 * The real exchange price of a US stock, including premarket and after-hours, from CNBC's quote service
 * (it allows browsers; Nasdaq "last sale", real time). Polled every 30 seconds while a chart wants it.
 */

export interface StockQuote {
  /** the price right now: the premarket / after-hours trade when there is one, else the regular one */
  price: number;
  /** change of that price vs the last regular close, % */
  pct: number;
  /** which session that price is from */
  session: 'pre' | 'post' | 'post-closed' | 'regular';
  /** when CNBC last saw a trade, as CNBC writes it ("7:59 PM EST") */
  at: string;
  /** NASDAQ, NYSE … */
  exchange: string;
}

import { sessionsBetween } from './sessions';

const URL = 'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&symbols=';
const EVERY = 30_000;

const num = (s: string | undefined) => (s == null ? NaN : parseFloat(s.replace(/[,%+]/g, '')));

async function fetchQuote(ticker: string): Promise<StockQuote | null> {
  const r = await fetch(URL + encodeURIComponent(ticker));
  if (!r.ok) return null;
  const q = (await r.json())?.FormattedQuoteResult?.FormattedQuote?.[0];
  if (!q || q.code !== 0) return null;
  const x = q.ExtendedMktQuote;
  const type: string | undefined = x?.type;
  // CNBC's own market status isn't reliable, so New York's clock decides: in regular hours, the regular price
  const now = Date.now();
  const inRegular = sessionsBetween(now, now).some((ss) => now >= ss.open && now < ss.close);
  if (!inRegular && x && (type === 'PRE_MKT' || type === 'POST_MKT' || type === 'POST_MKT_PREV')) {
    const price = num(x.last);
    if (!isFinite(price)) return null;
    // the extended price's own change is vs the regular close of the same day for after-hours, and vs
    // yesterday's close for premarket — which is what brokers show
    return { price, pct: num(x.change_pct), session: type === 'PRE_MKT' ? 'pre' : type === 'POST_MKT' ? 'post' : 'post-closed', at: x.last_timedate ?? '', exchange: q.exchange ?? '' };
  }
  const price = num(q.last);
  if (!isFinite(price)) return null;
  return { price, pct: num(q.change_pct), session: 'regular', at: q.last_timedate ?? '', exchange: q.exchange ?? '' };
}

/** New York exchanges as CNBC names them */
const US_EXCHANGE = /NASDAQ|NYSE|CBOE|BATS|AMEX|ARCA/i;
const listingCache = new Map<string, Promise<boolean>>();
/**
 * Is CNBC's quote for this ticker the same thing the chart shows? A perp's ticker isn't always the share's
 * (BYD the Chinese carmaker vs BYD = Boyd Gaming, STXX vs an ETF, NOKIA in Helsinki in euros), so it must be
 * a New York listing, in US dollars, priced within 25% of the chart.
 */
export function usListing(ticker: string, chartPrice: () => number | undefined): Promise<boolean> {
  let p = listingCache.get(ticker);
  if (!p) {
    p = (async () => {
      const r = await fetch(URL + encodeURIComponent(ticker));
      const q = r.ok ? (await r.json())?.FormattedQuoteResult?.FormattedQuote?.[0] : null;
      if (!q || q.code !== 0 || q.currencyCode !== 'USD' || !US_EXCHANGE.test(q.exchange ?? '')) return false;
      // the chart's own price (wait a little for it to arrive)
      let mine = chartPrice();
      for (let i = 0; i < 20 && !mine; i++) {
        await new Promise((res) => setTimeout(res, 500));
        mine = chartPrice();
      }
      const theirs = num(q.last);
      return !!mine && theirs > 0 && theirs / mine > 0.8 && theirs / mine < 1.25;
    })().catch(() => false);
    // a failed check (offline) is tried again next time
    p.then((ok) => ok || listingCache.delete(ticker));
    listingCache.set(ticker, p);
  }
  return p;
}

type Sub = { cbs: Set<(q: StockQuote | null) => void>; last: StockQuote | null; timer: ReturnType<typeof setInterval> | null };
const subs = new Map<string, Sub>();

/** Follow a ticker's real price; returns the unsubscribe. The callback gets null when there is no quote. */
export function watchStockQuote(ticker: string, cb: (q: StockQuote | null) => void): () => void {
  let s = subs.get(ticker);
  if (!s) {
    const sub: Sub = { cbs: new Set(), last: null, timer: null };
    const poll = () =>
      fetchQuote(ticker)
        .then((q) => {
          sub.last = q;
          sub.cbs.forEach((f) => f(q));
        })
        .catch(() => {
          /* keep the last one; try again next round */
        });
    poll();
    sub.timer = setInterval(poll, EVERY);
    subs.set(ticker, sub);
    s = sub;
  } else if (s.last) cb(s.last);
  s.cbs.add(cb);
  return () => {
    const cur = subs.get(ticker);
    if (!cur) return;
    cur.cbs.delete(cb);
    if (!cur.cbs.size) {
      if (cur.timer) clearInterval(cur.timer);
      subs.delete(ticker);
    }
  };
}
