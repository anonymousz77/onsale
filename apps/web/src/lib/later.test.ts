import { afterEach, describe, expect, it } from 'vitest';
import { prefetchLater } from './later';

afterEach(() => {
  document.head.innerHTML = '';
});

const prefetched = () => [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="prefetch"]')].map((l) => [l.getAttribute('href'), l.crossOrigin]);

describe('prefetchLater', () => {
  it('prefetches the files the page lists for later, the way modules are fetched', () => {
    document.head.innerHTML = '<meta name="onsale-later" content="/assets/QueuePage-q.js /assets/SeatsPage-s.js /assets/QueuePage-q.css">';
    prefetchLater();
    expect(prefetched()).toEqual([
      ['/assets/QueuePage-q.js', 'anonymous'],
      ['/assets/SeatsPage-s.js', 'anonymous'],
      ['/assets/QueuePage-q.css', 'anonymous'],
    ]);
  });

  it('does it once, however often it is called', () => {
    document.head.innerHTML = '<meta name="onsale-later" content="/assets/a.js">';
    prefetchLater();
    prefetchLater();
    expect(prefetched()).toHaveLength(1);
  });

  it('does nothing where the page lists nothing (the dev server)', () => {
    prefetchLater();
    expect(prefetched()).toHaveLength(0);
  });
});
