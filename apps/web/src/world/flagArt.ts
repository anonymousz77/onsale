import { flags as ICS, getSvg } from 'signal-flags';

// No three.js in this file: the page shell imports it for the header flag, and must stay light.
/** The bunting colours, once lit and once in shade. Same shapes, two sets of ink. */
export const LIT = { outline: '#0000', black: '#16285A', blue: '#0A4DA8', green: '#0E8553', red: '#DB2C18', yellow: '#FFC91F', white: '#FFFFFF', orange: '#F7B21A' };
export const SHADE = { outline: '#0000', black: '#0B1B3B', blue: '#07367A', green: '#0A5F3C', red: '#A81E0F', yellow: '#EE9A12', white: '#C9DEEC', orange: '#EE9A12' };

const def = (ch: string) => {
  const k = ch.toLowerCase();
  if (k === 'z') return { ...ICS.z!, clrs: ['yellow', 'blue', 'red', 'black'] }; // signal-flags 4.2.0 ships Z in the wrong order
  return /\d/.test(k) ? ICS[`n${k}`] : ICS[k];
};
export const drawFlag = (ch: string, set: typeof LIT) => { const f = def(ch); return f ? getSvg(f, { outline: false, clrSet: set }) : ''; };
/** SVG markup for the DOM, always in the lit inks. One argument only, so it is safe inside [...text].map(). */
export const flagSvg = (ch: string) => drawFlag(ch, LIT);

