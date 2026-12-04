import { IconCheck, IconCopy } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { copyText, useContract } from '../lib/contracts';
import { plainName, type Coin } from '../lib/symbols';

/**
 * A small copy button beside a coin's name: one press puts the coin's contract address on the clipboard.
 * The address itself is never shown. Coins without a contract (BTC, SOL, stocks…) get no button.
 * Give it `key={coin}` so a tick from the last coin doesn't linger on the next one.
 */
export function CopyCA({ coin, price, said = false, onCopied }: { coin: Coin; price?: number | null; /** also say "Copied" beside it (a phone has no tooltip) */ said?: boolean; onCopied?: (chain: string) => void }) {
  const ca = useContract(coin, price);
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!ca) return null;
  const name = plainName(coin);
  const hint = state === 'done' ? `${name} contract address copied` : state === 'failed' ? "Couldn't copy: the browser didn't allow it" : `Copy the ${name} contract address (${ca.chain})`;
  return (
    <>
      <button
        type="button"
        className={`ca-copy ${state}`}
        title={hint}
        aria-label={hint}
        // the title bar it sits in is double-clicked to fill the screen
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={async (e) => {
          e.stopPropagation();
          const ok = await copyText(ca.address);
          setState(ok ? 'done' : 'failed');
          if (ok) onCopied?.(ca.chain);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setState('idle'), 1600);
        }}
      >
        {state === 'done' ? <IconCheck size={14} stroke={2.6} /> : <IconCopy size={14} stroke={1.8} />}
      </button>
      {said && state !== 'idle' && <span className={`ca-said ${state}`}>{state === 'done' ? `Copied · ${ca.chain}` : "Couldn't copy"}</span>}
    </>
  );
}
