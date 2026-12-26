import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useWorld } from '../world/WorldStage';
import { lightsOut } from '../world/sound';

export type Lights = 'up' | 'down';
const KEY = 'onsale.lights', subs = new Set<() => void>();
const saved = (): Lights | null => { try { const v = localStorage.getItem(KEY); return v === 'up' || v === 'down' ? v : null; } catch { return null; } };
let chosen = saved(), mood: Lights = 'up';
const now = (): Lights => chosen ?? mood;
const show = () => { document.documentElement.dataset.lights = now(); subs.forEach((f) => f()); };
show();                                                                 // runs on import, before the first paint

/** The switch in the header. Putting it back to what the page wanted anyway forgets the choice. */
export function setLights(up: boolean) {
  const m: Lights = up ? 'up' : 'down'; chosen = m === mood ? null : m;
  try { if (chosen) localStorage.setItem(KEY, chosen); else localStorage.removeItem(KEY); } catch { /* private window: it just isn't remembered */ }
  show();
}
export const useLights = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, now);
/** For a page with a mood of its own: the order page asks for 'down'. A choice made with the switch always wins. */
export function useMood(m: Lights) { useEffect(() => { mood = m; show(); return () => { mood = 'up'; show(); }; }, [m]); }
/** Render once inside <WorldStage>. Keeps the arena's lights and the page's colours in step. */
export function HouseLights() {
  const mode = useLights(), world = useWorld(), first = useRef(true);
  useEffect(() => { if (!world) { first.current = true; return; } world.setHouseLights(mode === 'up', first.current); if (!first.current) lightsOut(); first.current = false; }, [world, mode]);
  return null;
}
