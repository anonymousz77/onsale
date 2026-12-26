// Writes the favicon for each signal the site flies: public/flags/p.svg and friends. Run once: node scripts/make-flags.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { flags, getSvg } from 'signal-flags';
const ink = { outline: '#10272B', black: '#1B3335', blue: '#1E4D52', green: '#4F7D5C', red: '#A6423A', yellow: '#D9B36A', white: '#FCFAF5', orange: '#C79A4B' };
flags.z = { ...flags.z, clrs: ['yellow', 'blue', 'red', 'black'] }; // signal-flags 4.2.0 ships Z in the wrong order
mkdirSync('public/flags', { recursive: true });
for (const k of 'pqhxcnadkyfozvujlb') {
  const art = getSvg(flags[k], { outline: false, clrSet: ink }).replace(/<svg[^>]*>|<\/svg>/g, '');
  writeFileSync(`public/flags/${k}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><path fill="#DCE5E1" d="M0 0H400V400H0Z"/><g transform="translate(40 80)">${art}</g></svg>\n`);
}
