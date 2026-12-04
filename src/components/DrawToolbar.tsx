/**
 * TradingView-style drawing toolbar for the chart. The drawing itself (86 tools, placement, anchors,
 * selection, dragging, labels) is the open-source `lightweight-charts-drawing` library (MIT); the icons
 * are the open-source Tabler icon set (MIT). This file is only the toolbar, the flyout menus, the
 * hover names and the style bar of the selected drawing.
 */
import {
  IconAngle,
  IconArrowBarToRight,
  IconArrowBigDown,
  IconArrowBigUp,
  IconArrowBounce,
  IconArrowCurveRight,
  IconArrowDown,
  IconArrowGuide,
  IconArrowRight,
  IconArrowsDiagonal,
  IconArrowsHorizontal,
  IconArrowsSplit,
  IconArrowsSplit2,
  IconArrowsVertical,
  IconArrowUp,
  IconArrowUpRhombus,
  IconArrowUpRight,
  IconArrowWaveRightUp,
  IconBrackets,
  IconBrush,
  IconCalendarTime,
  IconChartArcs,
  IconChartArcs3,
  IconChartBar,
  IconChartCandle,
  IconChartCovariate,
  IconChartDots2,
  IconChartHistogram,
  IconChartInfographic,
  IconChartLine,
  IconChartPie,
  IconChartSankey,
  IconChartScatter,
  IconCircle,
  IconCircleHalf,
  IconCircles,
  IconColumns,
  IconColumns3,
  IconCone,
  IconCopy,
  IconCurrencyDollar,
  IconDirectionSign,
  IconEye,
  IconEyeOff,
  IconFence,
  IconFlag,
  IconGhost,
  IconGitFork,
  IconGrid3x3,
  IconGrid4x4,
  IconGridDots,
  IconHighlight,
  IconInfinity,
  IconLayoutRows,
  IconLine,
  IconLineHeight,
  IconLineScan,
  IconLock,
  IconLockOpen,
  IconMagnet,
  IconMagnetOff,
  IconMapPin,
  IconMessageCircle,
  IconMessageDots,
  IconMinus,
  IconNote,
  IconOval,
  IconPencil,
  IconPlus,
  IconPointer,
  IconPolygon,
  IconPyramid,
  IconRectangle,
  IconRotate,
  IconRoute,
  IconRulerMeasure,
  IconSeparatorVertical,
  IconSignature,
  IconSpiral,
  IconSquareRotated,
  IconTable,
  IconTag,
  IconTargetArrow,
  IconTrash,
  IconTrendingDown,
  IconTrendingUp,
  IconTriangle,
  IconTrident,
  IconTypography,
  IconVector,
  IconVectorSpline,
  IconWaveSine,
  IconWaveform,
  IconX,
  type Icon,
} from '@tabler/icons-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Drawing, DrawingKind, DrawingManager } from 'lightweight-charts-drawing';

type Tool = [DrawingKind, string, Icon];
interface Group {
  id: string;
  name: string;
  tools: Tool[];
}

