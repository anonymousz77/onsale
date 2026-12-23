import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { INK } from './inks';
import { paint, posterMaterial } from './poster';
import { buildSeats, type Seat } from './layout';
import { clothMaterial } from './bunting';
import { cellOf } from './flags';

export type SeatState = 'available' | 'theirs' | 'sold' | 'selected' | 'held';
const tierInk = { floor: INK.floor, lower: INK.lower, upper: INK.upper } as const;
const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
  const b = new THREE.BoxGeometry(w, h, d); b.translate(x, y, z); return b;
};
/** One spectator, about 1.3 m when seated. Torso takes the instance ink, head stays ink. */
export function personGeometry(standing = false) {
  const lift = standing ? 0.52 : 0;
  const torso = new THREE.CylinderGeometry(0.19, 0.27, 0.62, 8, 1); torso.translate(0, 0.72 + lift, 0);
  const head = new THREE.IcosahedronGeometry(0.185, 1); head.translate(0, 1.2 + lift, 0);
  const flat = (g: THREE.BufferGeometry) => (g.index ? g.toNonIndexed() : g);
  const parts = [paint(flat(torso), -1), paint(flat(head), INK.sold)];
  if (standing) parts.push(paint(box(0.3, 0.95, 0.24, 0, 0.47, 0).toNonIndexed(), INK.sold));
  else parts.push(paint(box(0.36, 0.2, 0.5, 0, 0.5, -0.24).toNonIndexed(), INK.sold));
  parts.forEach((p) => { p.computeVertexNormals(); p.deleteAttribute('uv'); });
  return mergeGeometries(parts)!;
}

