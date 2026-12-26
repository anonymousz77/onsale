import * as THREE from 'three';
import { LIT, SHADE, drawFlag } from './flagArt';

const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
export const CELLS = { cols: 6, rows: 6, w: 256, h: 192 };
export const cellOf = (ch: string) => Math.max(0, CHARS.indexOf(ch.toUpperCase()));

/** Draws the package's SVG shapes straight onto a canvas, so the page needs no data: images in its CSP. */
function paintFlag(x: CanvasRenderingContext2D, svg: string, dx: number, dy: number, w: number, h: number) {
  const [, , vw = 1, vh = 1] = (/viewBox="([^"]+)"/.exec(svg)?.[1] ?? '0 0 1 1').split(' ').map(Number);
  x.save(); x.translate(dx, dy); x.scale(w / vw, h / vh);
  for (const [tag] of svg.matchAll(/<(?:path|circle)[^>]*>/g)) {
    const at = (k: string) => new RegExp(` ${k}="([^"]*)"`).exec(tag)?.[1] ?? '', fill = at('fill'); if (!fill || fill === 'none') continue;
    x.fillStyle = fill;
    if (tag.startsWith('<circle')) { x.beginPath(); x.arc(+at('cx'), +at('cy'), +at('r'), 0, Math.PI * 2); x.fill(); } else x.fill(new Path2D(at('d')));
  }
  x.restore();
}
function sheet(set: typeof LIT) {
  const c = document.createElement('canvas');
  c.width = CELLS.cols * CELLS.w; c.height = CELLS.rows * CELLS.h;
  const x = c.getContext('2d')!;
  [...CHARS].forEach((ch, i) => {
    const cx = (i % CELLS.cols) * CELLS.w, cy = Math.floor(i / CELLS.cols) * CELLS.h, pennant = /\d/.test(ch);
    paintFlag(x, drawFlag(ch, set), cx, pennant ? cy + (CELLS.h - 96) / 2 : cy, CELLS.w, pennant ? 96 : CELLS.h); // pennants keep their 8:3 shape
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace; t.anisotropy = 8; t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.flipY = false;
  return t;
}
let cache: { lit: THREE.Texture; shade: THREE.Texture } | undefined;
export const flagSheets = () => (cache ??= { lit: sheet(LIT), shade: sheet(SHADE) });
