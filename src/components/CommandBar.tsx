import { IconChevronRight } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { execute, suggest, type Suggestion } from '../windows/commands';

export function CommandBar() {
  const [value, setValue] = useState('');
  const [sel, setSel] = useState(-1);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const history = useRef<string[]>([]);
  const histIdx = useRef(-1);

  const sugg: Suggestion[] = open ? suggest(value) : [];

  // Start typing anywhere to command; "/" or ⌘K / Ctrl+K focuses.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        inputRef.current?.focus();
      } else if (/^[a-zA-Z0-9?]$/.test(e.key)) {
        e.preventDefault();
        inputRef.current?.focus();
        setValue((v) => v + e.key.toUpperCase());
        setOpen(true);
        setSel(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(null), 3500);
    return () => clearTimeout(t);
  }, [status]);

  const run = (cmd: string) => {
    if (!cmd.trim()) return;
    const r = execute(cmd);
    setStatus(r);
    if (r.ok) {
      history.current = [cmd.toUpperCase(), ...history.current.filter((h) => h !== cmd.toUpperCase())].slice(0, 30);
      setValue('');
      setOpen(false);
      inputRef.current?.blur();
    }
    setSel(-1);
    histIdx.current = -1;
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (sel >= 0 && sugg[sel]) run(sugg[sel].cmd);
      else {
        const r = execute(value);
        if (!r.ok && sugg[0]) run(sugg[0].cmd); // fall back to best suggestion
        else {
          setStatus(r);
          if (r.ok) {
            history.current = [value.toUpperCase(), ...history.current].slice(0, 30);
            setValue('');
            setOpen(false);
            inputRef.current?.blur();
          }
        }
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(sugg.length - 1, s + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!value || histIdx.current >= 0) {
        // walk command history
        const h = history.current;
        if (!h.length) return;
        histIdx.current = Math.min(h.length - 1, histIdx.current + 1);
        setValue(h[histIdx.current]);
        setOpen(false);
      } else setSel((s) => Math.max(-1, s - 1));
    } else if (e.key === 'Tab') {
      if (sugg.length) {
        e.preventDefault();
        setValue(sugg[Math.max(0, sel)].cmd);
        setSel(-1);
      }
    } else if (e.key === 'Escape') {
      setValue('');
      setOpen(false);
      inputRef.current?.blur();
    }
  };

  return (
    <div className="cmdbar">
      <IconChevronRight className="cmd-prompt" size={16} stroke={2.75} />
      <div className="cmd-field">
        <input
          ref={inputRef}
          className="cmd-input"
          value={value}
          spellCheck={false}
          autoComplete="off"
          placeholder="Type a coin or a command   DOGE  ·  ETH/BTC  ·  SOL 4H  ·  RSI  ·  LIQ  ·  HELP"
          onChange={(e) => {
            setValue(e.target.value.toUpperCase());
            setOpen(true);
            setSel(-1);
            histIdx.current = -1;
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={onKeyDown}
        />
        {sugg.length > 0 && (
          <div className="cmd-suggest">
            {sugg.map((s, i) => (
              <div
                key={s.cmd}
                className={`cmd-sugg ${i === sel ? 'sel' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  run(s.cmd);
                }}
              >
                <span className="cmd-sugg-cmd">{s.cmd}</span>
                <span className="cmd-sugg-desc">{s.desc}</span>
              </div>
            ))}
            <div className="cmd-sugg-hint">
              <kbd>↑</kbd>
              <kbd>↓</kbd> choose <kbd>Tab</kbd> complete <kbd>Enter</kbd> run <kbd>Esc</kbd> cancel
            </div>
          </div>
        )}
      </div>
      {status && <span className={`cmd-status ${status.ok ? 'ok' : 'err'}`}>{status.msg}</span>}
      <span className="cmd-kbd" title="Jump to the command line from anywhere (or just start typing)">
        {/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}
      </span>
    </div>
  );
}
