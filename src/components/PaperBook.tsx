import { IconPlus, IconSettings, IconX } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { dirClass, fmtDateTime, fmtPct, fmtPrice, fmtTime } from '../lib/format';
import { market, useTicker } from '../lib/market';
import { addFunds, cancelAllOrders, cancelOrder, closePosition, fmtMoney, fmtSize, HOW_LABEL, resetAccount, setFees, setTpSl, useCrossPrices, usePaper } from '../lib/paper';
import { available, equity, feeRate, initialMargin, leverageOf, liqPrice, openPnl, rules, START_BALANCE, stats, TOP_UP, unrealised, usedMargin, type Fill, type Order, type Position } from '../lib/paperCore';
import { useStore } from '../lib/store';
import { plainName, type Coin } from '../lib/symbols';
import { num, plainPrice } from './PaperTicket';

/** The account's worth and open profit, following every price of its positions. */
export function usePaperTotals() {
  const acc = usePaper((s) => s.acc);
  // (a text of the prices: this re-renders when one of them changes, and only then)
  const prices = useStore(market, (s) =>
    Object.keys(acc.positions)
      .map((c) => s.tickers[c]?.last ?? 0)
      .join(','),
  );
  return useMemo(() => {
    const eq = equity(acc, (c) => market.get().tickers[c]?.last);
    return { acc, equity: eq, open: eq - acc.balance, total: eq - acc.start, totalPct: (eq / acc.start - 1) * 100, used: usedMargin(acc), free: available(acc) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [acc, prices]);
}

/** the most one "Add" puts in (beyond it a number this size loses its cents) */
const MOST_ADDED = 1e12;
/** "250000", "250,000", "250k", "2.5m", "1b" → the amount; NaN when it is not one */
function amountOf(text: string): number {
  const m = /^\$?\s*(\d[\d,]*\.?\d*|\.\d+)\s*([kmb])?$/i.exec(text.trim());
  if (!m) return NaN;
  const v = parseFloat(m[1].replace(/,/g, '')) * ({ k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? '').toLowerCase()] ?? 1);
  return v > 0 && v <= MOST_ADDED ? v : NaN;
}

/** More pretend money: any amount typed, or the quick button for another 10,000. */
function MoreMoney() {
  const [text, setText] = useState('');
  const amount = amountOf(text);
  const add = () => {
    if (!(amount > 0)) return;
    addFunds(amount);
    setText('');
  };
  return (
    <div className="pt-funds">
      <div className="pt-input pt-funds-amt" title="Add any amount of pretend money: type it (500000, 500k, 2m) and press Add or Enter">
        <input inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="Amount" aria-label="Amount of pretend money to add" />
        <button type="button" disabled={!(amount > 0)} onClick={add}>
          Add
        </button>
      </div>
      <button className="pt-more" onClick={() => addFunds()} title={`The quick one: adds ${fmtMoney(TOP_UP)} of pretend money to your balance. Press again for another ${fmtMoney(TOP_UP)}.`}>
        <IconPlus size={13} stroke={2.5} /> Get more money
      </button>
    </div>
  );
}

/** The account in numbers, with "Get more money" and its settings (fees, start over). */
export function PaperAccount() {
  const t = usePaperTotals();
  const [menu, setMenu] = useState(false);
  return (
    <div className="pt-acct">
      <div className="pt-stat big" title="What the account is worth right now: the balance plus the profit or loss of every open position">
        <span>Equity</span>
        <b>{fmtMoney(t.equity)}</b>
      </div>
      <div className="pt-stat" title={`Profit or loss on the ${fmtMoney(t.acc.start)} of pretend money put into the account`}>
        <span>Total P&amp;L</span>
        <b className={dirClass(t.total)}>
          {fmtMoney(t.total, true)} <i>{fmtPct(t.totalPct)}</i>
        </b>
      </div>
      <div className="pt-stat" title="Profit or loss of the positions that are open now">
        <span>Open P&amp;L</span>
        <b className={dirClass(t.open)}>{fmtMoney(t.open, true)}</b>
      </div>
      <div className="pt-stat" title="The wallet: the money put in, plus every finished profit and loss, minus fees">
        <span>Balance</span>
        <b>{fmtMoney(t.acc.balance)}</b>
      </div>
      <div className="pt-stat" title="Balance that is not set aside for an open position. The profit of cross positions counts towards it and their loss against it.">
        <span>Available</span>
        <b>{fmtMoney(t.free)}</b>
      </div>
      <div className="pt-stat" title="Set aside for the open positions">
        <span>In positions</span>
        <b>{fmtMoney(t.used)}</b>
      </div>
      <MoreMoney />
      <button className={`pt-gear ${menu ? 'on' : ''}`} onClick={() => setMenu((v) => !v)} title="Paper account settings: fees, start over" aria-label="Paper account settings">
        <IconSettings size={15} stroke={1.75} />
      </button>
      {menu && <AccountMenu onClose={() => setMenu(false)} />}
    </div>
  );
}

function AccountMenu({ onClose }: { onClose: () => void }) {
  const acc = usePaper((s) => s.acc);
  const [sure, setSure] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t && !box.current?.contains(t) && !t.closest?.('.pt-gear')) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', key);
    };
  }, [onClose]);
  return (
    <div className="pt-menu" ref={box}>
      <label
        className="pt-check"
        title="Each market's own exchange rates, on the value traded. Binance: 0.05% on market, stop, take-profit and stop-loss fills, 0.02% on limit fills. Bybit: 0.055% and 0.02%. Hyperliquid: 0.045% and 0.015%. Funding and what a liquidation costs are part of the position and always count."
      >
        <input type="checkbox" checked={acc.fees} onChange={(e) => setFees(e.target.checked)} />
        Charge exchange trading fees
      </label>
      <div className="pt-menu-sep" />
      <div className="pt-menu-row">
        <button
          className={`link-btn danger ${sure ? 'sure' : ''}`}
          onClick={() => {
            if (!sure) return setSure(true);
            resetAccount();
            onClose();
          }}
        >
          {sure ? 'Yes, clear everything' : 'Reset account'}
        </button>
      </div>
      <div className="pt-menu-note">
        {sure ? 'Positions, orders and history are removed. This cannot be undone.' : `Starts the account over with ${fmtMoney(START_BALANCE)} of pretend money. For more without starting over, use Get more money.`}
      </div>
    </div>
  );
}

