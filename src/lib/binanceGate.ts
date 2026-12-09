/**
 * Every Binance REST request goes through here.
 *
 * Binance allows 2400 "weight" a minute per internet connection on futures (6000 on spot). Going over
 * gives 429s, and carrying on after those gets the connection banned (418) for minutes or longer — and
 * a ban stops every chart, list and heatmap at once. So:
 *  - each request's weight is counted (klines cost 1–10 depending on how many candles), and the app keeps
 *    to half of Binance's limit; past that, requests wait for the next minute;
 *  - at most a few requests run at the same time;
 *  - a 429 or 418 pauses every Binance request until Binance says it's fine again (the ban message says
 *    until when), then they continue by themselves. Nothing ever shows "klines 418" to the user.
 */
import { createStore } from './store';

type Host = 'futures' | 'spot';
// half of Binance's 2400 / 6000 a minute — shared by every Crammer tab in this browser (see `shared` below),
// leaving room for the phone on the same Wi-Fi.
// A local dev server is on the same internet connection as the real site's open tabs but can't see their
// budget (another address = another localStorage), so it keeps to a small slice and can never push them over.
const BUDGET: Record<Host, number> = import.meta.env.DEV ? { futures: 300, spot: 750 } : { futures: 1200, spot: 3000 };
const PARALLEL = 6;

interface HostState {
  minute: number;
  used: number;
  inflight: number;
  pausedUntil: number;
}
const state: Record<Host, HostState> = {
  futures: { minute: 0, used: 0, inflight: 0, pausedUntil: 0 },
  spot: { minute: 0, used: 0, inflight: 0, pausedUntil: 0 },
};

/*
 * All Crammer tabs in this browser share one internet connection, so they share one budget and one pause:
 * the weight used this minute and "Binance said wait until …" live in localStorage, where every tab sees them.
 */
const shared = {
  pause(host: Host): number {
    try {
      return +(localStorage.getItem(`term.bin.pause.${host}`) ?? 0) || 0;
    } catch {
      return 0;
    }
  },
  setPause(host: Host, until: number) {
    try {
      if (until > shared.pause(host)) localStorage.setItem(`term.bin.pause.${host}`, String(until));
    } catch {
      /* private mode: this tab alone */
    }
  },
  used(host: Host, minute: number): number {
    try {
      const v = JSON.parse(localStorage.getItem(`term.bin.used.${host}`) ?? 'null') as { m: number; w: number } | null;
      return v && v.m === minute ? v.w : 0;
    } catch {
      return 0;
    }
  },
  add(host: Host, minute: number, weight: number) {
    try {
      localStorage.setItem(`term.bin.used.${host}`, JSON.stringify({ m: minute, w: shared.used(host, minute) + weight }));
    } catch {
      /* private mode */
    }
  },
};

/** whether Binance has asked to wait right now (any tab) — charts then load from another source instead */
export function binancePaused(host: Host = 'futures'): boolean {
  return Math.max(state[host].pausedUntil, shared.pause(host)) > Date.now();
}

/** when Binance has asked us to wait (0 = not waiting) — for "loading again in 40 s" messages */
export const binanceWait = createStore<{ until: number }>({ until: 0 });

const hostOf = (url: string): Host | null => (url.includes('fapi.binance.com') ? 'futures' : url.includes('api.binance.com') ? 'spot' : null);