export class Seats {
  group = new THREE.Group();
  seats: Seat[] = buildSeats();
  states: SeatState[] = this.seats.map(() => 'available');
  private n = this.seats.length;
  private shell: THREE.InstancedMesh; private pan: THREE.InstancedMesh; private people: THREE.InstancedMesh;
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private p = new THREE.Vector3(); private s = new THREE.Vector3(1, 1, 1);
  private Y = new THREE.Vector3(0, 1, 0);
  constructor() {
    const mk = (g: THREE.BufferGeometry) => {
      g.setAttribute('iInk', new THREE.InstancedBufferAttribute(new Float32Array(this.n), 1).setUsage(THREE.DynamicDrawUsage));
      const im = new THREE.InstancedMesh(g, posterMaterial(), this.n);
      im.castShadow = im.receiveShadow = true; im.frustumCulled = false; this.group.add(im); return im;
    };
    const shell = mergeGeometries([paint(box(0.6, 0.62, 0.1, 0, 0.78, 0.26), -1), paint(box(0.12, 0.46, 0.34, 0, 0.23, 0.08), INK.steel)])!;
    this.shell = mk(shell);
    const pan = paint(box(0.56, 0.1, 0.5, 0, 0, -0.25), -1); this.pan = mk(pan);
    this.people = mk(personGeometry());
    this.seats.forEach((_, i) => this.write(i)); this.flush();
  }
  dirty = false;
  private only: Set<number> | null = null;
  /** Fade every seat outside this set to bare concrete and empty it. null shows the whole house again. */
  spotlight(set: Set<number> | null) { this.only = set; this.seats.forEach((_, i) => this.write(i)); this.dirty = true; }
  private pop = new Map<number, number>();                              // seats whose new owner is still sitting down
  set(i: number, st: SeatState, animate = false, spread = 0) {
    if (this.states[i] === st) return;
    if (animate && st === 'sold') this.pop.set(i, (-Math.random() * spread) / 0.22); else this.pop.delete(i);
    this.states[i] = st; this.write(i); this.dirty = true;
  }
  /** Advances the sit-down animation (220 ms). Returns true while anybody is moving. */
  animate(dt: number) {
    for (const [i, t] of this.pop) { const n = t + dt / 0.22; if (n >= 1) this.pop.delete(i); else this.pop.set(i, n); this.write(i); this.dirty = true; }
    if (this.rise < 1) { this.rise = Math.min(1, this.rise + dt / 0.34); this.dirty = true; }
    return this.pop.size > 0 || this.rise < 1;
  }
  flush() { this.placeMarks(); for (const im of [this.shell, this.pan, this.people]) { im.instanceMatrix.needsUpdate = true; (im.geometry.getAttribute('iInk') as THREE.BufferAttribute).needsUpdate = true; } this.dirty = false; }
  private write(i: number) {
    const s = this.seats[i]!, st = this.states[i]!, mine = st === 'selected' || st === 'held', faded = !!this.only && !mine && !this.only.has(i), sold = st === 'sold' && !faded;
    const ink = mine ? INK.you : faded ? INK.concrete : st === 'theirs' ? INK.cloth : sold ? INK.steel : tierInk[s.tier];
    this.q.setFromAxisAngle(this.Y, s.rot);
    this.p.set(s.x, s.y, s.z); this.s.setScalar(1);
    this.shell.setMatrixAt(i, this.m.compose(this.p, this.q, this.s));
    (this.shell.geometry.getAttribute('iInk') as THREE.BufferAttribute).setX(i, ink);
    // the seat pan tips up when somebody else is holding the seat
    const tip = st === 'theirs' && !faded ? 1.35 : 0;
    const off = new THREE.Vector3(0, 0.5, 0.2).applyQuaternion(this.q).add(this.p);
    const qt = this.q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), tip));
    this.pan.setMatrixAt(i, this.m.compose(off, qt, this.s));
    (this.pan.geometry.getAttribute('iInk') as THREE.BufferAttribute).setX(i, ink);
    const t = Math.max(0, this.pop.get(i) ?? 1), grow = 1 - (1 - t) ** 3;               // ease-out, no bounce
    this.s.setScalar(sold ? (0.92 + ((i * 37) % 17) / 100) * Math.max(0.0001, grow) : 0.0001);
    this.people.setMatrixAt(i, this.m.compose(this.p, this.q, this.s));
    const h = (i * 7919) % 100;
    (this.people.geometry.getAttribute('iInk') as THREE.BufferAttribute).setX(i, h < 72 ? INK.sold : h < 88 ? INK.shirtA : INK.shirtB);
  }
  /** A yellow flag on a pole for each seat the server is holding for you, so "held" is a shape and not only a colour. */
  addMarks() {
    const pole = paint(box(0.06, 2.2, 0.06, 0.34, 1.1, 0.3), INK.deck), cloth = new THREE.PlaneGeometry(1.333, 1, 14, 9); cloth.translate(0.667, -0.5, 0);
    cloth.setAttribute('iCell', new THREE.InstancedBufferAttribute(new Float32Array(8).fill(cellOf('Q')), 1));
    cloth.setAttribute('iPhase', new THREE.InstancedBufferAttribute(new Float32Array(8).map((_, i) => i * 1.3), 1));
    pole.setAttribute('iInk', new THREE.InstancedBufferAttribute(new Float32Array(8), 1));
    this.marks = [new THREE.InstancedMesh(pole, posterMaterial(), 8), new THREE.InstancedMesh(cloth, clothMaterial(), 8)];
    this.marks.forEach((k) => { k.count = 0; k.frustumCulled = false; this.group.add(k); });
  }
  private marks: THREE.InstancedMesh[] = []; private rise = 1;
  private placeMarks() {
    const [pole, cloth] = this.marks; if (!pole || !cloth) return; let k = 0;
    this.states.forEach((st, i) => {
      if (st !== 'held' || k >= 8) return; const s = this.seats[i]!, up = 1 - (1 - this.rise) ** 3;
      this.q.setFromAxisAngle(this.Y, s.rot); this.p.set(s.x, s.y, s.z); this.s.set(1, Math.max(0.01, up), 1); pole.setMatrixAt(k, this.m.compose(this.p, this.q, this.s));
      const top = new THREE.Vector3(0.34, 0.5 + 1.67 * up, 0.3).applyQuaternion(this.q).add(this.p); this.s.setScalar(0.52); cloth.setMatrixAt(k++, this.m.compose(top, this.q, this.s));
    });
    if (k && !pole.count) this.rise = 0;                                // a new hold: the flags go up together
    pole.count = cloth.count = k; pole.instanceMatrix.needsUpdate = cloth.instanceMatrix.needsUpdate = true;
  }
  pick(ray: THREE.Raycaster) { const h = ray.intersectObject(this.shell)[0] ?? ray.intersectObject(this.pan)[0]; return h?.instanceId ?? null; }
}
