import { useEffect, useState } from 'react';
import { dirClass, fmtPct, fmtPrice } from '../lib/format';
import { useTicker } from '../lib/market';
import { fmtMoney, fmtSize, placeOrder, priceOf, setLeverage, usePaper } from '../lib/paper';
import { available, feeRate, liqPrice, MAX_LEVERAGE, maxValue, type Side } from '../lib/paperCore';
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
  { id: 'market', label: 'Market', hint: 'Buy or sell right now, at the price showing' },
  { id: 'limit', label: 'Limit', hint: 'Wait for a better price: buy lower, or sell higher, than the price now' },
  { id: 'stop', label: 'Stop', hint: 'Wait for the price to break through: buy when it rises to your price, sell when it falls to it' },
] as const;
type TicketType = (typeof TYPES)[number]['id'];
const SHARES = [10, 25, 50, 75, 100];

/** The order form: market, limit or stop; size; leverage; take profit and stop loss; Buy / Sell. */
export function PaperTicket({ coin, onPickCoin }: { coin: Coin; onPickCoin: (c: Coin) => void }) {
  const t = useTicker(coin);
  const acc = usePaper((s) => s.acc);
  const lev = usePaper((s) => s.leverage);
  const catching = usePaper((s) => s.catching.includes(coin));
  const [type, setType] = useState<TicketType>('market');
  const [price, setPrice] = useState('');
  const [amount, setAmount] = useState('');
  const [unit, setUnit] = useState<'usd' | 'coin'>('usd');
  const [tp, setTp] = useState('');
  const [sl, setSl] = useState('');
  const [reduce, setReduce] = useState(false);
  const [levText, setLevText] = useState(String(lev));
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  useEffect(() => setLevText(String(lev)), [lev]);
  // another market has other prices: the ones typed for the last one go
  useEffect(() => {
    setPrice('');
    setTp('');
    setSl('');
    setMsg(null);
    setReduce(false);
  }, [coin]);
  // a "placed" note fades; a refusal stays until the next try
  useEffect(() => {
    if (!msg || msg.bad) return;
    const timer = setTimeout(() => setMsg(null), 2500);
    return () => clearTimeout(timer);
  }, [msg]);

  const parts = pairParts(coin);
  if (parts) {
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
  const typed = num(price);
  const px = type === 'market' ? last : typed;
  const amt = num(amount);
  const size = px && px > 0 && amt > 0 ? (unit === 'usd' ? amt / px : amt) : 0;
  const value = size * (px ?? 0);
  const rate = feeRate(acc, type);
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

  const submit = (side: Side) => {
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
    const err = placeOrder({ coin, side, type, size: unit === 'usd' ? amt / at : amt, price: type === 'market' ? undefined : typed, leverage: lev, tp: tpv, sl: slv, reduceOnly: reduce || undefined });
    if (err) return setMsg({ text: err, bad: true });
    setMsg({ text: type === 'market' ? `${side === 'long' ? 'Bought' : 'Sold'} at ${fmtPrice(coin, now)}` : `${side === 'long' ? 'Buy' : 'Sell'} ${type} placed at ${fmtPrice(coin, typed)}`, bad: false });
    setTp('');
    setSl('');
  };

  const liqOf = (side: Side) => {
    if (!(size > 0) || !px) return '—';
    const v = liqPrice({ side, size, entry: px, margin: cost });
    return v > 0 ? fmtPrice(coin, v) : 'none';
  };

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
        <label className="pt-field pt-lev">
          <span>Leverage</span>
          <div className="pt-lev-row">
            <input type="range" min={1} max={MAX_LEVERAGE} step={1} value={lev} onChange={(e) => setLeverage(+e.target.value)} aria-label="Leverage" />
            <div className="pt-input pt-lev-num">
              <input
                inputMode="numeric"
                value={levText}
                onChange={(e) => {
                  setLevText(e.target.value);
                  const n = Math.round(+e.target.value);
                  if (n >= 1 && n <= MAX_LEVERAGE) setLeverage(n);
                }}
                onBlur={() => setLevText(String(lev))}
                aria-label="Leverage, times"
              />
              <i>x</i>
            </div>
          </div>
        </label>

        <div className="pt-two">
          <label className="pt-field">
            <span>Take profit</span>
            <div className="pt-input">
              <input inputMode="decimal" value={tp} onChange={(e) => setTp(e.target.value)} placeholder="optional" disabled={reduce} aria-label="Take profit price" />
            </div>
          </label>
          <label className="pt-field">
            <span>Stop loss</span>
            <div className="pt-input">
              <input inputMode="decimal" value={sl} onChange={(e) => setSl(e.target.value)} placeholder="optional" disabled={reduce} aria-label="Stop loss price" />
            </div>
          </label>
        </div>

        <label className="pt-check" title="The order can only make your open position smaller or close it: it never opens a new one or turns it around">
          <input type="checkbox" checked={reduce} onChange={(e) => setReduce(e.target.checked)} />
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
        <div title="What is set aside from your balance for this position: the most it can lose">
          <dt>Cost</dt>
          <dd>
            {size > 0 && !reduce ? fmtMoney(cost) : '—'}
            {acc.fees && size > 0 && <i> · fee {fmtMoney(fee)}</i>}
          </dd>
        </div>
        <div title="Where a new position of this size would be closed by force, losing its cost">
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
        <button className="pt-buy" disabled={catching} onClick={() => submit('long')}>
          Buy / Long
        </button>
        <button className="pt-sell" disabled={catching} onClick={() => submit('short')}>
          Sell / Short
        </button>
      </div>
      {catching ? <div className="pt-msg">Catching up on {name} prices from while you were away…</div> : msg && <div className={`pt-msg ${msg.bad ? 'bad' : 'good'}`}>{msg.text}</div>}
      </div>
    </div>
  );
}
