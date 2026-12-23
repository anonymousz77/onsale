import * as THREE from 'three';

/** Every colour in the 3D world is one of these inks, in three flat tones. */
export const INK = {
  paper: 0, concrete: 1, quay: 2, floor: 3, lower: 4, upper: 5, you: 6, stop: 7,
  sold: 8, cloth: 9, sea: 10, deck: 11, shirtA: 12, shirtB: 13, go: 14, steel: 15,
} as const;
export type InkName = keyof typeof INK;

type Tones = [lit: string, mid: string, deep: string];
const DAY: Record<InkName, Tones> = {
  paper:    ['#FFFFFF', '#DCECF5', '#A8CADF'],
  concrete: ['#F3F9FC', '#CFE4EF', '#93BBD3'],
  quay:     ['#E3F1F8', '#C3DDEA', '#8FB8D0'],
  floor:    ['#0A4DA8', '#083C85', '#052A60'],
  lower:    ['#2E7DD1', '#2263AC', '#164882'],
  upper:    ['#74B4E8', '#5594CB', '#3872A6'],
  you:      ['#FFC91F', '#F5A614', '#CC7C08'],
  stop:     ['#DB2C18', '#B02210', '#82170B'],
  sold:     ['#1B2F66', '#122250', '#0B1B3B'],
  cloth:    ['#FFFFFF', '#D6E7F2', '#A9C5DA'],
  sea:      ['#BFE3F4', '#A9D6EC', '#8DC5E1'],
  deck:     ['#16285A', '#0F1D45', '#0B1B3B'],
  shirtA:   ['#DB2C18', '#B02210', '#82170B'],
  shirtB:   ['#F3F9FC', '#CFE4EF', '#93BBD3'],
  go:       ['#0E8553', '#0A6B42', '#0A5F3C'],
  steel:    ['#5E7FA8', '#40608A', '#26426A'],
};
const NIGHT: Record<InkName, Tones> = {
  paper:    ['#5C7FC4', '#2C4A92', '#162961'],
  concrete: ['#36549E', '#1E3576', '#12235A'],
  quay:     ['#1D3473', '#152860', '#0E1D4A'],
  floor:    ['#2B62C4', '#173F8C', '#0F2A63'],
  lower:    ['#3E7FD8', '#22539E', '#15336C'],
  upper:    ['#6FA6E6', '#3A69B0', '#203F78'],
  you:      ['#FFC91F', '#F5A614', '#CC7C08'],
  stop:     ['#DB2C18', '#B02210', '#82170B'],
  sold:     ['#0E1C48', '#0A163A', '#071030'],
  cloth:    ['#C9D8F2', '#7F9BD0', '#42609F'],
  sea:      ['#0C1D4C', '#0A1941', '#081436'],
  deck:     ['#0A1538', '#08112E', '#060D24'],
  shirtA:   ['#0E1C48', '#0A163A', '#071030'],
  shirtB:   ['#13245A', '#0C1A45', '#081236'],
  go:       ['#0E8553', '#0A6B42', '#0A5F3C'],
  steel:    ['#4A68A6', '#263F7C', '#15275A'],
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
