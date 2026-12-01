import { useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useNow } from '../lib/hooks';
import { marketPhase, type MarketPhase } from '../lib/sessions';

const SHORT: Record<MarketPhase, string> = { pre: 'PRE', regular: 'MKT', post: 'AH', closed: 'CLOSED' };

const NAME: Record<MarketPhase, string> = { pre: 'Premarket session', regular: 'Regular session (market open)', post: 'After-hours session', closed: 'Market closed' };
const ROWS: { phase: MarketPhase; name: string }[] = [
  { phase: 'pre', name: 'Premarket' },
  { phase: 'regular', name: 'Regular' },
  { phase: 'post', name: 'After-hours' },
  { phase: 'closed', name: 'Closed' },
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
          <div className={`mkt-now mkt-${phase}`}>{NAME[phase]}</div>
          <div className="mkt-sub">
            {phase === 'pre' && <>open now · regular session starts {hm(s.open)}</>}
            {phase === 'regular' && <>open now · closes {hm(s.close)}</>}
            {phase === 'post' && <>open now · ends {hm(s.post)}</>}
            {phase === 'closed' && <>premarket opens {when(s.pre)}</>}
          </div>
          {ROWS.map((r) => (
            <div key={r.phase} className={`mkt-row ${r.phase === phase ? 'now' : ''}`}>
              <span className={`mkt-tag mkt-${r.phase}`}>{SHORT[r.phase]}</span>
              <b>{r.name}</b>
              <span className="mkt-time">{range[r.phase]}</span>
              {r.phase === phase && <i>● now</i>}
            </div>
          ))}
          <div className="mkt-foot">your time · {zone}</div>
        </div>,
          document.body,
        )}
      <button className={`pm-toggle mkt-${phase} ${on ? 'on' : ''} ${tfOk ? '' : 'off-tf'}`} onClick={onToggle}>
        {SHORT[phase]}
      </button>
    </div>
  );
}