const GROUPS: Group[] = [
  {
    id: 'lines',
    name: 'Lines',
    tools: [
      ['trend-line', 'Trend line', IconLine],
      ['ray', 'Ray', IconArrowUpRight],
      ['info-line', 'Info line', IconChartInfographic],
      ['extended-line', 'Extended line', IconArrowsDiagonal],
      ['trend-angle', 'Trend angle', IconAngle],
      ['horizontal-line', 'Horizontal line', IconMinus],
      ['horizontal-ray', 'Horizontal ray', IconArrowBarToRight],
      ['vertical-line', 'Vertical line', IconSeparatorVertical],
      ['cross-line', 'Cross line', IconPlus],
      ['parallel-channel', 'Parallel channel', IconLayoutRows],
      ['regression-trend', 'Regression trend', IconChartScatter],
      ['flat-top-bottom', 'Flat top / bottom', IconFence],
      ['disjoint-channel', 'Disjoint channel', IconBrackets],
      ['pitchfork', 'Pitchfork', IconTrident],
      ['schiff-pitchfork', 'Schiff pitchfork', IconGitFork],
      ['modified-schiff-pitchfork', 'Modified Schiff pitchfork', IconArrowsSplit],
      ['inside-pitchfork', 'Inside pitchfork', IconArrowsSplit2],
    ],
  },
  {
    id: 'fib',
    name: 'Fibonacci & Gann',
    tools: [
      ['fib-retracement', 'Fib retracement', IconLineHeight],
      ['trend-based-fib-extension', 'Trend-based fib extension', IconTrendingUp],
      ['fib-channel', 'Fib channel', IconLineScan],
      ['fib-time-zone', 'Fib time zone', IconColumns3],
      ['fib-speed-resistance-fan', 'Fib speed resistance fan', IconChartCovariate],
      ['trend-based-fib-time', 'Trend-based fib time', IconCalendarTime],
      ['fib-circles', 'Fib circles', IconCircles],
      ['fib-spiral', 'Fib spiral', IconSpiral],
      ['fib-speed-resistance-arcs', 'Fib speed resistance arcs', IconChartArcs],
      ['fib-wedge', 'Fib wedge', IconCone],
      ['pitchfan', 'Pitchfan', IconChartSankey],
      ['gann-box', 'Gann box', IconGrid3x3],
      ['gann-square-fixed', 'Gann square fixed', IconGrid4x4],
      ['gann-square', 'Gann square', IconGridDots],
      ['gann-fan', 'Gann fan', IconChartArcs3],
    ],
  },
  {
    id: 'patterns',
    name: 'Patterns',
    tools: [
      ['xabcd-pattern', 'XABCD pattern', IconVector],
      ['cypher-pattern', 'Cypher pattern', IconVectorSpline],
      ['head-and-shoulders', 'Head and shoulders', IconChartLine],
      ['abcd-pattern', 'ABCD pattern', IconArrowWaveRightUp],
      ['triangle-pattern', 'Triangle pattern', IconPyramid],
      ['three-drives-pattern', 'Three drives pattern', IconArrowBounce],
      ['elliott-impulse', 'Elliott impulse wave (12345)', IconTrendingUp],
      ['elliott-correction', 'Elliott correction wave (ABC)', IconTrendingDown],
      ['elliott-triangle', 'Elliott triangle wave (ABCDE)', IconChartDots2],
      ['elliott-double-combo', 'Elliott double combo wave (WXY)', IconRoute],
      ['elliott-triple-combo', 'Elliott triple combo wave (WXYXZ)', IconSignature],
      ['cyclic-lines', 'Cyclic lines', IconColumns],
      ['time-cycles', 'Time cycles', IconCircleHalf],
      ['sine-line', 'Sine line', IconWaveSine],
    ],
  },
  {
    id: 'forecast',
    name: 'Forecasting & measuring',
    tools: [
      ['long-position', 'Long position', IconArrowBigUp],
      ['short-position', 'Short position', IconArrowBigDown],
      ['position-forecast', 'Forecast', IconTargetArrow],
      ['bar-pattern', 'Bars pattern', IconChartCandle],
      ['ghost-feed', 'Ghost feed', IconGhost],
      ['anchored-vwap', 'Anchored VWAP', IconWaveform],
      ['fixed-range-volume-profile', 'Fixed range volume profile', IconChartHistogram],
      ['anchored-volume-profile', 'Anchored volume profile', IconChartBar],
      ['price-range', 'Price range', IconArrowsVertical],
      ['date-range', 'Date range', IconArrowsHorizontal],
      ['date-and-price-range', 'Date and price range', IconRulerMeasure],
    ],
  },
  {
    id: 'shapes',
    name: 'Brushes, shapes & arrows',
    tools: [
      ['brush', 'Brush', IconBrush],
      ['highlighter', 'Highlighter', IconHighlight],
      ['rectangle', 'Rectangle', IconRectangle],
      ['rotated-rectangle', 'Rotated rectangle', IconSquareRotated],
      ['path', 'Path', IconArrowGuide],
      ['circle', 'Circle', IconCircle],
      ['ellipse', 'Ellipse', IconOval],
      ['polyline', 'Polyline', IconPolygon],
      ['triangle', 'Triangle', IconTriangle],
      ['arc', 'Arc', IconRotate],
      ['curve', 'Curve', IconArrowCurveRight],
      ['double-curve', 'Double curve', IconInfinity],
      ['sector', 'Sector', IconChartPie],
      ['arrow-marker', 'Arrow marker', IconArrowUpRhombus],
      ['arrow', 'Arrow', IconArrowRight],
      ['arrow-mark-up', 'Arrow mark up', IconArrowUp],
      ['arrow-mark-down', 'Arrow mark down', IconArrowDown],
    ],
  },
  {
    id: 'text',
    name: 'Text & notes',
    tools: [
      ['text', 'Text', IconTypography],
      ['note', 'Note', IconNote],
      ['pin', 'Pin', IconMapPin],
      ['comment', 'Comment', IconMessageCircle],
      ['price-label', 'Price label', IconTag],
      ['price-note', 'Price note', IconCurrencyDollar],
      ['signpost', 'Signpost', IconDirectionSign],
      ['callout', 'Callout', IconMessageDots],
      ['flag-mark', 'Flag mark', IconFlag],
      ['table', 'Table', IconTable],
    ],
  },
];
const ALL_TOOLS = GROUPS.flatMap((g) => g.tools);

