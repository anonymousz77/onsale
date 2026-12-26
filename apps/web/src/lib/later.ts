/**
 * Prefetches the next pages' files (queue and seats), which the built page lists in a meta tag (see criticalPath.ts).
 * Called once the page heading has painted: the files go into the cache at idle priority without running any of their
 * code, so getting in line is instant and the first screen never shares the connection with them.
 */
export function prefetchLater(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="onsale-later"]');
  if (!meta) return;
  for (const href of meta.content.split(/\s+/).filter(Boolean)) {
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.href = href;
    // The same request as the module loader's own, so it is served from the cache.
    link.crossOrigin = 'anonymous';
    document.head.append(link);
  }
  meta.remove();
}