type Tab = 'positions' | 'orders' | 'history';

/** Positions, waiting orders and the history of fills. */
export function PaperBook({ onCoin }: { onCoin: (c: Coin) => void }) {
  const acc = usePaper((s) => s.acc);
  const [tab, setTab] = useState<Tab>('positions');
  const positions = Object.values(acc.positions).sort((a, b) => b.openedAt - a.openedAt);
  const orders = acc.orders;
  return (
    <div className="pt-book">
      <div className="pt-tabs">
        <button className={tab === 'positions' ? 'on' : ''} onClick={() => setTab('positions')}>
          Positions{positions.length > 0 && <em>{positions.length}</em>}
        </button>
        <button className={tab === 'orders' ? 'on' : ''} onClick={() => setTab('orders')}>
          Orders{orders.length > 0 && <em>{orders.length}</em>}
        </button>
        <button className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>
          History
        </button>
        {tab === 'orders' && orders.length > 1 && (
          <button className="link-btn small pt-tabs-act" onClick={cancelAllOrders}>
            Cancel all
          </button>
        )}
      </div>
      <div className="pt-list">
        {tab === 'positions' &&
          (positions.length ? (
            <>
              <div className="pt-row pt-pos pt-head">
                <span>Market</span>
                <span className="r">Size</span>
                <span className="r" title="The price you got in at, and under it the price now">Entry / now</span>
                <span className="r">Liquidation</span>
                <span className="r">P&amp;L</span>
                <span className="r">TP / SL</span>
                <span />
              </div>
              {positions.map((p) => (
                <PositionRow key={p.coin} p={p} onCoin={onCoin} />
              ))}
            </>
          ) : (
            <div className="pt-empty">No open positions. Pick a size and press Buy / Long or Sell / Short: it trades the market on your chart, with pretend money.</div>
          ))}
        {tab === 'orders' &&
          (orders.length ? (
            <>
              <div className="pt-row pt-ord pt-head">
                <span>Market</span>
                <span>Order</span>
                <span className="r">Price</span>
                <span className="r">Size</span>
                <span className="r">TP / SL</span>
                <span className="r">Placed</span>
                <span />
              </div>
              {orders.map((o) => (
                <OrderRow key={o.id} o={o} onCoin={onCoin} />
              ))}
            </>
          ) : (
            <div className="pt-empty">No waiting orders. Limit and stop orders wait here until the price reaches them; you can also drag their line on the chart.</div>
          ))}
        {tab === 'history' && <History fills={acc.fills} onCoin={onCoin} />}
      </div>
    </div>
  );
}

