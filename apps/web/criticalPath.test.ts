import { describe, expect, it } from 'vitest';
import { criticalTags, type BundleLike } from './criticalPath';

const bundle: BundleLike = {
  'assets/index-a.js': { type: 'chunk', fileName: 'assets/index-a.js', isEntry: true, facadeModuleId: '/app/src/main.tsx', imports: ['assets/runtime-r.js'] },
  'assets/runtime-r.js': { type: 'chunk', fileName: 'assets/runtime-r.js', isEntry: false, facadeModuleId: null, imports: [] },
  'assets/LandingPage-b.js': { type: 'chunk', fileName: 'assets/LandingPage-b.js', isEntry: false, facadeModuleId: '/app/src/pages/LandingPage.tsx', imports: ['assets/index-a.js', 'assets/runtime-r.js', 'assets/cues-c.js'], viteMetadata: { importedCss: new Set(['assets/LandingPage-b.css']) } },
  'assets/cues-c.js': { type: 'chunk', fileName: 'assets/cues-c.js', isEntry: false, facadeModuleId: '/app/src/world/cues.ts', imports: ['assets/layout-d.js'] },
  'assets/layout-d.js': { type: 'chunk', fileName: 'assets/layout-d.js', isEntry: false, facadeModuleId: '/app/src/world/layout.ts', imports: [] },
  'assets/world-e.js': { type: 'chunk', fileName: 'assets/world-e.js', isEntry: false, facadeModuleId: '/app/src/world/world.ts', imports: ['assets/layout-d.js'] },
  'assets/QueuePage-q.js': { type: 'chunk', fileName: 'assets/QueuePage-q.js', isEntry: false, facadeModuleId: '/app/src/pages/QueuePage.tsx', imports: ['assets/index-a.js', 'assets/hold-h.js'], viteMetadata: { importedCss: new Set(['assets/QueuePage-q.css']) } },
  'assets/SeatsPage-s.js': { type: 'chunk', fileName: 'assets/SeatsPage-s.js', isEntry: false, facadeModuleId: '/app/src/pages/SeatsPage.tsx', imports: ['assets/hold-h.js', 'assets/layout-d.js'], viteMetadata: { importedCss: new Set() } },
  'assets/hold-h.js': { type: 'chunk', fileName: 'assets/hold-h.js', isEntry: false, facadeModuleId: '/app/src/ui/hold.ts', imports: [] },
  'assets/index-a.css': { type: 'asset', fileName: 'assets/index-a.css' },
};

describe('criticalTags', () => {
  it('opens the API connection and asks for the event from the HTML, so neither waits for the app to start', () => {
    const tags = criticalTags('https://api.example.com/', 'midnight-signal-live');
    expect(tags).toEqual([
      { tag: 'link', attrs: { rel: 'preconnect', href: 'https://api.example.com', crossorigin: '' }, injectTo: 'head-prepend' },
      { tag: 'link', attrs: { rel: 'preload', as: 'fetch', href: 'https://api.example.com/events/midnight-signal-live', crossorigin: '' }, injectTo: 'head' },
    ]);
  });

  it('in a build, also preloads the landing page and every module it needs that the entry and its imports do not already load', () => {
    const hrefs = criticalTags('https://api.example.com', 'x', bundle, 'src/pages/LandingPage.tsx')
      .filter((t) => t.attrs.rel === 'modulepreload')
      .map((t) => t.attrs.href);
    expect(hrefs).toEqual(['/assets/LandingPage-b.js', '/assets/cues-c.js', '/assets/layout-d.js']);
  });

  it('preloads the landing page\'s own stylesheet, which the page waits for before it runs', () => {
    const css = criticalTags('https://api.example.com', 'x', bundle, 'src/pages/LandingPage.tsx').filter((t) => t.attrs.as === 'style');
    expect(css).toEqual([{ tag: 'link', attrs: { rel: 'preload', as: 'style', href: '/assets/LandingPage-b.css', crossorigin: '' }, injectTo: 'head' }]);
  });

  it('fetches the next pages into the cache at idle priority, without running them, skipping what is already on its way', () => {
    const tags = criticalTags('https://api.example.com', 'x', bundle, 'src/pages/LandingPage.tsx', ['src/pages/QueuePage.tsx', 'src/pages/SeatsPage.tsx']);
    expect(tags.filter((t) => t.attrs.rel === 'prefetch').map((t) => t.attrs.href)).toEqual(['/assets/QueuePage-q.js', '/assets/hold-h.js', '/assets/SeatsPage-s.js', '/assets/QueuePage-q.css']);
  });

  it('adds no module preloads when the page is not in the bundle', () => {
    expect(criticalTags('https://api.example.com', 'x', bundle, 'src/pages/Missing.tsx').some((t) => t.attrs.rel === 'modulepreload')).toBe(false);
  });
});
