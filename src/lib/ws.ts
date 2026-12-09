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
 *  - when the app comes back to the screen after a while, or the internet returns: each connection gets
 *    a few seconds to show it is alive, or it is opened again;
 *  - when the page was frozen (nothing of it ran for a while: the browser put a background tab to sleep,
 *    the phone locked, the laptop's lid was shut): every connection is opened afresh at once. What piled
 *    up on the old ones is history by now, and working through it would only delay the present; each
 *    stream fetches what it missed when it reopens.
 */
const BEAT_MS = 4000;
/**
 * Nothing here ran for this long (no message arrived, no timer ticked): the page was frozen. A tab that
 * is merely in the background never gets near it: the exchanges' messages keep arriving every second.
 */
const FROZEN_MS = 20_000;
/** hidden for less than this, connections are trusted as they are */
const AWAY_MS = 30_000;
/** how long a connection has to show it is alive after the app comes back */
const PROVE_MS = 3000;

/** what a check is for: the routine look, the app came back to the screen, or the page was frozen */
type Check = 'beat' | 'woke' | 'frozen';
const checks = new Set<(why: Check) => void>();
const wakeListeners = new Set<(awayMs: number) => void>();

/* ---------------- work that repeats, in a background tab too ---------------- */

interface Job {
  ms: number;
  fn: () => void;
  last: number;
}
const jobs = new Set<Job>();
/** in the background a job runs at most this often */
const BACKGROUND_MS = 500;
function runJob(job: Job, now: number) {
  job.last = now;
  try {
    job.fn();
  } catch {
    /* one job's trouble is not the others' */
  }
}

/**
 * setInterval that keeps time in a background tab. A browser slows a hidden tab's timers down to once a
 * second, and after five minutes to once a minute; a price written by a timer then stands still in the
 * tab's title. The exchanges' messages are not slowed down, and they arrive all the time: in a hidden
 * tab every arriving message runs whatever is due (see `nudge`), at most twice a second per job, so
 * the tab does very little there and still shows the price of this moment.
 * (Doing little matters by itself: a background tab that keeps the processor busy is what browsers
 * freeze to save energy, and a frozen tab shows nothing new at all.)
 */
export function every(ms: number, fn: () => void): () => void {
  const job: Job = { ms, fn, last: Date.now() };
  jobs.add(job);
  const timer = setInterval(() => {
    const now = Date.now();
    // (in the background no more often than `nudge` would run it)
    if (!document.hidden || now - job.last >= BACKGROUND_MS) runJob(job, now);
  }, ms);
  return () => {
    clearInterval(timer);
    jobs.delete(job);
  };
}

let nextLook = 0;
/** A message arrived while the tab is hidden: run the jobs that are due. */
function nudge(now: number) {
  if (now < nextLook) return;
  nextLook = now + 100;
  for (const job of jobs) if (now - job.last >= Math.max(job.ms, BACKGROUND_MS)) runJob(job, now);
}

/* ---------------- coming back ---------------- */

/** Run `fn` when the app comes back after being asleep or in the background for a while. */
export function onWake(fn: (awayMs: number) => void): () => void {
  wakeListeners.add(fn);
  return () => {
    wakeListeners.delete(fn);
  };
}

let lastWake = 0;
function wake(awayMs: number, why: Check = 'woke') {
  // coming back is often noticed twice (the page shows again, then the internet is reported back);
  // having been frozen is never skipped
  const now = Date.now();
  if (why !== 'frozen' && now - lastWake < 5000) return;
  lastWake = now;
  checks.forEach((c) => c(why));
  wakeListeners.forEach((f) => f(awayMs));
}

/** when anything of this page last ran here: a message arrived, a timer ticked, the page was shown */
let lastRan = Date.now();
/** Called by whatever runs. True when nothing had run for so long that the page was frozen (and says so to everyone). */
function ranNow(now: number): boolean {
  const gap = now - lastRan;
  lastRan = now;
  if (gap <= FROZEN_MS) return false;
  wake(gap, 'frozen');
  return true;
}

if (typeof window !== 'undefined') {
  let hiddenAt = document.hidden ? Date.now() : 0;
  setInterval(() => {
    if (!ranNow(Date.now())) checks.forEach((c) => c('beat'));
  }, BEAT_MS);
  document.addEventListener('visibilitychange', () => {
    const now = Date.now();
    if (document.hidden) {
      hiddenAt = now;
      return;
    }
    const away = hiddenAt ? now - hiddenAt : 0;
    hiddenAt = 0;
    const frozen = ranNow(now);
    // on screen again: everything that repeats runs now, not at its next turn
    for (const job of jobs) runJob(job, now);
    if (!frozen && away > AWAY_MS) wake(away);
  });
  // the browser froze this tab and has let it go on (Chrome says so)
  document.addEventListener('resume', () => ranNow(Date.now()));
  window.addEventListener('online', () => wake(0));
  // a page restored from the back/forward cache comes back with its connections closed
  window.addEventListener('pageshow', (e) => e.persisted && wake(FROZEN_MS, 'frozen'));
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
      const now = Date.now();
      // (the first thing to run after the page was frozen replaces every connection, this one too)
      ranNow(now);
      if (ws !== sock) return;
      lastFrame = now;
      if (document.hidden) nudge(now);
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

  let proveTimer: ReturnType<typeof setTimeout> | undefined;
  const check = (why: Check) => {
    if (closed) return;
    const woke = why !== 'beat';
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
    // the page was frozen: a fresh connection now (see the top of this section)
    if (why === 'frozen') return reopen();
    if (sock.readyState !== WebSocket.OPEN) {
      // a connection attempt that has been hanging since before the app slept
      if (woke) reopen();
      return;
    }
    if (woke) {
      // it is talking right now: nothing to prove
      if (now - lastFrame < 1500) return;
      proveBy = now + PROVE_MS;
      if (opts.ping) sock.send(opts.ping.payload);
      // (looked at as soon as the time is up, not at the next routine look)
      clearTimeout(proveTimer);
      proveTimer = setTimeout(() => check('beat'), PROVE_MS + 50);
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
    clearTimeout(proveTimer);
    ws?.close();
  };
}
