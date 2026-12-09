import { useEffect, useRef, useState } from 'react';
import { dirClass, fmtPct, fmtPrice } from '../lib/format';
import { useTicker } from '../lib/market';
import { fmtMoney, fmtSize, followLiqPreview, orderDraft, paper, placeOrder, previewLiq, priceOf, setCross, setDraft, setLeverage, useCrossPrices, usePaper, type LiqPreview } from '../lib/paper';
import { available, exchangeMaxLeverage, feeRate, liqPriceNew, MAX_LEVERAGE, maxValue, rules, toStep, type Side } from '../lib/paperCore';
import { useStore } from '../lib/store';
import { meta, pairParts, plainName, type Coin } from '../lib/symbols';

/** "1,250.5" → 1250.5; NaN when it is not a number */
export const num = (s: string) => {
  const t = s.replace(/[,\s$]/g, '');
  return t !== '' && /^\d*\.?\d*$/.test(t) ? parseFloat(t) : NaN;
};

/** a price as plain digits for a text field, with the market's own decimals */
export function plainPrice(coin: Coin, v: number): string {
  const a = Math.abs(v);
  const d = meta(coin).priceDecimals ?? (a >= 1000 ? 1 : a >= 10 ? 3 : a >= 0.1 ? 4 : a >= 0.001 ? 6 : 10);
  return v.toFixed(d);
}

const TYPES = [
  { id: 'market', label: 'Market', hint: 'Buy or sell right now, through the offers in the exchange’s order book: a big order gets a slightly worse price than the one showing, as it would for real' },
  { id: 'limit', label: 'Limit', hint: 'Wait for a better price: buy lower, or sell higher, than the price now' },
  { id: 'stop', label: 'Stop', hint: 'Wait for the price to break through: buy when it rises to your price, sell when it falls to it' },
] as const;
type TicketType = (typeof TYPES)[number]['id'];
const SHARES = [10, 25, 50, 75, 100];
/** where the leverage slider stops (any whole number in between can be typed) */
const LEVERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30, 40, 50, 60, 75, 100, 125, 150, 200, 250, 300, 400, 500, 600, 750, MAX_LEVERAGE];
const leverStop = (lev: number) => LEVERS.reduce((best, v, i) => (Math.abs(Math.log(v / lev)) < Math.abs(Math.log(LEVERS[best] / lev)) ? i : best), 0);

