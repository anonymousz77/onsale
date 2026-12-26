// Writes the favicon for each signal the site flies: public/flags/p.svg and friends. Run once: node scripts/make-flags.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { flags, getSvg } from 'signal-flags';
const ink = { outline: '#0B1B3B', black: '#16285A', blue: '#0A4DA8', green: '#0E8553', red: '#DB2C18', yellow: '#FFC91F', white: '#FFFFFF', orange: '#F7B21A' };
flags.z = { ...flags.z, clrs: ['yellow', 'blue', 'red', 'black'] }; // signal-flags 4.2.0 ships Z in the wrong order
mkdirSync('public/flags', { recursive: true });
for (const k of 'pqhxcnadkyfozvujlb') {
  const art = getSvg(flags[k], { outline: false, clrSet: ink }).replace(/<svg[^>]*>|<\/svg>/g, '');
  writeFileSync(`public/flags/${k}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><path fill="#BFE3F4" d="M0 0H400V400H0Z"/><g transform="translate(40 80)">${art}</g></svg>\n`);
}