/** Binance's weight for a request (its documented costs, rounded up when unsure) */
function weightOf(url: string, host: Host): number {
  const u = new URL(url);
  const p = u.pathname;
  if (p.endsWith('/klines') || p.endsWith('/continuousKlines') || p.endsWith('/markPriceKlines')) {
    const lim = +(u.searchParams.get('limit') ?? 500);
    return lim < 100 ? 1 : lim < 500 ? 2 : lim <= 1000 ? 5 : 10;
  }
  if (p.endsWith('/ticker/24hr')) return u.searchParams.has('symbol') ? (host === 'spot' ? 2 : 1) : host === 'spot' ? 80 : 40;
  if (p.endsWith('/exchangeInfo')) return host === 'spot' ? 20 : 1;
  if (p.endsWith('/aggTrades') || p.endsWith('/trades')) return 20;
  if (p.endsWith('/depth')) {
    const lim = +(u.searchParams.get('limit') ?? (host === 'spot' ? 100 : 500));
    return host === 'spot' ? (lim <= 100 ? 5 : lim <= 500 ? 25 : lim <= 1000 ? 50 : 250) : lim <= 50 ? 2 : lim <= 100 ? 5 : lim <= 500 ? 10 : 20;
  }
  return 1;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** the longest a request waits for a pause to end before giving up with a plain-words error */
const MAX_WAIT = 10 * 60_000;

export class BinanceBusyError extends Error {}

/**
 * fetch() for Binance REST URLs: within the weight budget, a few at a time, pausing on 429 / 418.
 * `background` work (scanners filling in hundreds of coins) gets three quarters of the budget, so what the
 * user just opened (a chart, the heatmap) never waits behind it.
 */
export async function binanceFetch(url: string, init?: RequestInit, background = false, failFast = false): Promise<Response> {
  const host = hostOf(url);
  if (!host) return fetch(url, init);
  const st = state[host];
  const weight = weightOf(url, host);
  const budget = background ? Math.floor(BUDGET[host] * 0.75) : BUDGET[host];
  const parallel = background ? PARALLEL - 2 : PARALLEL;
  for (let attempt = 0; ; attempt++) {
    // Binance asked us (or another Crammer tab) to wait
    st.pausedUntil = Math.max(st.pausedUntil, shared.pause(host));
    if (st.pausedUntil > binanceWait.get().until) binanceWait.set({ until: st.pausedUntil });
    const pause = st.pausedUntil - Date.now();
    // the caller has another source to try (a chart: Bybit / Binance spot) rather than waiting
    if (pause > 0 && failFast) throw new BinanceBusyError('Binance is busy right now');
    if (pause > 0) {
      if (pause > MAX_WAIT) {
        const t = new Date(st.pausedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
        throw new BinanceBusyError(`Binance has paused requests from this connection until ${t} — this fills in by itself then`);
      }
      await sleep(pause + 250);
      continue;
    }
    // a few at a time
    if (st.inflight >= parallel) {
      await sleep(120);
      continue;
    }
    // within this minute's budget
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== st.minute) {
      st.minute = minute;
      st.used = 0;
    }
    // this minute's weight, counted across every open tab
    const used = Math.max(st.used, shared.used(host, minute));
    if (used + weight > budget && used > 0) {
      await sleep((minute + 1) * 60_000 - Date.now() + 300 + Math.random() * 1500);
      continue;
    }
    st.used = used + weight;
    shared.add(host, minute, weight);
    st.inflight++;
    let res: Response;
    try {
      res = await fetch(url, init);
    } finally {
      st.inflight--;
    }
    if (res.status !== 429 && res.status !== 418) return res;
    // too many: everything waits — until the end of the ban (Binance says when), or into the next minute
    const body = await res.text().catch(() => '');
    const until = +(body.match(/banned until (\d{12,})/)?.[1] ?? 0);
    st.pausedUntil = Math.max(st.pausedUntil, until > Date.now() ? until + 1000 : (Math.floor(Date.now() / 60_000) + 1) * 60_000 + 2000 * (attempt + 1));
    // every other Crammer tab stops too: nothing keeps knocking while Binance says wait
    shared.setPause(host, st.pausedUntil);
    binanceWait.set({ until: Math.max(state.futures.pausedUntil, state.spot.pausedUntil) });
    if (attempt >= 6) throw new BinanceBusyError('Binance is busy right now — this fills in by itself in a moment');
  }
}

/**
 * A loading problem in plain words (never "klines 418"), and whether trying again later can fix it.
 * Things that can't be fixed by waiting ("1s candles aren't available…") keep their own message.
 */
export function loadProblem(e: unknown, what: string): { text: string; retry: boolean } {
  const msg = e instanceof Error ? e.message : String(e ?? '');
  if (e instanceof BinanceBusyError) return { text: msg, retry: true };
  if (/aren’t available|not available|pick 1m/i.test(msg)) return { text: msg, retry: false };
  return { text: `Couldn't load ${what} just now — trying again…`, retry: true };
}

/** "Loading BTC…", or — while Binance has asked to pause — how long until it continues */
export function loadingText(what: string, now = Date.now()): string {
  const left = Math.ceil((binanceWait.get().until - now) / 1000);
  return left > 0 ? `Binance asked to slow down — loading ${what} in ${left}s` : `Loading ${what}…`;
}