/** The order form: market, limit or stop; size; leverage and margin mode; take profit and stop loss; Buy / Sell. */
export function PaperTicket({ coin, onPickCoin }: { coin: Coin; onPickCoin: (c: Coin) => void }) {
  const t = useTicker(coin);
  const acc = usePaper((s) => s.acc);
  const lev = usePaper((s) => s.leverage);
  const formCross = usePaper((s) => s.cross);
  // (the balance free for a new order moves with the cross positions' prices)
  useCrossPrices();
  const catching = usePaper((s) => s.catching.includes(coin));
  const [type, setType] = useState<TicketType>('market');
  const [price, setPrice] = useState('');
  const [amount, setAmount] = useState('');
  const [unit, setUnit] = useState<'usd' | 'coin'>('usd');
  // the take profit and stop loss live where the chart can reach them: there they are lines to drag (see OrderDraft)
  const draft = useStore(orderDraft, (s) => s);
  const tp = draft.coin === coin ? draft.tp : '';
  const sl = draft.coin === coin ? draft.sl : '';
  /** the field whose first line the chart was just asked for */
  const asked = useRef<'tp' | 'sl' | null>(null);
  const [reduce, setReduce] = useState(false);
  const [levText, setLevText] = useState(String(lev));
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  // an order on its way through the exchange's order book (a moment)
  const [sending, setSending] = useState(false);
  useEffect(() => setLevText(String(lev)), [lev]);
  // another market has other prices: the ones typed for the last one go
  useEffect(() => {
    setPrice('');
    // (the same market again, the phone's form reopened: what was set up for it is still there)
    if (orderDraft.get().coin !== coin) setDraft(coin, {});
    setMsg(null);
    setReduce(false);
  }, [coin]);
  // while the chart shows where this leverage would be liquidated, it follows the form (its size, a limit's price)
  const liqNow = useRef<Omit<LiqPreview, 'until'> | null>(null);
  useEffect(() => {
    if (liqNow.current) followLiqPreview(liqNow.current);
  });

  // a "placed" note fades; a refusal stays until the next try
  useEffect(() => {
    if (!msg || msg.bad) return;
    const timer = setTimeout(() => setMsg(null), 2500);
    return () => clearTimeout(timer);
  }, [msg]);

  const parts = pairParts(coin);
  if (parts) {
    liqNow.current = null;
    return (
      <div className="pt-ticket">
        <div className="pt-pair">
          <b>{coin}</b> is one market priced in another, so there is nothing to buy or sell. Pick one of the two:
          <div className="pt-pair-btns">
            {parts.map((c) => (
              <button key={c} className="btn" onClick={() => onPickCoin(c)}>
                Trade {plainName(c)}
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const last = t?.last;
  const pos = acc.positions[coin];
  // a market keeps the margin mode of the position open in it
  const cross = pos ? !!pos.cross : formCross;
  const typed = num(price);
  const px = type === 'market' ? last : typed;
  const amt = num(amount);
  const R = rules(coin);
  // (in the market's own steps of size, as the order will be)
  const size = px && px > 0 && amt > 0 ? toStep(unit === 'usd' ? amt / px : amt, R.step) : 0;
  const value = size * (px ?? 0);
  const rate = feeRate(acc, type, coin);
  const free = available(acc);
  const cost = value / lev;
  const fee = value * rate;
  const name = plainName(coin);

  const setShare = (pct: number) => {
    const p = type === 'market' ? last : typed > 0 ? typed : last;
    if (!p) return;
    if (reduce && pos) {
      // reducing: a share of the open position
      setUnit('coin');
      setAmount(String(+(pos.size * (pct / 100)).toPrecision(10)));
      return;
    }
    // (a hair under the most there is, so the fee still fits after rounding)
    const v = maxValue(free, lev, rate) * (pct / 100) * 0.9995;
    setAmount(unit === 'usd' ? (Math.floor(v * 100) / 100).toFixed(2) : String(+(v / p).toPrecision(8)));
  };

  const submit = async (side: Side) => {
    if (sending) return;
    const now = priceOf(coin);
    if (!now) return setMsg({ text: 'There is no live price for this market yet.', bad: true });
    if (!(amt > 0)) return setMsg({ text: 'Enter a size.', bad: true });
    if (type !== 'market' && !(typed > 0)) return setMsg({ text: 'Enter a price.', bad: true });
    const opt = (s: string, what: string): number | undefined | string => (s.trim() === '' ? undefined : num(s) > 0 ? num(s) : `The ${what} is not a price.`);
    const tpv = opt(tp, 'take profit');
    const slv = opt(sl, 'stop loss');
    if (typeof tpv === 'string') return setMsg({ text: tpv, bad: true });
    if (typeof slv === 'string') return setMsg({ text: slv, bad: true });
    // the size in coins at the price it will trade at (a market order: the price of this very moment)
    const at = type === 'market' ? now : typed;
    const before = paper.get().acc.fills.length;
    setSending(true);
    const err = await placeOrder({ coin, side, type, size: unit === 'usd' ? amt / at : amt, price: type === 'market' ? undefined : typed, leverage: lev, tp: tpv, sl: slv, reduceOnly: reduce || undefined, cross: cross || undefined });
    setSending(false);
    if (err) return setMsg({ text: err, bad: true });
    // what it really got: the average price through the order book
    const fills = paper.get().acc.fills.slice(before).filter((f) => f.coin === coin && f.how === 'market');
    const gotSize = fills.reduce((n, f) => n + f.size, 0);
    const got = fills.length ? fills.reduce((n, f) => n + f.price * f.size, 0) / gotSize : undefined;
    // (the price it got was worse than the one its size was worked out at: it was cut to what the balance covers there)
    const cut = !reduce && gotSize < toStep(unit === 'usd' ? amt / at : amt, R.step) * (1 - 1e-9) ? `: ${fmtSize(gotSize)} ${name}, what the balance covers there` : '';
    setMsg({ text: got ? `${side === 'long' ? 'Bought' : 'Sold'} at ${fmtPrice(coin, got)}${cut}` : `${side === 'long' ? 'Buy' : 'Sell'} ${type} placed at ${fmtPrice(coin, typed)}`, bad: false });
    setDraft(coin, { tp: '', sl: '', tpLine: false, slLine: false, want: null });
  };

  /** One of the two fields: typing in it, and clicking into it (which puts its line on the chart, see OrderDraft). */
  const level = (which: 'tp' | 'sl') => ({
    value: which === 'tp' ? tp : sl,
    onChange: (e: { target: { value: string } }) => setDraft(coin, { [which]: e.target.value, [`${which}Line`]: true }),
    onFocus: () => setDraft(coin, { [`${which}Line`]: true }),
    // an empty one: the chart puts a first line a little way from the price, to drag from there
    onPointerDown: () => {
      if ((which === 'tp' ? tp : sl).trim()) return;
      asked.current = which;
      setDraft(coin, { [`${which}Line`]: true, want: which });
    },
    onClick: (e: { currentTarget: HTMLInputElement }) => {
      if (asked.current !== which) return;
      asked.current = null;
      // (no chart is showing this market: nothing was put there, and nothing should be later)
      if (orderDraft.get().want) setDraft(coin, { want: null });
      // the price the chart put in is selected, so typing replaces it
      else e.currentTarget.select();
    },
  });
  // moving the leverage shows on the chart where it would be liquidated
  const liqEntry = type === 'market' || !(typed > 0) ? undefined : typed;
  const changeLeverage = (n: number) => {
    setLeverage(n);
    if (!reduce) previewLiq({ coin, lev: Math.min(MAX_LEVERAGE, Math.max(1, Math.round(n) || 1)), size, entry: liqEntry, cross });
  };
  // …and so does switching between cross and isolated
  const changeMode = (on: boolean) => {
    setCross(on);
    if (!reduce) previewLiq({ coin, lev, size, entry: liqEntry, cross: on });
  };
  liqNow.current = reduce ? null : { coin, lev, size, entry: liqEntry, cross };

  const liqOf = (side: Side) => {
    if (!(size > 0) || !px) return '—';
    const v = liqPriceNew(acc, { coin, side, size, entry: px, lev, cross }, fee);
    return v > 0 ? fmtPrice(coin, v) : 'none';
  };
  // whose rules the liquidation price follows, and what happens above the exchange's own highest leverage
  const exMax = exchangeMaxLeverage(coin, value);
  const liqNote =
    (R.venue ? `Where a new position of this size would be closed by force: ${R.venue}'s own margin table and formula for ${name}, by its mark price.` : 'Where a new position of this size would be closed by force.') +
    (cross ? ' Cross margin: your whole balance stands behind it, so the price depends on the balance and on your other cross positions, and a liquidation takes the balance.' : '') +
    (size > 0 && lev > exMax ? ` ${R.venue || 'A real exchange'} gives a position this big ${exMax}x at most; above that the margin it has to keep is scaled down to fit.` : '');
  const modeNote = pos
    ? `Your ${name} position is ${cross ? 'cross' : 'isolated'}. A market keeps its margin mode while a position is open in it, as on the exchanges.`
    : null;

  return (
    <div className="pt-ticket">
      <div className="pt-mkt" title="The order form trades the market on your chart. Put another one on the chart to trade it.">
        <b>{name}</b>
        <span className={`pt-mkt-px ${dirClass(t?.chgPct)}`}>{fmtPrice(coin, last)}</span>
        <span className={dirClass(t?.chgPct)}>{fmtPct(t?.chgPct)}</span>
        {pos && (
          <span className={`pt-side ${pos.side}`} title={`You have a ${pos.side} of ${fmtSize(pos.size)} ${name} open`}>
            {pos.side === 'long' ? 'Long' : 'Short'} {fmtSize(pos.size)}
          </span>
        )}
      </div>

      <div className="seg pt-types">
        {TYPES.map((x) => (
          <button
            key={x.id}
            className={type === x.id ? 'on' : ''}
            title={x.hint}
            onClick={() => {
              setType(x.id);
              setMsg(null);
              if (x.id !== 'market' && !price && last) setPrice(plainPrice(coin, last));
            }}
          >
            {x.label}
          </button>
        ))}
      </div>

      <div className="pt-fields a">
        {type !== 'market' && (
          <label className="pt-field">
            <span>{type === 'limit' ? 'Limit price' : 'Stop price'}</span>
            <div className="pt-input">
              <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder={last ? plainPrice(coin, last) : ''} aria-label={type === 'limit' ? 'Limit price' : 'Stop price'} />
              <button type="button" title="Use the price right now" onClick={() => last && setPrice(plainPrice(coin, last))}>
                Last
              </button>
            </div>
          </label>
        )}
        <label className="pt-field">
          <span>Size</span>
          <div className="pt-input">
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" aria-label="Size" />
            <button
              type="button"
              className="pt-unit"
              title="Switch between a size in dollars and a size in coins"
              onClick={() => {
                // keep the same order, written the other way
                if (amt > 0 && px) setAmount(unit === 'usd' ? String(+(amt / px).toPrecision(8)) : (amt * px).toFixed(2));
                setUnit(unit === 'usd' ? 'coin' : 'usd');
              }}
            >
              {unit === 'usd' ? 'USDT' : name} ⇅
            </button>
          </div>
        </label>
        <div className="pt-shares">
          {SHARES.map((p) => (
            <button key={p} type="button" onClick={() => setShare(p)} title={reduce && pos ? `${p}% of your open position` : `${p}% of what your free balance can open at ${lev}x`}>
              {p}%
            </button>
          ))}
        </div>
      </div>

      <div className="pt-fields b">
        <div className="pt-field pt-lev">
          <div className="pt-lev-head">
            <span>Leverage</span>
            <div className="seg pt-mode" role="group" aria-label="Margin mode">
              <button
                type="button"
                className={cross ? 'on' : ''}
                disabled={!!pos}
                onClick={() => changeMode(true)}
                title={modeNote ?? 'Cross margin, what the exchanges start with: your whole balance stands behind the position, so it is liquidated much later, and a liquidation takes the balance.'}
              >
                Cross
              </button>
              <button
                type="button"
                className={!cross ? 'on' : ''}
                disabled={!!pos}
                onClick={() => changeMode(false)}
                title={modeNote ?? 'Isolated margin: the position has its own money (its cost) and can lose no more than that. The rest of the balance is never touched.'}
              >
                Isolated
              </button>
            </div>
          </div>
          <div className="pt-lev-row">
            <input type="range" min={0} max={LEVERS.length - 1} step={1} value={leverStop(lev)} onChange={(e) => changeLeverage(LEVERS[+e.target.value])} aria-label="Leverage" aria-valuetext={`${lev}x`} />
            <div className="pt-input pt-lev-num">
              <input
                inputMode="numeric"
                value={levText}
                onChange={(e) => {
                  setLevText(e.target.value);
                  const n = Math.round(+e.target.value);
                  if (n >= 1 && n <= MAX_LEVERAGE) changeLeverage(n);
                }}
                onBlur={() => setLevText(String(lev))}
                aria-label="Leverage, times"
              />
              <i>x</i>
            </div>
          </div>
        </div>

        <div className="pt-two">
          <label className="pt-field">
            <span>Take profit</span>
            <div className="pt-input">
              <input inputMode="decimal" {...level('tp')} placeholder="optional" disabled={reduce} aria-label="Take profit price" title="Click into it and its line appears on the chart: drag the line to set it, or type a price" />
            </div>
          </label>
          <label className="pt-field">
            <span>Stop loss</span>
            <div className="pt-input">
              <input inputMode="decimal" {...level('sl')} placeholder="optional" disabled={reduce} aria-label="Stop loss price" title="Click into it and its line appears on the chart: drag the line to set it, or type a price" />
            </div>
          </label>
        </div>

        <label className="pt-check" title="The order can only make your open position smaller or close it: it never opens a new one or turns it around">
          <input
            type="checkbox"
            checked={reduce}
            onChange={(e) => {
              setReduce(e.target.checked);
              // (an order that only reduces sets no take profit or stop loss: their lines go)
              if (e.target.checked) setDraft(coin, { tpLine: false, slLine: false, want: null, liq: null });
            }}
          />
          Reduce only
        </label>
      </div>

      <div className="pt-end">
      <dl className="pt-sum">
        <div>
          <dt>Value</dt>
          <dd>
            {size > 0 ? fmtMoney(value) : '—'}
            {size > 0 && unit === 'usd' && <i> · {fmtSize(size)} {name}</i>}
          </dd>
        </div>
        <div
          title={
            cross
              ? 'What this position takes from the balance you have free for new orders. With cross margin that is not the most it can lose: your whole balance stands behind it.'
              : "What is set aside from your balance for this position: the most it can lose. When the order fills at a worse price than the exchange's mark price, that difference is set aside too (exchanges call it the open loss), so the position starts with all of its room."
          }
        >
          <dt>Cost</dt>
          <dd>
            {size > 0 && !reduce ? fmtMoney(cost) : '—'}
            {acc.fees && size > 0 && <i> · fee {fmtMoney(fee)}</i>}
          </dd>
        </div>
        <div title={liqNote}>
          <dt>Liquidation</dt>
          <dd>
            {reduce ? '—' : (
              <>
                <span className="up">{liqOf('long')}</span> / <span className="down">{liqOf('short')}</span>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Available</dt>
          <dd>{fmtMoney(free)}</dd>
        </div>
      </dl>

      <div className="pt-go">
        <button className="pt-buy" disabled={catching || sending} onClick={() => void submit('long')}>
          Buy / Long
        </button>
        <button className="pt-sell" disabled={catching || sending} onClick={() => void submit('short')}>
          Sell / Short
        </button>
      </div>
      {catching ? <div className="pt-msg">Catching up on {name} prices from while you were away…</div> : msg && <div className={`pt-msg ${msg.bad ? 'bad' : 'good'}`}>{msg.text}</div>}
      </div>
    </div>
  );
}