function PositionRow({ p, onCoin }: { p: Position; onCoin: (c: Coin) => void }) {
  const acc = usePaper((s) => s.acc);
  const t = useTicker(p.coin);
  const px = t?.last;
  const pnl = px ? openPnl(p, px) : undefined;
  // (a cross position's liquidation price moves with the other cross positions' prices)
  useCrossPrices();
  const liq = liqPrice(p, acc);
  const [edit, setEdit] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const name = plainName(p.coin);
  const close = (share: number) => void closePosition(p.coin, share).then(setErr);
  const venue = rules(p.coin).venue;
  const funded = p.funding ?? 0;
  return (
    <>
      <div className="pt-row pt-pos">
        <span data-k="Market">
          <button className="pt-coin" data-coin={p.coin} onClick={() => onCoin(p.coin)} title={`Show ${name} on the chart`}>
            {name}
          </button>
          <i className={`pt-side ${p.side}`}>
            {p.side === 'long' ? 'Long' : 'Short'} {leverageOf(p).toFixed(leverageOf(p) < 10 ? 1 : 0).replace(/\.0$/, '')}x
          </i>
          <small title={p.cross ? 'Cross margin: your whole balance stands behind this position' : 'Isolated margin: this position has its own money and can lose no more than that'}>{p.cross ? 'Cross' : 'Isolated'}</small>
        </span>
        <span className="r" data-k="Size" title={`${p.cross ? 'What it takes from your free balance (cross margin: the whole balance stands behind it)' : 'Set aside for it (margin, with its open loss)'}: ${fmtMoney(p.margin)}${funded ? ` · funding ${funded > 0 ? 'paid' : 'received'} so far: ${fmtMoney(Math.abs(funded))}` : ''}`}>
          {fmtSize(p.size)}
          <small>{fmtMoney(p.size * (px ?? p.entry))}</small>
        </span>
        <span className="r" data-k="Entry / now">
          {fmtPrice(p.coin, p.entry)}
          <small>{fmtPrice(p.coin, px)}</small>
        </span>
        <span className="r pt-liq" data-k="Liquidation" title={
            p.cross
              ? `Cross margin: when ${venue ? `${venue}'s mark price for ${name}` : 'the price'} gets here, your balance no longer covers what your cross positions have to keep. They are all closed by force and the balance is lost. This price moves with your balance and your other cross positions.`
              : venue
                ? `When ${venue}'s mark price for ${name} gets here the position is closed by force (${venue}'s own margin table and formula)`
                : 'At this price the position is closed by force and its cost is lost'
          }
        >
          {liq > 0 ? fmtPrice(p.coin, liq) : 'none'}
        </span>
        <span
          className={`r pt-pnl ${dirClass(pnl)}`}
          data-k="P&L"
          title={pnl == null || !px ? undefined : `At the price showing, in % of what was set aside (${fmtMoney(initialMargin(p))}). Closing now would also cost the fee, about ${fmtMoney(p.size * px * feeRate(acc, 'market', p.coin))}, and what the order book takes.`}
        >
          {fmtMoney(pnl, true)}
          <small>{pnl == null ? '' : fmtPct((pnl / initialMargin(p)) * 100)}</small>
        </span>
        <span className="r" data-k="TP / SL">
          <button className="pt-tpsl" onClick={() => setEdit((v) => !v)} title="Set, change or remove the take profit and the stop loss (or drag their lines on the chart)">
            <b className={p.tp != null ? 'up' : ''}>{p.tp != null ? fmtPrice(p.coin, p.tp) : 'Add TP'}</b>
            <b className={p.sl != null ? 'down' : ''}>{p.sl != null ? fmtPrice(p.coin, p.sl) : 'Add SL'}</b>
          </button>
        </span>
        <span className="pt-acts">
          <button className="link-btn small" onClick={() => close(0.5)} title="Close half of it at the price right now">
            Half
          </button>
          <button className="link-btn small danger" onClick={() => close(1)} title="Close the whole position at the price right now">
            Close
          </button>
        </span>
      </div>
      {edit && <TpSlEditor p={p} onClose={() => setEdit(false)} />}
      {err && (
        <div className="pt-row-msg bad" onClick={() => setErr(null)}>
          {err}
        </div>
      )}
    </>
  );
}

