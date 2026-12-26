import * as THREE from 'three';

/** Every colour in the 3D world is one of these inks, in three flat tones. */
export const INK = {
  paper: 0, concrete: 1, quay: 2, floor: 3, lower: 4, upper: 5, you: 6, stop: 7,
  sold: 8, cloth: 9, sea: 10, deck: 11, shirtA: 12, shirtB: 13, go: 14, steel: 15,
} as const;
export type InkName = keyof typeof INK;

type Tones = [lit: string, mid: string, deep: string];
const DAY: Record<InkName, Tones> = {
  paper:    ['#FCFAF5', '#E4E6DF', '#B9C5C0'],
  concrete: ['#F3F1EA', '#D6DCD6', '#A3B3AE'],
  quay:     ['#E8EBE5', '#CDD7D2', '#9DB0AA'],
  floor:    ['#1E4D52', '#173F43', '#0F2D30'],
  lower:    ['#3F7C7A', '#336664', '#254D4C'],
  upper:    ['#8DB5AE', '#729A93', '#567B75'],
  you:      ['#D9B36A', '#C79A4B', '#A07733'],
  stop:     ['#A6423A', '#87352E', '#622620'],
  sold:     ['#252C2B', '#1B2221', '#131918'],
  cloth:    ['#FCFAF5', '#E2E4DD', '#B7C3BE'],
  sea:      ['#DCE5E1', '#CBD8D3', '#B3C6C0'],
  deck:     ['#173235', '#112628', '#0C1E20'],
  shirtA:   ['#A6423A', '#87352E', '#622620'],
  shirtB:   ['#F3F1EA', '#D6DCD6', '#A3B3AE'],
  go:       ['#4F7D5C', '#41694C', '#3A5F45'],
  steel:    ['#6E8784', '#556E6B', '#3D5552'],
};
const NIGHT: Record<InkName, Tones> = {
  paper:    ['#5E8783', '#2F5552', '#183634'],
  concrete: ['#3A615E', '#234441', '#152D2B'],
  quay:     ['#21403E', '#18322F', '#102523'],
  floor:    ['#2F6A6E', '#1D4A4E', '#123236'],
  lower:    ['#4C8A87', '#2C5E5C', '#1B3E3C'],
  upper:    ['#86B2AC', '#4F7C77', '#2C524E'],
  you:      ['#D9B36A', '#C79A4B', '#A07733'],
  stop:     ['#A6423A', '#87352E', '#622620'],
  sold:     ['#11292B', '#0D2123', '#09191A'],
  cloth:    ['#C8D6D1', '#86A29C', '#4C6B66'],
  sea:      ['#0F2326', '#0C1E20', '#09181A'],
  deck:     ['#0B1C1E', '#081618', '#061113'],
  shirtA:   ['#11292B', '#0D2123', '#09191A'],
  shirtB:   ['#16302F', '#0F2524', '#0A1B1B'],
  go:       ['#4F7D5C', '#41694C', '#3A5F45'],
  steel:    ['#4F7672', '#2D4E4B', '#1A3533'],
};

/** 16 × 6 texture: rows 0-2 day tones, rows 3-5 night tones. sRGB bytes, read raw. */
export function makeInkTexture() {
  const names = Object.keys(INK) as InkName[];
  const data = new Uint8Array(16 * 6 * 4);
  const put = (x: number, y: number, hex: string) => {
    const n = parseInt(hex.slice(1, 7), 16), i = (y * 16 + x) * 4;
    data[i] = n >> 16; data[i + 1] = (n >> 8) & 255; data[i + 2] = n & 255; data[i + 3] = 255;
  };
  for (const k of names) for (let t = 0; t < 3; t++) {
    put(INK[k], t, DAY[k][t]!); put(INK[k], t + 3, NIGHT[k][t]!);
  }
  const tex = new THREE.DataTexture(data, 16, 6, THREE.RGBAFormat);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false; tex.colorSpace = THREE.NoColorSpace; tex.needsUpdate = true;
  return tex;
}
