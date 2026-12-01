import { useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useNow } from '../lib/hooks';
import { marketPhase, type MarketPhase } from '../lib/sessions';

const SHORT: Record<MarketPhase, string> = { pre: 'PRE', regular: 'MKT', post: 'AH', closed: 'CLOSED' };

const ROWS: { phase: MarketPhase; name: string; what: string }[] = [
  { phase: 'pre', name: 'Premarket', what: 'Early trading before the open. Thin volume, so prices jump on news.' },
  { phase: 'regular', name: 'Regular hours', what: 'The main session, where most of the day’s volume trades.' },
  { phase: 'post', name: 'After-hours', what: 'Trading after the close. Earnings often come out here.' },
  { phase: 'closed', name: 'Closed', what: 'Overnight and weekends: no exchange trading. The line keeps the last after-hours price.' },
];

const hm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const isToday = (ms: number) => new Date(ms).toDateString() === new Date().toDateString();
const when = (ms: number) => (isToday(ms) ? hm(ms) : `${new Date(ms).toLocaleDateString([], { weekday: 'short' })} ${hm(ms)}`);

/**
 * The stock chart's corner button: it reads the market's session right now (PRE / MKT / AH / CLOSED) and
 * switches the live exchange-price line; hovering it lists every session in the user's own time.
 */
export function MarketSessionButton({ on, onToggle, tfOk }: { on: boolean; onToggle: () => void; tfOk: boolean }) {
  const now = useNow(30_000);
  const [hover, setHover] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { phase, session: s } = marketPhase(now);
  const range: Record<MarketPhase, string> = {
    pre: `${hm(s.pre)} – ${hm(s.open)}`,
    regular: `${hm(s.open)} – ${hm(s.close)}`,
    post: `${hm(s.close)} – ${hm(s.post)}`,
    closed: `${hm(s.post)} – ${hm(s.pre)}`,
  };
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, ' ');

  // the card floats over everything (a small chart window would cut it off): above the button, or
  // below it when there isn't room
  let pos: CSSProperties = {};
  if (hover && box.current) {
    const r = box.current.getBoundingClientRect();
    const right = Math.max(8, window.innerWidth - r.right);
    pos = r.top > 300 ? { right, bottom: window.innerHeight - r.top + 6 } : { right, top: r.bottom + 6 };
  }

  return (
    <div className="mkt-sess" ref={box} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {hover &&
        createPortal(
        <div className="mkt-card" style={pos}>
          <div className="mkt-card-head">
            US stock market · now <b className={`mkt-${phase}`}>{ROWS.find((r) => r.phase === phase)!.name}</b>
          </div>
          {ROWS.map((r) => (
            <div key={r.phase} className={`mkt-row ${r.phase === phase ? 'now' : ''}`}>
              <span className={`mkt-tag mkt-${r.phase}`}>{SHORT[r.phase]}</span>
              <div>
                <div className="mkt-row-top">
                  <b>{r.name}</b>
                  <span>{range[r.phase]}</span>
                  {r.phase === phase && <i>● now</i>}
                </div>
                <div className="mkt-what">{r.what}</div>
              </div>
            </div>
          ))}
          <div className="mkt-foot">
            {phase === 'closed' && (
              <div>
                Opens <b>{when(s.pre)}</b> (premarket)
              </div>
            )}
            <div>Times are your time ({zone}). Weekends closed; US holidays aren’t marked.</div>
            <div>{tfOk ? `Click: live exchange-price line ${on ? 'off' : 'on'} (updates every 30 s)` : 'The price line shows on 1h candles and below.'}</div>
          </div>
        </div>,
          document.body,
        )}
      <button className={`pm-toggle mkt-${phase} ${on ? 'on' : ''} ${tfOk ? '' : 'off-tf'}`} onClick={onToggle}>
        {SHORT[phase]}
      </button>
    </div>
  );
}