function TpSlEditor({ p, onClose }: { p: Position; onClose: () => void }) {
  const [tp, setTp] = useState(p.tp != null ? plainPrice(p.coin, p.tp) : '');
  const [sl, setSl] = useState(p.sl != null ? plainPrice(p.coin, p.sl) : '');
  const [err, setErr] = useState<string | null>(null);
  const long = p.side === 'long';
  // what each would make final, shown while typing
  const at = (s: string) => {
    const v = num(s);
    return v > 0 ? fmtMoney(unrealised(p, v), true) : '';
  };
  const save = () => {
    const read = (s: string, what: string): number | null | string => (s.trim() === '' ? null : num(s) > 0 ? num(s) : `The ${what} is not a price.`);
    const a = read(tp, 'take profit');
    const b = read(sl, 'stop loss');
    if (typeof a === 'string') return setErr(a);
    if (typeof b === 'string') return setErr(b);
    // only what was changed is checked against the price of now
    const patch: { tp?: number | null; sl?: number | null } = {};
    if (a !== (p.tp ?? null)) patch.tp = a;
    if (b !== (p.sl ?? null)) patch.sl = b;
    const e = setTpSl(p.coin, patch);
    if (e) return setErr(e);
    onClose();
  };
  return (
    <div className="pt-edit">
      <label>
        <span>Take profit ({long ? 'above' : 'below'} the price)</span>
        <div className="pt-input">
          <input autoFocus inputMode="decimal" value={tp} onChange={(e) => setTp(e.target.value)} placeholder="none" onKeyDown={(e) => e.key === 'Enter' && save()} aria-label="Take profit price" />
          <i className="up">{at(tp)}</i>
        </div>
      </label>
      <label>
        <span>Stop loss ({long ? 'below' : 'above'} the price)</span>
        <div className="pt-input">
          <input inputMode="decimal" value={sl} onChange={(e) => setSl(e.target.value)} placeholder="none" onKeyDown={(e) => e.key === 'Enter' && save()} aria-label="Stop loss price" />
          <i className="down">{at(sl)}</i>
        </div>
      </label>
      <button className="link-btn" onClick={save}>
        Save
      </button>
      <button className="pt-x" onClick={onClose} title="Close without changing anything" aria-label="Close">
        <IconX size={12} stroke={2.25} />
      </button>
      {err && <div className="pt-row-msg bad">{err}</div>}
    </div>
  );
}

function OrderRow({ o, onCoin }: { o: Order; onCoin: (c: Coin) => void }) {
  const name = plainName(o.coin);
  return (
    <div className="pt-row pt-ord">
      <span data-k="Market">
        <button className="pt-coin" data-coin={o.coin} onClick={() => onCoin(o.coin)} title={`Show ${name} on the chart`}>
          {name}
        </button>
      </span>
      <span data-k="Order">
        <i className={`pt-side ${o.side}`}>
          {o.side === 'long' ? 'Buy' : 'Sell'} {o.type}
        </i>
        {o.reduceOnly && <i className="pt-tag">reduce</i>}
      </span>
      <span className="r" data-k="Price">
        {fmtPrice(o.coin, o.price)}
      </span>
      <span className="r" data-k="Size">
        {fmtSize(o.size)}
        <small>
          {fmtMoney(o.size * o.price)}
          {o.reduceOnly ? '' : ` · ${o.leverage}x${o.cross ? ' cross' : ''}`}
        </small>
      </span>
      <span className="r pt-two-lines" data-k="TP / SL">
        <b className={o.tp != null ? 'up' : ''}>{o.tp != null ? fmtPrice(o.coin, o.tp) : '—'}</b>
        <b className={o.sl != null ? 'down' : ''}>{o.sl != null ? fmtPrice(o.coin, o.sl) : '—'}</b>
      </span>
      <span className="r muted" data-k="Placed">
        {fmtDateTime(o.createdAt)}
      </span>
      <span className="pt-acts">
        <button className="link-btn small danger" onClick={() => cancelOrder(o.id)}>
          Cancel
        </button>
      </span>
    </div>
  );
}

