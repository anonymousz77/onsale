import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Every page's stylesheet stays in the document once loaded, and routes are prefetched, so two pages that style the
 * same class restyle each other. Each page keeps to its own names; the shared parts live in app.css, base.css and the kit.
 */
const SRC = join(__dirname, '..');
const read = (p: string) => readFileSync(join(SRC, p), 'utf8');

/** The class names used in a stylesheet's selectors (declarations and comments removed). */
function classes(css: string) {
  let s = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (let prev = ''; prev !== s; ) {
    prev = s;
    s = s.replace(/\{[^{}]*\}/g, ' ');
  }
  return new Set([...s.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]!));
}

describe('page stylesheets', () => {
  it('never style the same class as another page', () => {
    const shared = new Set([...classes(read('ui/ui.css')), ...classes(read('app.css')), ...classes(read('base.css'))]);
    const pages = readdirSync(join(SRC, 'pages')).filter((f) => f.endsWith('.css'));
    expect(pages.length).toBeGreaterThan(5);
    const owner = new Map<string, string>();
    const clashes: string[] = [];
    for (const f of pages)
      for (const c of classes(read(`pages/${f}`))) {
        if (shared.has(c)) continue;
        const had = owner.get(c);
        if (had) clashes.push(`.${c} in ${had} and ${f}`);
        else owner.set(c, f);
      }
    expect(clashes).toEqual([]);
  });
});
