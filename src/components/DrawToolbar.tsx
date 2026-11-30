/**
 * TradingView-style drawing toolbar for the chart. The drawing itself (86 tools, placement, anchors,
 * selection, dragging, labels) is the open-source `lightweight-charts-drawing` library (MIT);
 * this file is only the toolbar, the flyout menus and the style bar of the selected drawing.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { Drawing, DrawingKind, DrawingManager } from 'lightweight-charts-drawing';

type Tool = [DrawingKind, string];
interface Group {
  id: string;
  name: string;
  icon: ReactElement;
  tools: Tool[];
}

const svg = (d: ReactElement) => (
  <svg viewBox="0 0 28 28" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    {d}
  </svg>
);
const ICON = {
  cursor: svg(<path d="M8 5l12 9-5.5 1 3 6-2.2 1.1-3-6L8 20z" />),
  lines: svg(
    <>
      <path d="M6 22L22 6" />
      <circle cx="6" cy="22" r="2" />
      <circle cx="22" cy="6" r="2" />
    </>,
  ),
  fib: svg(<path d="M4 6h20M4 11h20M4 15h20M4 19h20M4 23h20" strokeDasharray="0" />),
  patterns: svg(<path d="M4 20l5-11 5 8 4-12 6 15" />),
  forecast: svg(
    <>
      <rect x="5" y="6" width="18" height="7" />
      <rect x="5" y="13" width="18" height="9" />
      <path d="M5 13h18" strokeWidth="2" />
    </>,
  ),
  shapes: svg(
    <>
      <rect x="4" y="9" width="11" height="11" />
      <circle cx="18" cy="11" r="6" />
    </>,
  ),
  text: svg(<path d="M7 7h14M14 7v15M10 22h8" />),
  ruler: svg(<path d="M4 18L18 4l6 6L10 24zM8 14l2 2M11 11l3 3M14 8l2 2" />),
  magnet: svg(<path d="M8 5v9a6 6 0 0012 0V5h-4v9a2 2 0 01-4 0V5zM8 9h4M16 9h4" />),
  keep: svg(
    <>
      <path d="M6 22l3-1 12-12-2-2L7 19z" />
      <path d="M17 5l6 6" />
    </>,
  ),
  eye: svg(
    <>
      <path d="M3 14s4-7 11-7 11 7 11 7-4 7-11 7S3 14 3 14z" />
      <circle cx="14" cy="14" r="3" />
    </>,
  ),
  eyeOff: svg(<path d="M3 14s4-7 11-7 11 7 11 7-4 7-11 7S3 14 3 14zM5 23L23 5" />),
  trash: svg(<path d="M6 8h16M11 8V5h6v3M8 8l1 15h10l1-15M12 12v7M16 12v7" />),
};

const GROUPS: Group[] = [
  {
    id: 'lines',
    name: 'Lines & channels',
    icon: ICON.lines,
    tools: [
      ['trend-line', 'Trend line'],
      ['ray', 'Ray'],
      ['info-line', 'Info line'],
      ['extended-line', 'Extended line'],
      ['trend-angle', 'Trend angle'],
      ['horizontal-line', 'Horizontal line'],
      ['horizontal-ray', 'Horizontal ray'],
      ['vertical-line', 'Vertical line'],
      ['cross-line', 'Cross line'],
      ['parallel-channel', 'Parallel channel'],
      ['regression-trend', 'Regression trend'],
      ['flat-top-bottom', 'Flat top / bottom'],
      ['disjoint-channel', 'Disjoint channel'],
      ['pitchfork', 'Pitchfork'],
      ['schiff-pitchfork', 'Schiff pitchfork'],
      ['modified-schiff-pitchfork', 'Modified Schiff pitchfork'],
      ['inside-pitchfork', 'Inside pitchfork'],
    ],
  },
  {
    id: 'fib',
    name: 'Fibonacci & Gann',
    icon: ICON.fib,
    tools: [
      ['fib-retracement', 'Fib retracement'],
      ['trend-based-fib-extension', 'Trend-based fib extension'],
      ['fib-channel', 'Fib channel'],
      ['fib-time-zone', 'Fib time zone'],
      ['fib-speed-resistance-fan', 'Fib speed resistance fan'],
      ['trend-based-fib-time', 'Trend-based fib time'],
      ['fib-circles', 'Fib circles'],
      ['fib-spiral', 'Fib spiral'],
      ['fib-speed-resistance-arcs', 'Fib speed resistance arcs'],
      ['fib-wedge', 'Fib wedge'],
      ['pitchfan', 'Pitchfan'],
      ['gann-box', 'Gann box'],
      ['gann-square-fixed', 'Gann square fixed'],
      ['gann-square', 'Gann square'],
      ['gann-fan', 'Gann fan'],
    ],
  },
  {
    id: 'patterns',
    name: 'Patterns & cycles',
    icon: ICON.patterns,
    tools: [
      ['xabcd-pattern', 'XABCD pattern'],
      ['cypher-pattern', 'Cypher pattern'],
      ['head-and-shoulders', 'Head and shoulders'],
      ['abcd-pattern', 'ABCD pattern'],
      ['triangle-pattern', 'Triangle pattern'],
      ['three-drives-pattern', 'Three drives pattern'],
      ['elliott-impulse', 'Elliott impulse wave (12345)'],
      ['elliott-correction', 'Elliott correction wave (ABC)'],
      ['elliott-triangle', 'Elliott triangle wave (ABCDE)'],
      ['elliott-double-combo', 'Elliott double combo (WXY)'],
      ['elliott-triple-combo', 'Elliott triple combo (WXYXZ)'],
      ['cyclic-lines', 'Cyclic lines'],
      ['time-cycles', 'Time cycles'],
      ['sine-line', 'Sine line'],
    ],
  },
  {
    id: 'forecast',
    name: 'Forecasting & measuring',
    icon: ICON.forecast,
    tools: [
      ['long-position', 'Long position'],
      ['short-position', 'Short position'],
      ['position-forecast', 'Forecast'],
      ['bar-pattern', 'Bars pattern'],
      ['ghost-feed', 'Ghost feed'],
      ['anchored-vwap', 'Anchored VWAP'],
      ['fixed-range-volume-profile', 'Fixed range volume profile'],
      ['anchored-volume-profile', 'Anchored volume profile'],
      ['price-range', 'Price range'],
      ['date-range', 'Date range'],
      ['date-and-price-range', 'Date and price range'],
    ],
  },
  {
    id: 'shapes',
    name: 'Brushes, shapes & arrows',
    icon: ICON.shapes,
    tools: [
      ['brush', 'Brush'],
      ['highlighter', 'Highlighter'],
      ['rectangle', 'Rectangle'],
      ['rotated-rectangle', 'Rotated rectangle'],
      ['path', 'Path'],
      ['circle', 'Circle'],
      ['ellipse', 'Ellipse'],
      ['polyline', 'Polyline'],
      ['triangle', 'Triangle'],
      ['arc', 'Arc'],
      ['curve', 'Curve'],
      ['double-curve', 'Double curve'],
      ['sector', 'Sector'],
      ['arrow-marker', 'Arrow marker'],
      ['arrow', 'Arrow'],
      ['arrow-mark-up', 'Arrow mark up'],
      ['arrow-mark-down', 'Arrow mark down'],
    ],
  },
  {
    id: 'text',
    name: 'Text & notes',
    icon: ICON.text,
    tools: [
      ['text', 'Text'],
      ['note', 'Note'],
      ['pin', 'Pin'],
      ['comment', 'Comment'],
      ['price-label', 'Price label'],
      ['price-note', 'Price note'],
      ['signpost', 'Signpost'],
      ['callout', 'Callout'],
      ['flag-mark', 'Flag mark'],
      ['table', 'Table'],
    ],
  },
];

const LS_LAST = 'term.draw.last.v1';
const LS_SETTINGS = 'term.draw.settings.v1';
type Magnet = 'off' | 'weak' | 'strong';

const COLORS = ['#2962ff', '#ffa028', '#16c784', '#ea3943', '#c792ea', '#e5c07b', '#56d4dd', '#ff7ab6', '#ffffff', '#787b86'];

function loadLast(): Record<string, DrawingKind> {
  try {
    return JSON.parse(localStorage.getItem(LS_LAST) ?? '{}');
  } catch {
    return {};
  }
}
function loadSettings(): { magnet: Magnet; keep: boolean } {
  try {
    const s = JSON.parse(localStorage.getItem(LS_SETTINGS) ?? '{}');
    return { magnet: ['off', 'weak', 'strong'].includes(s.magnet) ? s.magnet : 'weak', keep: !!s.keep };
  } catch {
    return { magnet: 'weak', keep: false };
  }
}

export function DrawToolbar({ dm, hidden, onHidden, onClearAll }: { dm: DrawingManager; hidden: boolean; onHidden: (h: boolean) => void; onClearAll: () => void }) {
  const [tool, setToolState] = useState<DrawingKind | null>(dm.tool());
  const [last, setLast] = useState(loadLast);
  const [open, setOpen] = useState<string | null>(null);
  const [settings, setSettings] = useState(loadSettings);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => dm.on('tool', (k: DrawingKind | null) => setToolState(k)), [dm]);
  useEffect(() => {
    dm.setMagnet(settings.magnet);
    dm.setStayInDrawingMode(settings.keep);
    localStorage.setItem(LS_SETTINGS, JSON.stringify(settings));
  }, [dm, settings]);
  // a click anywhere else closes a flyout
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !bar.current?.contains(e.target as Node) && setOpen(null);
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  const arm = (g: Group, k: DrawingKind) => {
    const next = { ...last, [g.id]: k };
    setLast(next);
    localStorage.setItem(LS_LAST, JSON.stringify(next));
    if (hidden) onHidden(false);
    dm.setTool(tool === k ? null : k);
    setOpen(null);
  };
  const current = (g: Group) => last[g.id] ?? g.tools[0][0];
  const nameOf = (k: DrawingKind) => GROUPS.flatMap((g) => g.tools).find((t) => t[0] === k)?.[1] ?? k;
  const nextMagnet: Record<Magnet, Magnet> = { off: 'weak', weak: 'strong', strong: 'off' };

  return (
    <div className="dt-bar" ref={bar} onPointerDown={(e) => e.stopPropagation()}>
      <button className={`dt-btn ${!tool ? 'on' : ''}`} title="Cursor (Esc)" onClick={() => dm.setTool(null)}>
        {ICON.cursor}
      </button>
      <span className="dt-sep" />
      {GROUPS.map((g) => {
        const inGroup = g.tools.some((t) => t[0] === tool);
        return (
          <div key={g.id} className="dt-group">
            <button className={`dt-btn ${inGroup ? 'on' : ''}`} title={`${nameOf(current(g))} — ${g.name}`} onClick={() => arm(g, current(g))}>
              {g.icon}
            </button>
            <button className={`dt-more ${open === g.id ? 'open' : ''}`} title={`All ${g.name.toLowerCase()}`} onClick={() => setOpen(open === g.id ? null : g.id)}>
              ›
            </button>
            {open === g.id && (
              <div className="dt-fly">
                <div className="dt-fly-head">{g.name}</div>
                {g.tools.map(([k, label]) => (
                  <button key={k} className={`dt-fly-item ${tool === k ? 'on' : ''} ${current(g) === k ? 'last' : ''}`} onClick={() => arm(g, k)}>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <button className={`dt-btn ${tool === 'date-and-price-range' ? 'on' : ''}`} title="Measure — click two points for the % move, bars and time" onClick={() => dm.setTool(tool === 'date-and-price-range' ? null : 'date-and-price-range')}>
        {ICON.ruler}
      </button>
      <span className="dt-sep" />
      <button
        className={`dt-btn ${settings.magnet !== 'off' ? 'on' : ''}`}
        title={`Magnet: ${settings.magnet} — snaps points to candle open / high / low / close (click to change; hold Ctrl to flip it while drawing)`}
        onClick={() => setSettings((s) => ({ ...s, magnet: nextMagnet[s.magnet] }))}
      >
        {ICON.magnet}
        {settings.magnet === 'strong' && <i className="dt-badge">S</i>}
      </button>
      <button className={`dt-btn ${settings.keep ? 'on' : ''}`} title="Keep drawing — the tool stays selected after each drawing" onClick={() => setSettings((s) => ({ ...s, keep: !s.keep }))}>
        {ICON.keep}
      </button>
      <button className={`dt-btn ${hidden ? 'on' : ''}`} title={hidden ? 'Show all drawings' : 'Hide all drawings'} onClick={() => onHidden(!hidden)}>
        {hidden ? ICON.eyeOff : ICON.eye}
      </button>
      <button className="dt-btn" title="Remove all drawings on this coin (Ctrl+Z brings them back)" onClick={onClearAll}>
        {ICON.trash}
      </button>
    </div>
  );
}

/** Colour / width / line style / lock / delete for the selected drawing (TradingView's floating style bar). */
export function DrawStyleBar({ dm }: { dm: DrawingManager }) {
  const [sel, setSel] = useState<Drawing | null>(null);
  useEffect(() => {
    const read = () => {
      const ids = dm.selection();
      setSel(ids.length === 1 ? (dm.get(ids[0]) ?? null) : null);
    };
    const u1 = dm.on('selection', read);
    const u2 = dm.on('update', read);
    const u3 = dm.on('remove', read);
    return () => {
      u1();
      u2();
      u3();
    };
  }, [dm]);
  if (!sel) return null;
  const st = sel.style as Drawing['style'] & { backgroundColor?: string };
  const restyle = (patch: Partial<typeof st>) => dm.update({ ...sel, style: { ...st, ...patch } } as Drawing);
  const setColor = (c: string) => restyle(st.backgroundColor != null ? { color: c, backgroundColor: c } : { color: c });
  const locked = !!(sel as Drawing & { locked?: boolean }).locked;
  return (
    <div className="dt-style" onPointerDown={(e) => e.stopPropagation()}>
      {COLORS.map((c) => (
        <button key={c} className={`dt-sw ${st.color?.toLowerCase() === c ? 'on' : ''}`} style={{ background: c }} title={c} onClick={() => setColor(c)} />
      ))}
      <label className="dt-sw dt-sw-any" title="Any colour">
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(st.color ?? '') ? st.color : '#2962ff'} onChange={(e) => setColor(e.target.value)} />
      </label>
      <span className="dt-vsep" />
      {[1, 2, 3, 4].map((w) => (
        <button key={w} className={`dt-w ${st.width === w ? 'on' : ''}`} title={`${w}px`} onClick={() => restyle({ width: w })}>
          <i style={{ height: w }} />
        </button>
      ))}
      <span className="dt-vsep" />
      {(['solid', 'dashed', 'dotted'] as const).map((ls) => (
        <button key={ls} className={`dt-ls ${st.lineStyle === ls ? 'on' : ''}`} title={ls} onClick={() => restyle({ lineStyle: ls })}>
          <i className={ls} />
        </button>
      ))}
      <span className="dt-vsep" />
      <button className={`dt-txt ${locked ? 'on' : ''}`} title={locked ? 'Unlock' : 'Lock (no dragging, no delete)'} onClick={() => dm.update({ ...sel, locked: !locked } as Drawing)}>
        <svg viewBox="0 0 28 28" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6">
          <rect x="7" y="13" width="14" height="10" rx="1.5" />
          <path d={locked ? 'M10 13V9a4 4 0 018 0v4' : 'M10 13V9a4 4 0 017.5-2'} />
        </svg>
      </button>
      <button className="dt-txt" title="Clone" onClick={() => dm.add({ ...sel, id: undefined } as unknown as Parameters<DrawingManager['add']>[0])}>
        ⧉
      </button>
      <button className="dt-txt danger" title="Delete (Del)" onClick={() => dm.remove(sel.id)}>
        ✕
      </button>
    </div>
  );
}