const LS_LAST = 'term.draw.last.v1';
const LS_SETTINGS = 'term.draw.settings.v1';
type Magnet = 'off' | 'weak' | 'strong';
const MAGNET_TEXT: Record<Magnet, string> = { off: 'Magnet off', weak: 'Weak magnet', strong: 'Strong magnet' };

const COLORS = ['#2962ff', '#ffa028', '#16c784', '#ea3943', '#c792ea', '#e5c07b', '#56d4dd', '#ff7ab6', '#ffffff', '#787b86'];
const ICON_SIZE = 20;
const STROKE = 1.5;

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

/** The name of a button, shown straight away on hover (the browser's own tooltip waits a second). */
function useTip(side: 'right' | 'below') {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const on = (text: string) => ({
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
      const b = box.current?.getBoundingClientRect();
      const r = e.currentTarget.getBoundingClientRect();
      if (!b) return;
      setTip(side === 'right' ? { text, x: r.right - b.left + 8, y: r.top - b.top + r.height / 2 } : { text, x: r.left - b.left + r.width / 2, y: r.bottom - b.top + 6 });
    },
    onMouseLeave: () => setTip(null),
    'aria-label': text,
  });
  const el = tip ? (
    <div className={`dt-tip ${side}`} style={{ left: tip.x, top: tip.y }}>
      {tip.text}
    </div>
  ) : null;
  return { box, on, el, hide: () => setTip(null) };
}

