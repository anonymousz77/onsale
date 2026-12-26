/**
 * Whether the API has answered for real during this page load. Any JSON answer proves it, whichever comes first:
 * the event (served from the CDN in a fraction of a second) or the warm-up gate's own /health check.
 */
let up = false;
const listeners = new Set<() => void>();

export const apiKnownUp = () => up;

export function markApiUp() {
  if (up) return;
  up = true;
  for (const f of listeners) f();
  listeners.clear();
}

/** Calls `f` once, when the API is first known to be up. Returns a function that stops listening. */
export function onApiUp(f: () => void): () => void {
  if (up) {
    f();
    return () => {};
  }
  listeners.add(f);
  return () => listeners.delete(f);
}
