import { createContext, useContext, useEffect, useRef, useState, type DependencyList, type ReactNode } from 'react';
import type { World } from './world';
import type { CueName } from './cues';

const Ctx = createContext<World | null>(null);
/** null until the 3D chunk has loaded, and for ever on machines that cannot run it. Every page must work with null. */
export const useWorld = () => useContext(Ctx);
const Failed = createContext(true);
/** True once 3D is known not to run here (and outside a stage). False while it is still starting: show stills only when this is true. */
export const useWorldFailed = () => useContext(Failed);

/** True for renderers that draw WebGL on the processor instead of a graphics card. */
export const softwareRenderer = (name: string) => /swiftshader|llvmpipe|softpipe|basic render|software/i.test(name);

/** null when 3D can't run here (no WebGL 2, or data saver on); otherwise whether it would be drawn in software. */
const probe = (): { software: boolean } | null => {
  const c = (navigator as { connection?: { saveData?: boolean } }).connection;
  if (c?.saveData) return null;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return null;
    const name = String(gl.getParameter(gl.RENDERER) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { software: softwareRenderer(name) };
  } catch { return null; }
};
const quality = () => {
  const n = navigator as { deviceMemory?: number; hardwareConcurrency?: number };
  return matchMedia('(pointer: coarse)').matches || (n.deviceMemory ?? 8) <= 4 || (n.hardwareConcurrency ?? 8) <= 4 ? 'low' : 'high';
};

/** Resolves once a page heading (h1) has been painted, or after `cap` ms, or at once where paints can't be observed. */
function headingPainted(cap = 3000) {
  return new Promise<void>((resolve) => {
    if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('largest-contentful-paint')) return resolve();
    const done = () => { po.disconnect(); clearTimeout(t); resolve(); };
    const po = new PerformanceObserver((list) => { if (list.getEntries().some((e) => (e as PerformanceEntry & { element?: Element | null }).element?.tagName === 'H1')) done(); });
    const t = setTimeout(done, cap);
    po.observe({ type: 'largest-contentful-paint', buffered: true });
  });
}

/**
 * Mount once in the root layout, outside the router outlet, so the arena survives every navigation.
 * `still` names the picture (public/stills) shown when 3D cannot run: no WebGL, data saver on, or the graphics context was lost.
 */
export function WorldStage({ children, still, lights = 'up' }: { children: ReactNode; still?: 'arena' | 'line' | 'door'; lights?: 'up' | 'down' }) {
  const canvas = useRef<HTMLCanvasElement>(null), [world, setWorld] = useState<World | null>(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    let dead = false, w: World | null = null; const el = canvas.current!, rm = matchMedia('(prefers-reduced-motion: reduce)');
    const lost = (e: Event) => { e.preventDefault(); w?.dispose(); w = null; setWorld(null); setFailed(true); };
    const start = async () => {
      if (dead) return; const can = probe(); if (!can) return setFailed(true);
      try {
        const { createWorld } = await import('./world'); if (dead) return;
        // Drawn in software every pixel costs processor time the page needs: one pixel per CSS pixel is plenty there.
        w = await createWorld(el, { quality: quality(), reducedMotion: rm.matches, maxPixelRatio: can.software ? 1 : undefined }); if (dead) { w.dispose(); return; }
        el.addEventListener('webglcontextlost', lost); setWorld(w);
      } catch (e) { console.error(e); setFailed(true); }
    };
    // Let the words paint first (section 14: the act's name never waits for the 3D). Opening a graphics context can hold
    // the next frame back, and building the scene holds the main thread, so neither may land before the page's heading is
    // on screen: wait for the paint of the first h1 (3 s at most, and at once where paints can't be observed), then the
    // fonts, two frames and the first idle moment.
    let idle = 0, timer = 0;
    const later = () => { if (dead) return; if ('requestIdleCallback' in window) idle = requestIdleCallback(() => void start(), { timeout: 1200 }); else timer = setTimeout(() => void start(), 200) as unknown as number; };
    const fonts = document.fonts?.ready ?? Promise.resolve();
    void headingPainted().then(() => Promise.race([fonts, new Promise((r) => setTimeout(r, 1500))])).then(() => requestAnimationFrame(() => requestAnimationFrame(later)));
    const motion = () => w?.setReducedMotion(rm.matches); rm.addEventListener('change', motion);
    return () => { dead = true; if (idle) cancelIdleCallback(idle); clearTimeout(timer); rm.removeEventListener('change', motion); el.removeEventListener('webglcontextlost', lost); w?.dispose(); };
  }, []);
  return (
    <Failed.Provider value={failed}><Ctx.Provider value={world}>
      <canvas ref={canvas} className="world" data-on={world ? '' : undefined} aria-hidden />
      {still && failed && <picture><source media="(max-aspect-ratio: 9/10)" srcSet={`/stills/${still}-tall-${lights}.webp`} /><img className="world-still" src={`/stills/${still}-wide-${lights}.webp`} alt="" /></picture>}
      {children}
    </Ctx.Provider></Failed.Provider>
  );
}
/** Send the camera somewhere when a page mounts or its inputs change. */
export function useCue(go: CueName | ((w: World) => unknown), deps: DependencyList = []) {
  const w = useWorld();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (!w) return; if (typeof go === 'string') void w.cue(go); else go(w); }, [w, ...deps]);
}
