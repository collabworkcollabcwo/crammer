import { PaperAccount, PaperBook, usePaperTotals } from '../components/PaperBook';
import { PaperTicket } from '../components/PaperTicket';
import { dirClass, fmtPct } from '../lib/format';
import { fmtMoney } from '../lib/paper';
import { useStore } from '../lib/store';
import type { Coin } from '../lib/symbols';
import { WindowFrame } from './WindowFrame';
import { activeChart, retargetChart, setWinProps, workspace, type Win } from './workspace';

/**
 * Paper trading: an account of pretend money on the terminal's live prices. The order form trades the
 * market on the current chart; positions and orders are also drawn on every chart of their market.
 */
export function PaperWindow({ win, focused }: { win: Win; focused: boolean }) {
  // the market on the current chart (the focused one, else the one last used)
  const chartCoin = useStore(workspace, (s) => {
    const charts = s.wins.filter((w) => w.kind === 'chart');
    const cur = charts.find((w) => w.id === s.focused) ?? [...charts].sort((a, b) => b.z - a.z)[0];
    return cur?.props.coin as Coin | undefined;
  });
  const coin = (chartCoin ?? win.props.coin ?? 'BTC') as Coin;
  const show = (c: Coin) => {
    if (activeChart()) retargetChart(c);
    else setWinProps(win.id, { coin: c });
  };
  const t = usePaperTotals();
  return (
    <WindowFrame
      win={win}
      focused={focused}
      code="PT"
      title={
        <>
          Paper trading
          <span className="pt-title-eq" title="What the paper account is worth right now">
            {fmtMoney(t.equity)}
          </span>
          <span className={dirClass(t.total)} title={`Profit or loss on the ${fmtMoney(t.acc.start)} of pretend money put in`}>
            {fmtPct(t.totalPct)}
          </span>
        </>
      }
    >
      <div className="pt">
        <PaperAccount />
        <div className="pt-main">
          <PaperTicket coin={coin} onPickCoin={show} />
          <PaperBook onCoin={show} />
        </div>
      </div>
    </WindowFrame>
  );
}
