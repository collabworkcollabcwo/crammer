/** Tiny auto-reconnecting WebSocket wrapper. */
export interface ReWsOptions {
  url: string;
  onOpen?: (ws: WebSocket) => void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onMessage: (data: any) => void;
  /** send a keep-alive every n ms */
  ping?: { every: number; payload: string };
  onStatus?: (up: boolean) => void;
}

export function reconnectingWs(opts: ReWsOptions): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry = 0;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  const connect = () => {
    if (closed) return;
    const sock = new WebSocket(opts.url);
    ws = sock;
    sock.onopen = () => {
      retry = 0;
      opts.onStatus?.(true);
      opts.onOpen?.(sock);
      if (opts.ping) {
        clearInterval(pingTimer);
        const { every, payload } = opts.ping;
        pingTimer = setInterval(() => sock.readyState === 1 && sock.send(payload), every);
      }
    };
    sock.onmessage = (ev) => {
      if (typeof ev.data !== 'string' || ev.data === 'pong') return;
      try {
        opts.onMessage(JSON.parse(ev.data));
      } catch {
        /* ignore non-json frames */
      }
    };
    sock.onclose = () => {
      clearInterval(pingTimer);
      opts.onStatus?.(false);
      if (closed) return;
      const delay = Math.min(15_000, 500 * 2 ** retry++);
      reconnectTimer = setTimeout(connect, delay);
    };
    sock.onerror = () => sock.close();
  };
  connect();

  return () => {
    closed = true;
    clearInterval(pingTimer);
    clearTimeout(reconnectTimer);
    ws?.close();
  };
}
