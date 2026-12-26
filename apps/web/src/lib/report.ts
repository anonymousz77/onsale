/**
 * Error monitoring loads after the first paint: the page doesn't need it to appear (section 14 of the plan).
 * Anything reported before then waits for it.
 */
let loading: Promise<typeof import('./monitoring')> | null = null;
export function loadMonitoring() {
  loading ??= import('./monitoring').then((m) => {
    void m.initMonitoring();
    return m;
  });
  return loading;
}
export function reportError(err: unknown): void {
  void loadMonitoring().then((m) => m.reportError(err));
}
