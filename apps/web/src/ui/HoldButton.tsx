import { useEffect, useRef, useState } from 'react';

/** Press and hold for anything that cannot be undone. Drains when released early. */
export function HoldButton({ children, onConfirm, ms = 900, tone = 'plain', disabled }: { children: string; onConfirm: () => void; ms?: number; tone?: 'plain' | 'danger'; disabled?: boolean }) {
  const fill = useRef<HTMLSpanElement>(null), anim = useRef<Animation | null>(null), pointer = useRef(false), downAt = useRef(0);
  const [note, setNote] = useState<'' | 'short' | 'armed'>('');
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(''), 4000); return () => clearTimeout(t); }, [note]);
  // Press length comes from the events' own timestamps (when the finger moved), not from when a busy page got round to them.
  const start = (at: number) => {
    if (disabled || anim.current?.playState === 'running') return;
    downAt.current = at;
    const a = fill.current!.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: ms, easing: 'linear', fill: 'forwards' });
    a.onfinish = () => { if (a.playbackRate > 0) { a.cancel(); anim.current = null; setNote(''); navigator.vibrate?.(12); onConfirm(); } else a.cancel(); };
    anim.current = a;
  };
  const release = (at?: number) => { const a = anim.current; if (!a || a.playState !== 'running') return; if ((at === undefined ? Number(a.currentTime) : at - downAt.current) < 260) setNote('short'); a.updatePlaybackRate(-2.5); anim.current = null; };
  const up = (at: number) => { release(at); setTimeout(() => { pointer.current = false; }); };  // the click that follows a press is handled before this runs
  const key = (k: string) => k === ' ' || k === 'Enter';
  return (
    <button type="button" className="hold" data-tone={tone} disabled={disabled}
      onPointerDown={(e) => { if (e.button) return; pointer.current = true; e.currentTarget.setPointerCapture(e.pointerId); start(e.timeStamp); }}
      onPointerUp={(e) => up(e.timeStamp)} onPointerCancel={(e) => up(e.timeStamp)} onBlur={() => release()} onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => { if (key(e.key)) { e.preventDefault(); if (!e.repeat) start(e.timeStamp); } }} onKeyUp={(e) => { if (key(e.key)) { e.preventDefault(); release(e.timeStamp); } }}
      // Screen readers and switch control send a bare click with no press behind it: ask once more instead of asking for a hold.
      onClick={() => { if (pointer.current) return; if (note === 'armed') { setNote(''); onConfirm(); } else setNote('armed'); }}>
      <span ref={fill} className="hold-fill" aria-hidden />
      <span className="hold-label">{note === 'armed' ? 'Press again to confirm' : note === 'short' ? 'Keep holding' : children}</span>
      <span className="sr" role="status">{note === 'armed' ? 'Press again to confirm' : ''}</span>
    </button>
  );
}
