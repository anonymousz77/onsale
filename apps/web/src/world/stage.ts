import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { INK } from './inks';
import { Quads } from './geom';
import { paint, posterMaterial } from './poster';
import { STAGE } from './layout';
import { personGeometry } from './seats';
import { clothMaterial } from './bunting';
import { cellOf } from './flags';

/** Backdrop cloth plus a four-piece band, all in flat ink. */
export function buildStage(flag = 'P') {
  const g = new THREE.Group(), s = STAGE, back = s.front - s.d + 0.7;
  const geo = new THREE.PlaneGeometry(1.333, 1, 48, 24); geo.translate(0, -0.5, 0);
  const cell = new THREE.InstancedBufferAttribute(new Float32Array([cellOf(flag)]), 1);
  geo.setAttribute('iCell', cell);
  geo.setAttribute('iPhase', new THREE.InstancedBufferAttribute(new Float32Array([0.4]), 1));
  const mat = clothMaterial(); mat.uniforms.uWind = { value: 0.12 };
  const drop = new THREE.InstancedMesh(geo, mat, 1); drop.frustumCulled = false;
  drop.setMatrixAt(0, new THREE.Matrix4().compose(new THREE.Vector3(0, s.h + 9.6, back), new THREE.Quaternion(), new THREE.Vector3(13.4, 9.0, 9)));
  g.add(drop);

  const q = new Quads(), y = s.h;
  q.box(-3.0, y, back + 1.0, 3.0, y + 0.9, back + 4.0, INK.steel);           // drum riser
  for (const x of [-7.6, -4.6, 4.6, 7.6]) { q.box(x - 0.75, y, back + 1.4, x + 0.75, y + 1.5, back + 2.3, INK.deck); q.box(x - 0.6, y + 1.5, back + 1.5, x + 0.6, y + 2.1, back + 2.2, INK.steel); } // backline
  for (const x of [-5.2, 0, 5.2]) q.box(x - 0.55, y, s.front - 0.9, x + 0.55, y + 0.34, s.front - 0.3, INK.steel);           // wedges
  const V = (x: number, yy: number, z: number) => new THREE.Vector3(x, yy, z);
  for (const [x, z] of [[0, s.front - 1.5], [-5.2, s.front - 2.0], [5.2, s.front - 2.0]] as const) q.bar(V(x, y, z), V(x, y + 1.75, z + 0.12), 0.07, INK.paper);
  const parts: THREE.BufferGeometry[] = [];
  const drum = (r: number, h: number, x: number, yy: number, z: number, tilt = 0, ink: number = INK.paper) => {
    const c = new THREE.CylinderGeometry(r, r, h, 18).toNonIndexed(); c.rotateX(tilt); c.translate(x, yy, z); c.computeVertexNormals(); c.deleteAttribute('uv'); parts.push(paint(c, ink));
  };
  const dz = back + 2.7, dy = y + 0.9;
  drum(0.62, 0.7, 0, dy + 0.62, dz, Math.PI / 2, INK.stop); drum(0.36, 0.34, -0.62, dy + 1.2, dz - 0.15, 0.35); drum(0.36, 0.34, 0.62, dy + 1.2, dz - 0.15, 0.35);
  drum(0.46, 0.5, 1.25, dy + 0.62, dz - 0.4); drum(0.36, 0.24, -1.15, dy + 0.9, dz - 0.2);
  drum(0.62, 0.04, -1.55, dy + 1.95, dz - 0.35, 0.22, INK.you); drum(0.68, 0.04, 1.6, dy + 2.05, dz - 0.35, 0.22, INK.you);
  const props = mergeGeometries(parts)!;
  const body = personGeometry(true), sit = personGeometry();
  const put = (src: THREE.BufferGeometry, x: number, yy: number, z: number, k: number, rot: number, ink: number) => {
    const c = src.clone(), a = c.getAttribute('aInk') as THREE.BufferAttribute;
    for (let i = 0; i < a.count; i++) if (a.getX(i) < 0) a.setX(i, ink);
    c.rotateY(rot); c.scale(k, k, k); c.translate(x, yy, z); return c;
  };
  const band = mergeGeometries([
    put(sit, 0, dy, dz - 1.0, 1.35, Math.PI, INK.stop), put(body, 0, y, s.front - 2.0, 1.4, Math.PI, INK.paper),
    put(body, -5.2, y, s.front - 2.5, 1.4, Math.PI * 0.92, INK.floor), put(body, 5.2, y, s.front - 2.5, 1.4, Math.PI * 1.08, INK.stop),
  ])!;
  const neck = new Quads();
  for (const [x, d, ink] of [[-5.2, 1, INK.you], [5.2, -1, INK.paper]] as const) {
    neck.bar(V(x - 0.35 * d, y + 1.35, s.front - 2.1), V(x + 0.45 * d, y + 1.55, s.front - 2.05), 0.42, ink);
    neck.bar(V(x + 0.3 * d, y + 1.52, s.front - 2.05), V(x + 1.5 * d, y + 1.95, s.front - 2.0), 0.11, INK.deck);
  }
  for (const m of [q.build(), props, band, neck.build()]) { const k = new THREE.Mesh(m, posterMaterial()); k.castShadow = k.receiveShadow = true; g.add(k); }
  return { group: g, setFlag(ch: string) { cell.setX(0, cellOf(ch)); cell.needsUpdate = true; } };
}
