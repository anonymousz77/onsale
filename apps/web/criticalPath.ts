/**
 * Tags that start the first page's critical requests from the HTML itself, instead of after the app's 130 KB entry
 * has downloaded and run: the connection to the API, the event (every page's first heading is the act's name), the
 * first screen's fonts and, in a build, the landing page's own module, the modules it imports and its stylesheet.
 * The next pages are only listed (in a meta tag): src/lib/later.ts prefetches them once the page heading has painted.
 */
export type Tag = { tag: 'link' | 'meta'; attrs: Record<string, string>; injectTo: 'head' | 'head-prepend' };
type Chunk = { type: 'chunk'; fileName: string; isEntry: boolean; facadeModuleId: string | null; imports: string[]; viteMetadata?: { importedCss: Set<string> } };
export type BundleLike = Record<string, Chunk | { type: 'asset'; fileName: string }>;

export function criticalTags(apiUrl: string, eventSlug: string, bundle?: BundleLike, page?: string, next: string[] = [], fonts: string[] = []): Tag[] {
  const api = apiUrl.replace(/\/$/, '');
  const tags: Tag[] = [
    { tag: 'link', attrs: { rel: 'preconnect', href: new URL(api).origin, crossorigin: '' }, injectTo: 'head-prepend' },
    // Matches the app's own fetch (cors, no credentials), so the app picks up this response instead of asking again.
    { tag: 'link', attrs: { rel: 'preload', as: 'fetch', href: `${api}/events/${eventSlug}`, crossorigin: '' }, injectTo: 'head' },
  ];
  if (!bundle || !page) return tags;
  // The first screen's fonts, named without their hash. Otherwise the browser finds them only once the app has drawn
  // text, after the entry has downloaded and run. Measured: first paint 0.3 s sooner on a throttled phone.
  for (const name of fonts) {
    const font = Object.values(bundle).find((a) => a.type === 'asset' && a.fileName.startsWith(`assets/${name}-`) && a.fileName.endsWith('.woff2'));
    if (font) tags.push({ tag: 'link', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', href: `/${font.fileName}`, crossorigin: '' }, injectTo: 'head' });
  }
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
  // The next pages, listed rather than prefetched: even at idle priority, prefetches named in the HTML start with the page
  // and share a slow connection with the first screen (measured: the act's name painted later).
  const later = reach(next.flatMap((p) => find(p)?.fileName ?? []), new Set([...loaded, ...files]));
  const laterCss = [...cssOf(later)].filter((f) => !css.has(f));
  if (later.size) tags.push({ tag: 'meta', attrs: { name: 'onsale-later', content: [...later, ...laterCss].map((f) => `/${f}`).join(' ') }, injectTo: 'head' });
  return tags;
}
