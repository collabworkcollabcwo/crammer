import { useEffect, useRef } from 'react';
import { INTERVAL_GROUPS, INTERVAL_LABEL, type Interval } from '../lib/symbols';

/**
 * Every timeframe, grouped like Binance's own menu. Opens from the button after the timeframes in a
 * chart's title bar (which only has room for the most used ones).
 */
export function TimeframeMenu({ value, onPick, onClose }: { value: Interval; onPick: (i: Interval) => void; onClose: () => void }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as Element | null;
      // (the button that opened it closes it itself)
      if (t && !el.current?.contains(t) && !t.closest?.('.tf-more')) onClose();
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
    <div ref={el} className="tf-pop" onPointerDown={(e) => e.stopPropagation()}>
      {INTERVAL_GROUPS.map((g) => (
        <div key={g.name} className="tf-row">
          <span>{g.name}</span>
          <div className="seg">
            {g.list.map((i) => (
              <button key={i} className={i === value ? 'on' : ''} onClick={() => onPick(i)}>
                {INTERVAL_LABEL[i]}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