const ACTION = (f: Fill) => (f.how === 'liq' ? 'Liquidated' : f.how === 'funding' ? 'Funding' : `${f.side === 'long' ? 'Buy' : 'Sell'}${f.how === 'market' ? '' : ` · ${HOW_LABEL[f.how]}`}`);

function History({ fills, onCoin }: { fills: Fill[]; onCoin: (c: Coin) => void }) {
  const acc = usePaper((s) => s.acc);
  const s = useMemo(() => stats(acc), [acc]);
  if (!fills.length) return <div className="pt-empty">Nothing yet. Every buy and sell is listed here, with what it made or lost.</div>;
  const today = new Date().toDateString();
  return (
    <>
      <div className="pt-stats">
        <span>
          Realised <b className={dirClass(s.realised)}>{fmtMoney(s.realised, true)}</b>
        </span>
        <span>
          Closed <b>{s.closed}</b>
        </span>
        <span title="Share of closes that made money after fees">
          Won <b>{s.closed ? `${Math.round((s.wins / s.closed) * 100)}%` : '—'}</b>
        </span>
        <span>
          Best <b className="up">{s.best > 0 ? fmtMoney(s.best, true) : '—'}</b>
        </span>
        <span>
          Worst <b className="down">{s.worst < 0 ? fmtMoney(s.worst, true) : '—'}</b>
        </span>
        <span>
          Fees <b>{fmtMoney(s.fees)}</b>
        </span>
        <span title="Funding paid on open positions, all payments together (a plus: more was received than paid)">
          Funding <b className={dirClass(-s.funding)}>{s.funding ? fmtMoney(-s.funding, true) : '—'}</b>
        </span>
      </div>
      <div className="pt-row pt-fill pt-head">
        <span>Time</span>
        <span>Market</span>
        <span>What</span>
        <span className="r">Price</span>
        <span className="r">Size</span>
        <span className="r">Fee</span>
        <span className="r">P&amp;L</span>
      </div>
      {[...fills]
        .reverse()
        .slice(0, 200)
        .map((f) => {
          const funding = f.how === 'funding';
          // (a funding payment is its own line: what was paid is the loss, what was received the gain)
          const net = funding ? -f.fee : f.pnl == null ? undefined : f.pnl - f.fee;
          return (
            <div key={f.id} className="pt-row pt-fill">
              <span className="muted" data-k="Time" title={new Date(f.ts).toLocaleString()}>
                {new Date(f.ts).toDateString() === today ? fmtTime(f.ts) : fmtDateTime(f.ts)}
              </span>
              <span data-k="Market">
                <button className="pt-coin" data-coin={f.coin} onClick={() => onCoin(f.coin)}>
                  {plainName(f.coin)}
                </button>
              </span>
              <span data-k="What" className={f.how === 'liq' ? 'down' : funding ? 'muted' : f.side === 'long' ? 'up' : 'down'}>
                {ACTION(f)}
              </span>
              <span className="r" data-k="Price">
                {fmtPrice(f.coin, f.price)}
              </span>
              <span className="r" data-k="Size">
                {fmtSize(f.size)}
                <small>{fmtMoney(f.size * f.price)}</small>
              </span>
              <span className="r muted" data-k="Fee">
                {f.fee && !funding ? fmtMoney(f.fee) : '—'}
              </span>
              <span className={`r pt-pnl ${dirClass(net)}`} data-k="P&L" title={funding ? 'Funding on the open position, at the exchange’s rate for that time' : net == null ? 'Opened or added to a position: nothing is final yet' : f.how === 'liq' ? 'The loss and the exchange’s liquidation fee' : 'After this fill’s fee'}>
                {net == null ? '—' : fmtMoney(net, true)}
              </span>
            </div>
          );
        })}
    </>
  );
}
