/** Tiny auto-reconnecting WebSocket wrapper. */
export interface ReWsOptions {
  url: string;
  onOpen?: (ws: WebSocket) => void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onMessage: (data: any) => void;
  /** send a keep-alive every n ms */
  ping?: { every: number; payload: string };
  onStatus?: (up: boolean) => void;
  /**
   * This stream normally sends something at least this often (ms). Longer silence means the connection
   * died without saying so, and it is opened again.
   */
  quietMs?: number;
  /** the connection is back after having dropped: whatever was sent meanwhile was missed */
  onReopen?: () => void;
}

/*
 * A phone that locks, an app sent to the background or a laptop that sleeps leaves connections that still
 * look open but never deliver again, and nothing tells the page. Prices then stand still, and every number
 * worked out from them (the 24h %) is wrong until the app is restarted. So every connection is checked:
 *  - every few seconds: a stream that should be talking (quietMs, or one we ping) and has gone silent
 *    is opened again;
 *  - when the app comes back (it was hidden for a while, its clock jumped, or the internet returned):
 *    each connection gets a few seconds to show it is alive, or it is opened again.
 */
const BEAT_MS = 4000;
/** timers that stood still this long mean the page was frozen (a hidden browser tab still ticks once a minute) */
const FROZEN_MS = 90_000;
/** hidden for less than this, connections are trusted as they are */
const AWAY_MS = 30_000;
/** how long a connection has to show it is alive after the app comes back */
const PROVE_MS = 8000;

const checks = new Set<(woke: boolean) => void>();
const wakeListeners = new Set<(awayMs: number) => void>();

/** Run `fn` when the app comes back after being asleep or in the background for a while. */
export function onWake(fn: (awayMs: number) => void): () => void {
  wakeListeners.add(fn);
  return () => {
    wakeListeners.delete(fn);
  };
}

let lastWake = 0;
function wake(awayMs: number) {
  // coming back is often noticed twice (the page shows again, then the clock is seen to have jumped)
  const now = Date.now();
  if (now - lastWake < 5000) return;
  lastWake = now;
  checks.forEach((c) => c(true));
  wakeListeners.forEach((f) => f(awayMs));
}

if (typeof window !== 'undefined') {
  let lastBeat = Date.now();
  let hiddenAt = document.hidden ? Date.now() : 0;
  setInterval(() => {
    const now = Date.now();
    const gap = now - lastBeat;
    lastBeat = now;
    if (gap > FROZEN_MS) wake(gap);
    else checks.forEach((c) => c(false));
  }, BEAT_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenAt = Date.now();
      return;
    }
    const away = hiddenAt ? Date.now() - hiddenAt : 0;
    hiddenAt = 0;
    if (away > AWAY_MS) wake(away);
  });
  window.addEventListener('online', () => wake(0));
  // a page restored from the back/forward cache comes back with its connections closed
  window.addEventListener('pageshow', (e) => e.persisted && wake(FROZEN_MS));
}

export function reconnectingWs(opts: ReWsOptions): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry = 0;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  /** when anything last arrived on the current connection */
  let lastFrame = 0;
  /** after a wake-up: the connection must deliver something by this time */
  let proveBy = 0;
  let everOpen = false;
  // a stream we ping answers each one, so two missed answers mean it is gone
  const quietMs = opts.quietMs ?? (opts.ping ? opts.ping.every * 2 + 5000 : 0);

  const connect = () => {
    if (closed) return;
    clearTimeout(reconnectTimer);
    const sock = new WebSocket(opts.url);
    ws = sock;
    sock.onopen = () => {
      if (ws !== sock) return;
      retry = 0;
      lastFrame = Date.now();
      proveBy = 0;
      opts.onStatus?.(true);
      opts.onOpen?.(sock);
      if (everOpen) opts.onReopen?.();
      everOpen = true;
      if (opts.ping) {
        clearInterval(pingTimer);
        const { every, payload } = opts.ping;
        pingTimer = setInterval(() => sock.readyState === 1 && sock.send(payload), every);
      }
    };
    sock.onmessage = (ev) => {
      if (ws !== sock) return;
      lastFrame = Date.now();
      if (typeof ev.data !== 'string' || ev.data === 'pong') return;
      try {
        opts.onMessage(JSON.parse(ev.data));
      } catch {
        /* ignore non-json frames */
      }
    };
    sock.onclose = () => {
      // a connection we already replaced: its late goodbye changes nothing
      if (ws !== sock) return;
      clearInterval(pingTimer);
      opts.onStatus?.(false);
      if (closed) return;
      const delay = Math.min(15_000, 500 * 2 ** retry++);
      reconnectTimer = setTimeout(connect, delay);
    };
    sock.onerror = () => sock.close();
  };

  /** drop a connection that has gone dead and open a fresh one now (a dead one can take minutes to close) */
  const reopen = () => {
    const old = ws;
    ws = null;
    clearInterval(pingTimer);
    if (old) {
      old.onopen = old.onmessage = old.onclose = old.onerror = null;
      try {
        old.close();
      } catch {
        /* already gone */
      }
    }
    opts.onStatus?.(false);
    retry = 0;
    connect();
  };

  const check = (woke: boolean) => {
    if (closed) return;
    const sock = ws;
    const now = Date.now();
    if (!sock || sock.readyState === WebSocket.CLOSED || sock.readyState === WebSocket.CLOSING) {
      // waiting for its next try: the app is back, so try now
      if (woke) {
        retry = 0;
        connect();
      }
      return;
    }
    if (sock.readyState !== WebSocket.OPEN) {
      // a connection attempt that has been hanging since before the app slept
      if (woke) reopen();
      return;
    }
    if (woke) {
      proveBy = now + PROVE_MS;
      if (opts.ping) sock.send(opts.ping.payload);
      return;
    }
    if (proveBy && now >= proveBy) {
      const silent = lastFrame < proveBy - PROVE_MS;
      proveBy = 0;
      if (silent) return reopen();
    }
    if (quietMs && now - lastFrame > quietMs) reopen();
  };
  checks.add(check);
  connect();

  return () => {
    closed = true;
    checks.delete(check);
    clearInterval(pingTimer);
    clearTimeout(reconnectTimer);
    ws?.close();
  };
}
