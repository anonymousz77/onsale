/**
 * Tags that start the first page's critical requests from the HTML itself, instead of after the app's 130 KB entry
 * has downloaded and run: the connection to the API, the event (every page's first heading is the act's name), and,
 * in a build, the landing page's own module and the modules it imports.
 */
export type Tag = { tag: 'link'; attrs: Record<string, string>; injectTo: 'head' | 'head-prepend' };
type Chunk = { type: 'chunk'; fileName: string; isEntry: boolean; facadeModuleId: string | null; imports: string[]; viteMetadata?: { importedCss: Set<string> } };
export type BundleLike = Record<string, Chunk | { type: 'asset'; fileName: string }>;

export function criticalTags(apiUrl: string, eventSlug: string, bundle?: BundleLike, page?: string, next: string[] = []): Tag[] {
  const api = apiUrl.replace(/\/$/, '');
  const tags: Tag[] = [
    { tag: 'link', attrs: { rel: 'preconnect', href: new URL(api).origin, crossorigin: '' }, injectTo: 'head-prepend' },
    // Matches the app's own fetch (cors, no credentials), so the app picks up this response instead of asking again.
    { tag: 'link', attrs: { rel: 'preload', as: 'fetch', href: `${api}/events/${eventSlug}`, crossorigin: '' }, injectTo: 'head' },
  ];
  if (!bundle || !page) return tags;
  const chunks = Object.values(bundle).filter((c): c is Chunk => c.type === 'chunk');
  const find = (p: string) => chunks.find((c) => c.facadeModuleId?.replace(/\\/g, '/').endsWith(p));
  const start = find(page);
  if (!start) return tags;
  const reach = (from: string[], skip = new Set<string>()) => {
    const seen = new Set<string>();
    const walk = (file: string) => {
      if (seen.has(file) || skip.has(file)) return;
      seen.add(file);
      const c = bundle[file];
      if (c?.type === 'chunk') c.imports.forEach(walk);
    };
    from.forEach(walk);
    return seen;
  };
  // What the entry loads anyway (itself and its static imports) is already on its way.
  const loaded = reach(chunks.filter((c) => c.isEntry).map((c) => c.fileName));
  const files = reach([start.fileName], loaded);
  for (const file of files) tags.push({ tag: 'link', attrs: { rel: 'modulepreload', href: `/${file}`, crossorigin: '' }, injectTo: 'head' });
  // Their stylesheets too: Vite loads a page's CSS before it runs the page, so it is on the same path.
  const cssOf = (from: Iterable<string>) => new Set([...from].flatMap((f) => { const c = bundle[f]; return c?.type === 'chunk' ? [...(c.viteMetadata?.importedCss ?? [])] : []; }));
  const css = cssOf(files);
  for (const file of css) tags.push({ tag: 'link', attrs: { rel: 'preload', as: 'style', href: `/${file}`, crossorigin: '' }, injectTo: 'head' });
  // The next pages go into the cache at idle priority. Fetched, not run: importing them would parse and run their code on
  // the main thread while the first page is still settling.
  const later = reach(next.flatMap((p) => find(p)?.fileName ?? []), new Set([...loaded, ...files]));
  const prefetch = (file: string) => tags.push({ tag: 'link', attrs: { rel: 'prefetch', href: `/${file}`, crossorigin: '' }, injectTo: 'head' });
  later.forEach(prefetch);
  for (const file of cssOf(later)) if (!css.has(file)) prefetch(file);
  return tags;
}
