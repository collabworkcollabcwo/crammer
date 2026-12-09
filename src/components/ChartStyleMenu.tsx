import { useEffect, useRef, type ReactNode } from 'react';
import { CHART_TYPES, chartStyle, COLOR_PRESETS, DEFAULT_COLORS, setChartColors, type ChartColors, type ChartType } from '../lib/chartStyle';
import { useStore } from '../lib/store';

/** a small picture of each kind of chart (drawn with the current colours) */
function TypeIcon({ type, c }: { type: ChartType; c: ChartColors }) {
  const s = { fill: 'none', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  const candle = (x: number, top: number, bottom: number, hi: number, lo: number, color: string, hollow = false) => (
    <g key={x} stroke={color}>
      <path d={`M${x} ${hi}V${lo}`} {...s} />
      <rect x={x - 2.5} y={top} width={5} height={bottom - top} fill={hollow ? 'var(--panel-2)' : color} strokeWidth={1.2} />
    </g>
  );
  let body: ReactNode;
  switch (type) {
    case 'candles':
      body = [candle(6, 9, 15, 6, 18, c.down), candle(13, 6, 13, 3, 16, c.up), candle(20, 4, 9, 2, 12, c.up)];
      break;
    case 'hollow':
      body = [candle(6, 9, 15, 6, 18, c.down), candle(13, 6, 13, 3, 16, c.up, true), candle(20, 4, 9, 2, 12, c.up, true)];
      break;
    case 'heikin':
      body = [candle(5, 12, 17, 10, 19, c.up), candle(11, 9, 14, 7, 15, c.up), candle(17, 6, 11, 4, 12, c.up), candle(23, 3, 8, 2, 9, c.up)];
      break;
    case 'bars':
      body = (
        <>
          <path d="M6 6V18M3 15H6M6 9H9" stroke={c.down} {...s} />
          <path d="M13 3V16M10 13H13M13 6H16" stroke={c.up} {...s} />
          <path d="M20 2V12M17 9H20M20 4H23" stroke={c.up} {...s} />
        </>
      );
      break;
    case 'line':
      body = <path d="M2 17L8 11L13 14L19 6L24 8" stroke={c.line} {...s} />;
      break;
    case 'step':
      body = <path d="M2 17H7V11H12V14H17V6H24" stroke={c.line} {...s} />;
      break;
    case 'area':
      body = (
        <>
          <path d="M2 17L8 11L13 14L19 6L24 8V20H2Z" fill={c.line} opacity={0.25} />
          <path d="M2 17L8 11L13 14L19 6L24 8" stroke={c.line} {...s} />
        </>
      );
      break;
    case 'baseline':
      body = (
        <>
          <path d="M2 11H24" stroke="var(--muted)" strokeWidth={1} strokeDasharray="2 2" />
          <path d="M2 15L6 17L10 11" stroke={c.down} {...s} />
          <path d="M10 11L15 5L19 8L24 4" stroke={c.up} {...s} />
        </>
      );
      break;
  }
  return (
    <svg viewBox="0 0 26 21" width="26" height="21" aria-hidden="true">
      {body}
    </svg>
  );
}

/** The kinds of chart and the colours: the inside of the desktop menu and of the phone's sheet. */
export function ChartStyleBody({ type, onType }: { type: ChartType; onType: (t: ChartType) => void }) {
  const colors = useStore(chartStyle, (s) => s.colors);
  const preset = COLOR_PRESETS.find((p) => p.up.toLowerCase() === colors.up.toLowerCase() && p.down.toLowerCase() === colors.down.toLowerCase());
  const custom = colors.up !== DEFAULT_COLORS.up || colors.down !== DEFAULT_COLORS.down || colors.line !== DEFAULT_COLORS.line;
  const pick = (key: keyof ChartColors, label: string) => (
    <label className="style-color">
      <input type="color" value={colors[key]} onChange={(e) => setChartColors({ [key]: e.target.value })} aria-label={`${label} colour`} />
      <i style={{ background: colors[key] }} />
      {label}
    </label>
  );
  return (
    <>
      <div className="style-head">Chart type</div>
      <div className="style-grid">
        {CHART_TYPES.map((t) => (
          <button key={t.id} className={`style-type ${t.id === type ? 'on' : ''}`} onClick={() => onType(t.id)} title={t.hint} aria-pressed={t.id === type}>
            <TypeIcon type={t.id} c={colors} />
            {t.label}
          </button>
        ))}
      </div>
      <div className="style-head">
        Colours
        {custom && (
          <button className="style-reset" onClick={() => setChartColors(DEFAULT_COLORS)} title="Back to the green and red the chart came with">
            Reset
          </button>
        )}
      </div>
      <div className="style-presets">
        {COLOR_PRESETS.map((p) => (
          <button key={p.label} className={`style-preset ${p === preset ? 'on' : ''}`} onClick={() => setChartColors({ up: p.up, down: p.down })} title={p.label} aria-label={p.label} aria-pressed={p === preset}>
            <i style={{ background: p.up }} />
            <i style={{ background: p.down }} />
          </button>
        ))}
      </div>
      <div className="style-colors">
        {pick('up', 'Up')}
        {pick('down', 'Down')}
        {pick('line', 'Line')}
      </div>
    </>
  );
}

/** The menu behind a desktop chart's "Style" button. */
export function ChartStyleMenu({ type, onType, onClose }: { type: ChartType; onType: (t: ChartType) => void; onClose: () => void }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as Element | null;
      // (the button that opened it closes it itself)
      if (t && !el.current?.contains(t) && !t.closest?.('.style-btn')) onClose();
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
    <div ref={el} className="tf-pop style-pop" onPointerDown={(e) => e.stopPropagation()}>
      <ChartStyleBody type={type} onType={onType} />
    </div>
  );
}

/** the candle on a chart's "Style" button */
export function StyleGlyph() {
  return (
    <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true" style={{ verticalAlign: '-1px', marginRight: 4 }}>
      <path d="M3.5 1V11M8.5 2V10" stroke="currentColor" strokeWidth="1" fill="none" />
      <rect x="2" y="4" width="3" height="5" fill="currentColor" />
      <rect x="7" y="3.5" width="3" height="4" fill="currentColor" />
    </svg>
  );
}