export function DrawToolbar({ dm, hidden, onHidden, onClearAll }: { dm: DrawingManager; hidden: boolean; onHidden: (h: boolean) => void; onClearAll: () => void }) {
  const [tool, setToolState] = useState<DrawingKind | null>(dm.tool());
  const [last, setLast] = useState(loadLast);
  const [open, setOpen] = useState<string | null>(null);
  const [settings, setSettings] = useState(loadSettings);
  const tip = useTip('right');

  useEffect(() => dm.on('tool', (k: DrawingKind | null) => setToolState(k)), [dm]);
  useEffect(() => {
    dm.setMagnet(settings.magnet);
    dm.setStayInDrawingMode(settings.keep);
    localStorage.setItem(LS_SETTINGS, JSON.stringify(settings));
  }, [dm, settings]);
  // a click anywhere else, or Esc, closes a flyout
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !tip.box.current?.contains(e.target as Node) && setOpen(null);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, tip.box]);

  const arm = (g: Group | null, k: DrawingKind) => {
    if (g) {
      const next = { ...last, [g.id]: k };
      setLast(next);
      localStorage.setItem(LS_LAST, JSON.stringify(next));
    }
    if (hidden) onHidden(false);
    dm.setTool(tool === k ? null : k);
    setOpen(null);
    tip.hide();
  };
  const current = (g: Group) => g.tools.find((t) => t[0] === last[g.id]) ?? g.tools[0];
  const nextMagnet: Record<Magnet, Magnet> = { off: 'weak', weak: 'strong', strong: 'off' };
  const btn = (key: string, name: string, icon: ReactNode, active: boolean, onClick: () => void, extra: ReactNode = null) => (
    <button key={key} className={`dt-btn ${active ? 'on' : ''}`} onClick={onClick} {...tip.on(name)}>
      {icon}
      {extra}
    </button>
  );
  const measure = ALL_TOOLS.find((t) => t[0] === 'date-and-price-range')!;

  return (
    <div className="dt-bar" ref={tip.box} onPointerDown={(e) => e.stopPropagation()}>
      {btn('cursor', 'Cross / cursor (Esc)', <IconPointer size={ICON_SIZE} stroke={STROKE} />, !tool, () => dm.setTool(null))}
      <span className="dt-sep" />
      {GROUPS.map((g) => {
        const [k, name, Ico] = current(g);
        const inGroup = g.tools.some((t) => t[0] === tool);
        return (
          <div key={g.id} className="dt-group">
            {btn(g.id, name, <Ico size={ICON_SIZE} stroke={STROKE} />, inGroup, () => arm(g, k))}
            <button className={`dt-more ${open === g.id ? 'open' : ''}`} onClick={() => setOpen(open === g.id ? null : g.id)} {...tip.on(`All ${g.name.toLowerCase()} (${g.tools.length})`)}>
              <svg viewBox="0 0 6 10" width="6" height="10">
                <path d="M1 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.3" />
              </svg>
            </button>
            {open === g.id && (
              <div className="dt-fly" onMouseEnter={tip.hide}>
                <div className="dt-fly-head">{g.name}</div>
                {g.tools.map(([tk, label, TIco]) => (
                  <button key={tk} className={`dt-fly-item ${tool === tk ? 'on' : ''}`} onClick={() => arm(g, tk)}>
                    <TIco size={18} stroke={STROKE} />
                    <span>{label}</span>
                    {current(g)[0] === tk && <i className="dt-fly-last" />}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
      {btn('measure', 'Measure — % move, bars and time between two points', <IconRulerMeasure size={ICON_SIZE} stroke={STROKE} />, tool === measure[0], () => arm(null, measure[0]))}
      <span className="dt-sep" />
      {btn(
        'magnet',
        `${MAGNET_TEXT[settings.magnet]} — snaps to candle open / high / low / close (click to change)`,
        settings.magnet === 'off' ? <IconMagnetOff size={ICON_SIZE} stroke={STROKE} /> : <IconMagnet size={ICON_SIZE} stroke={STROKE} />,
        settings.magnet !== 'off',
        () => setSettings((s) => ({ ...s, magnet: nextMagnet[s.magnet] })),
        settings.magnet === 'strong' ? <i className="dt-badge">S</i> : null,
      )}
      {btn('keep', settings.keep ? 'Stay in drawing mode: on' : 'Stay in drawing mode: off', <IconPencil size={ICON_SIZE} stroke={STROKE} />, settings.keep, () => setSettings((s) => ({ ...s, keep: !s.keep })))}
      {btn('hide', hidden ? 'Show all drawings' : 'Hide all drawings', hidden ? <IconEyeOff size={ICON_SIZE} stroke={STROKE} /> : <IconEye size={ICON_SIZE} stroke={STROKE} />, hidden, () => onHidden(!hidden))}
      {btn('trash', 'Remove all drawings on this coin (Ctrl+Z brings them back)', <IconTrash size={ICON_SIZE} stroke={STROKE} />, false, onClearAll)}
      {tip.el}
    </div>
  );
}

/** Colour / width / line style / lock / clone / delete for the selected drawing (TradingView's floating style bar). */
export function DrawStyleBar({ dm }: { dm: DrawingManager }) {
  const [sel, setSel] = useState<Drawing | null>(null);
  const tip = useTip('below');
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
  const name = ALL_TOOLS.find((t) => t[0] === sel.kind)?.[1] ?? sel.kind;
  const st = sel.style as Drawing['style'] & { backgroundColor?: string };
  const restyle = (patch: Partial<typeof st>) => dm.update({ ...sel, style: { ...st, ...patch } } as Drawing);
  const setColor = (c: string) => restyle(st.backgroundColor != null ? { color: c, backgroundColor: c } : { color: c });
  const locked = !!(sel as Drawing & { locked?: boolean }).locked;
  return (
    <div className="dt-style" ref={tip.box} onPointerDown={(e) => e.stopPropagation()}>
      <span className="dt-style-name">{name}</span>
      {COLORS.map((c) => (
        <button key={c} className={`dt-sw ${st.color?.toLowerCase() === c ? 'on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} {...tip.on(c)} />
      ))}
      <label className="dt-sw dt-sw-any" {...tip.on('Any colour')}>
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(st.color ?? '') ? st.color : '#2962ff'} onChange={(e) => setColor(e.target.value)} />
      </label>
      <span className="dt-vsep" />
      {[1, 2, 3, 4].map((w) => (
        <button key={w} className={`dt-w ${st.width === w ? 'on' : ''}`} onClick={() => restyle({ width: w })} {...tip.on(`Line width ${w}px`)}>
          <i style={{ height: w }} />
        </button>
      ))}
      <span className="dt-vsep" />
      {(['solid', 'dashed', 'dotted'] as const).map((ls) => (
        <button key={ls} className={`dt-ls ${st.lineStyle === ls ? 'on' : ''}`} onClick={() => restyle({ lineStyle: ls })} {...tip.on(`${ls[0].toUpperCase()}${ls.slice(1)} line`)}>
          <i className={ls} />
        </button>
      ))}
      <span className="dt-vsep" />
      <button className={`dt-txt ${locked ? 'on' : ''}`} onClick={() => dm.update({ ...sel, locked: !locked } as Drawing)} {...tip.on(locked ? 'Unlock' : 'Lock — no dragging, no deleting')}>
        {locked ? <IconLock size={16} stroke={STROKE} /> : <IconLockOpen size={16} stroke={STROKE} />}
      </button>
      <button className="dt-txt" onClick={() => dm.add({ ...sel, id: undefined } as unknown as Parameters<DrawingManager['add']>[0])} {...tip.on('Clone')}>
        <IconCopy size={16} stroke={STROKE} />
      </button>
      <button className="dt-txt danger" onClick={() => dm.remove(sel.id)} {...tip.on('Delete (Del)')}>
        <IconX size={16} stroke={STROKE} />
      </button>
      {tip.el}
    </div>
  );
}
