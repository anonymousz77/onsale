import { flags as ICS, getSvg } from 'signal-flags';

// No three.js in this file: the page shell imports it for the header flag, and must stay light.
/** The bunting colours (dyed in the site's inks rather than the code's primaries), once lit and once in shade. Same shapes, two sets of ink. */
export const LIT = { outline: '#0000', black: '#1B3335', blue: '#1E4D52', green: '#4F7D5C', red: '#A6423A', yellow: '#D9B36A', white: '#FCFAF5', orange: '#C79A4B' };
export const SHADE = { outline: '#0000', black: '#10272B', blue: '#143A3E', green: '#3A5F45', red: '#7E2F29', yellow: '#B58A42', white: '#D3DAD4', orange: '#B58A42' };

const def = (ch: string) => {
  const k = ch.toLowerCase();
  if (k === 'z') return { ...ICS.z!, clrs: ['yellow', 'blue', 'red', 'black'] }; // signal-flags 4.2.0 ships Z in the wrong order
  return /\d/.test(k) ? ICS[`n${k}`] : ICS[k];
};
export const drawFlag = (ch: string, set: typeof LIT) => { const f = def(ch); return f ? getSvg(f, { outline: false, clrSet: set }) : ''; };
/** SVG markup for the DOM, always in the lit inks. One argument only, so it is safe inside [...text].map(). */
export const flagSvg = (ch: string) => drawFlag(ch, LIT);

