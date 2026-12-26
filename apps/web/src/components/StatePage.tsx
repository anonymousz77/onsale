import type { ReactNode } from 'react';
import { useCue, useWorld } from '../world/WorldStage';
import { Flag } from '../ui/Flag';
import type { Signal } from '../ui/signals';
import { saysInline, useFly } from '../lib/signal';

/** The gate with one flag on the mast. Also the door, where `flag` is null until something is scanned. */
export function MastArena({ flag }: { flag: Signal | null }) {
  const w = useWorld();
  useCue((k) => {
    k.reset();
    k.setBunting(false);
    void k.cue('door');
  });
  useCue((k) => k.raise(flag), [flag]);
  return !w && flag ? <Flag code={flag} className="mast-flat" /> : null;
}

/** Every full-page state: the flag on the mast, a heading, a sentence, usually one button, and what the flag means. */
export function StatePage({ flag, title, heading, children, action }: { flag: Signal; title?: string; heading: string; children: ReactNode; action?: ReactNode }) {
  useFly(flag, title ?? heading);
  return (
    <section className="st">
      <MastArena flag={flag} />
      <div className="st-text">
        <h1 tabIndex={-1}>{heading}</h1>
        <div className="st-say">{children}</div>
        {action && <div className="st-act">{action}</div>}
      </div>
      <p className="cap solid">
        Flag {flag} means “{saysInline(flag)}”
      </p>
    </section>
  );
}
