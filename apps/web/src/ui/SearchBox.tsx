import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';

/** Search expand for any list (My tickets uses it). Same behaviour and styles as SeatSearch, without the suggestions. */
export function SearchBox({ label, placeholder, value, onChange }: { label: string; placeholder: string; value: string; onChange: (v: string) => void }) {
  const [wide, setWide] = useState(false), input = useRef<HTMLInputElement>(null), open = wide || value !== '';
  const close = () => { onChange(''); setWide(false); };
  return (
    <div className="se" role="search" data-open={open || undefined} onBlur={(e) => { if (!value && !e.currentTarget.contains(e.relatedTarget)) setWide(false); }}>
      <button type="button" className="se-btn" aria-label={open ? 'Clear search' : label} aria-expanded={open} onClick={() => { if (open) close(); else { flushSync(() => setWide(true)); input.current?.focus({ preventScroll: true }); } }}>
        <svg viewBox="0 0 24 24" aria-hidden>{open ? <path d="M5 5 19 19M19 5 5 19" /> : <><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5 21 21" /></>}</svg>
      </button>
      <input ref={input} className="se-in" type="text" inputMode="search" enterKeyHint="search" aria-label={label} placeholder={placeholder} autoComplete="off" tabIndex={open ? 0 : -1} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') close(); }} />
    </div>
  );
}
