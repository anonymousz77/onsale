import { useEffect, useRef, type RefObject } from 'react';

export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Damped spring for a handful of numbers. Calls `write` each frame and stops itself when settled. */
export function spring(n: number, write: (v: number[]) => void, stiffness = 220, damping = 26) {
  const x = Array<number>(n).fill(0), v = Array<number>(n).fill(0), goal = Array<number>(n).fill(0); let raf = 0, last = 0;
  const tick = (now: number) => {
    const dt = Math.min(0.032, (now - last) / 1000 || 0.016); last = now; let live = false;
    for (let i = 0; i < n; i++) {
      v[i]! += (stiffness * (goal[i]! - x[i]!) - damping * v[i]!) * dt; x[i]! += v[i]! * dt;
      if (Math.abs(goal[i]! - x[i]!) > 0.01 || Math.abs(v[i]!) > 0.02) live = true; else { x[i] = goal[i]!; v[i] = 0; }
    }
    write(x); raf = live ? requestAnimationFrame(tick) : 0;
  };
  return {
    to(...g: number[]) { g.forEach((k, i) => (goal[i] = k)); if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } },
    stop() { cancelAnimationFrame(raf); raf = 0; },
  };
}

/**
 * Magnetic pull. The element itself never moves (so it cannot slide out from under the pointer);
 * its children read --mx/--my (the cloth) and --lx/--ly (the label, which travels further).
 */
export function useMagnet(ref: RefObject<HTMLElement | null>, { reach = 70, pull = 0.24, max = 9 } = {}) {
  useEffect(() => {
    const el = ref.current; if (!el || reduced() || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    const s = spring(2, ([x = 0, y = 0]) => { el.style.setProperty('--mx', `${x}px`); el.style.setProperty('--my', `${y}px`); el.style.setProperty('--lx', `${x * 0.55}px`); el.style.setProperty('--ly', `${y * 0.55}px`); });
    let near = false;
    const move = (e: PointerEvent) => {
      const b = el.getBoundingClientRect(), dx = e.clientX - (b.left + b.width / 2), dy = e.clientY - (b.top + b.height / 2);
      const inside = Math.abs(dx) < b.width / 2 + reach && Math.abs(dy) < b.height / 2 + reach;
      if (inside) { near = true; const c = (v: number) => Math.max(-max, Math.min(max, v * pull)); s.to(c(dx), c(dy)); } else if (near) { near = false; s.to(0, 0); }
    };
    addEventListener('pointermove', move, { passive: true });
    return () => { removeEventListener('pointermove', move); s.stop(); };
  }, [ref, reach, pull, max]);
}

/** True after the first commit; lets CSS skip change animations on page load. */
export function useReady<T extends HTMLElement>() {
  const r = useRef<T>(null);
  useEffect(() => { const id = requestAnimationFrame(() => r.current?.setAttribute('data-ready', '')); return () => cancelAnimationFrame(id); }, []);
  return r;
}
