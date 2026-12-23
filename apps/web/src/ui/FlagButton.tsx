import { useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useMagnet } from './motion';

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  children: ReactNode;
  /** Button to progress. `step` counts finished steps out of `of`; it must come from real events, never a timer. */
  progress?: { step: number; of: number; label: string } | null;
  done?: string | null;
  wide?: boolean;
};
/** The primary action: a yellow swallowtail. One per screen. */
export function FlagButton({ children, progress, done, wide, className = '', onClick, ...rest }: Props) {
  const ref = useRef<HTMLButtonElement>(null); useMagnet(ref);
  const state = done ? 'done' : progress ? 'busy' : 'idle';
  return (
    <button ref={ref} type="button" {...rest} className={`fb ${wide ? 'fb-wide' : ''} ${className}`} data-state={state} aria-disabled={state !== 'idle' || undefined}
      onClick={(e) => { if (state === 'idle') onClick?.(e); else e.preventDefault(); }}
      style={{ ...rest.style, ['--p' as string]: done ? 1 : progress ? Math.max(0.06, progress.step / progress.of) : 0 }}>
      <span className="fb-cloth" aria-hidden><span className="fb-fill" /><span className="fb-fold" /></span>
      <span className="fb-label">{done ?? progress?.label ?? children}</span>
      <svg className="fb-tick" viewBox="0 0 24 24" aria-hidden><path d="M4 12.5l5.2 5.2L20 7" pathLength={1} /></svg>
      <span className="sr" role="status">{done ?? progress?.label ?? ''}</span>
    </button>
  );
}
