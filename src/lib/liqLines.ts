/**
 * Draws big liquidations on a chart: a dot where it happened and a dashed line to the right at
 * the liquidation price, with a small tag (side, size, price). Nothing else.
 */
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, Time } from 'lightweight-charts';
import { fmtUsd } from './format';
import type { Liq } from './market';
import { DOWN, MONO, UP } from './theme';

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

export interface LiqLinesHost {
  /** x pixel of the candle that contains this timestamp; null if it is before the loaded history */
  timeToX: (ts: number) => number | null;
  fmtPrice: (p: number) => string;
}

const TAG_H = 15;

export class LiqLinesPrimitive implements ISeriesPrimitive<Time> {
  private items: Liq[] = [];
  private series: ISeriesApi<'Candlestick'> | null = null;
  private request: (() => void) | null = null;
  private host: LiqLinesHost;
  constructor(host: LiqLinesHost) {
    this.host = host;
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.series = p.series as ISeriesApi<'Candlestick'>;
    this.request = p.requestUpdate;
  }
  detached() {
    this.series = this.request = null;
  }
  setItems(items: Liq[]) {
    this.items = items;
    this.request?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    const self = this;
    return [
      {
        zOrder: () => 'top',
        renderer: () => ({
          draw(target: DrawTarget) {
            const s = self.series;
            if (!s || !self.items.length) return;
            target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
              const W = mediaSize.width;
              const H = mediaSize.height;
              ctx.font = `600 10px ${MONO}`;
              ctx.textBaseline = 'middle';

              // visible rows, top to bottom
              const rows = self.items
                .map((it) => {
                  const y = s.priceToCoordinate(it.price);
                  if (y == null || y < 4 || y > H - 4) return null;
                  const x = Math.max(0, Math.min(W, self.host.timeToX(it.ts) ?? 0));
                  return { it, y: y as number, x, ly: y as number };
                })
                .filter((r): r is NonNullable<typeof r> => r !== null)
                .sort((a, b) => a.y - b.y);
              // nudge tags apart so they never overlap
              for (let i = 1; i < rows.length; i++) if (rows[i].ly - rows[i - 1].ly < TAG_H + 1) rows[i].ly = rows[i - 1].ly + TAG_H + 1;

              for (const { it, x, y, ly } of rows) {
                const color = it.side === 'long' ? DOWN : UP;
                const text = `${it.side === 'long' ? '▼ LONG' : '▲ SHORT'} ${fmtUsd(it.usd)} @ ${self.host.fmtPrice(it.price)}`;
                const boxW = ctx.measureText(text).width + 10;
                const boxX = W - boxW - 4;

                // the line: from where it happened to the right edge
                ctx.strokeStyle = color;
                ctx.globalAlpha = 0.8;
                ctx.lineWidth = 1;
                ctx.setLineDash([5, 4]);
                ctx.beginPath();
                ctx.moveTo(x, y);
                ctx.lineTo(Math.max(x, boxX), y);
                if (ly !== y) ctx.lineTo(boxX, ly);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.globalAlpha = 1;

                // dot at the liquidation, bigger for bigger size
                const r = Math.max(3, Math.min(8, 2 + Math.log10(it.usd / 50_000) * 3));
                ctx.fillStyle = color;
                ctx.beginPath();
                ctx.arc(x, y, r, 0, Math.PI * 2);
                ctx.fill();
                ctx.strokeStyle = '#0b0d10';
                ctx.lineWidth = 1.5;
                ctx.stroke();

                // small tag at the right end
                ctx.fillStyle = 'rgba(11,13,16,0.9)';
                ctx.fillRect(boxX, ly - TAG_H / 2, boxW, TAG_H);
                ctx.fillStyle = color;
                ctx.fillRect(boxX, ly - TAG_H / 2, 2, TAG_H);
                ctx.fillText(text, boxX + 6, ly + 0.5);
              }
            });
          },
        }),
      },
    ];
  }
}
