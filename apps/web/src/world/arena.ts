import * as THREE from 'three';
import { INK } from './inks';
import { Quads } from './geom';
import { posterMaterial } from './poster';
import { FOCUS, LOWER, UPPER, LOWER_SPAN, UPPER_SPAN, AISLES, STAGE } from './layout';

const at = (R: number, a: number, y: number) => [FOCUS.x + R * Math.sin(a), y, FOCUS.z + R * Math.cos(a)];

function tier(q: Quads, t: typeof LOWER, span: number, skirt: number, seg: number, open = false) {
  const da = (span * 2) / seg;
  for (let r = 0; r < t.rows; r++) {
    const R = t.r0 + r * t.tread, y = t.base + r * t.rise, prev = r ? y - t.rise : skirt;
    for (let s = 0; s < seg; s++) {
      const a = -span + s * da, b = a + da;
      q.quad(at(R, a, y), at(R, b, y), at(R, b, prev), at(R, a, prev), r ? INK.concrete : INK.paper);      // riser
      q.quad(at(R, a, y), at(R + t.tread, a, y), at(R + t.tread, b, y), at(R, b, y), INK.concrete);         // tread
    }
    for (const s of [-1, 1]) {                                                                               // end walls
      const e = s * span, lo = open ? Math.min(skirt + r * 0.35, y - 0.6) : 0, P = [at(R, e, lo), at(R + t.tread, e, lo), at(R + t.tread, e, y), at(R, e, y)];
      if (s > 0) q.quad(P[0]!, P[3]!, P[2]!, P[1]!, INK.paper); else q.quad(P[0]!, P[1]!, P[2]!, P[3]!, INK.paper);
    }
  }
  const R = t.r0 + t.rows * t.tread, last = t.base + (t.rows - 1) * t.rise, top = last + 1.05, foot = open ? last - 0.7 : 0;
  for (let s = 0; s < seg; s++) {                                                                            // rear parapet
    const a = -span + s * da, b = a + da;
    q.quad(at(R, b, foot), at(R, a, foot), at(R, a, top), at(R, b, top), INK.concrete);
    q.quad(at(R, a, foot), at(R, b, foot), at(R, b, top), at(R, a, top), INK.paper);
    q.quad(at(R, a, top), at(R + 0.25, a, top), at(R + 0.25, b, top), at(R, b, top), INK.paper);
    if (open) q.quad(at(t.r0, b, skirt), at(t.r0, a, skirt), at(R, a, foot), at(R, b, foot), INK.steel);     // underside
  }
  if (open) for (let s = 0; s <= seg; s += 4) {                                                              // raker frames
    const a = -span + s * da, w = 0.16, c = (r: number, y: number, k: number) => { const p = at(r, a, y); return [p[0]! + Math.cos(a) * w * k, p[1]!, p[2]! - Math.sin(a) * w * k]; };
    const o = [[t.r0 + 1.4, 0], [R - 0.2, 0], [R - 0.2, foot], [t.r0 + 1.4, skirt + 0.55]] as const;
    q.quad(c(o[0][0], o[0][1], 1), c(o[1][0], o[1][1], 1), c(o[2][0], o[2][1], 1), c(o[3][0], o[3][1], 1), INK.paper);
    q.quad(c(o[1][0], o[1][1], -1), c(o[0][0], o[0][1], -1), c(o[3][0], o[3][1], -1), c(o[2][0], o[2][1], -1), INK.paper);
    q.quad(c(o[1][0], o[1][1], -1), c(o[2][0], o[2][1], -1), c(o[2][0], o[2][1], 1), c(o[1][0], o[1][1], 1), INK.paper);
  }
}

function aisles(q: Quads) {
  const cut: [typeof LOWER, number[]][] = [[LOWER, AISLES.lower], [UPPER, AISLES.upper]];
  for (const [t, angles] of cut) for (const a of angles) for (let r = 0; r < t.rows; r++) for (const h of [0, 1]) {
    const R = t.r0 + r * t.tread + h * 0.5, y = t.base + r * t.rise + h * t.rise * 0.5 + 0.015, w = 0.42 / R;
    q.quad(at(R, a - w, y), at(R + 0.5, a - w, y), at(R + 0.5, a + w, y), at(R, a + w, y), INK.paper);
    if (h) q.quad(at(R, a - w, y), at(R, a + w, y), at(R, a + w, y - 0.4), at(R, a - w, y - 0.4), INK.paper);
  }
}

function truss(q: Quads, a: THREE.Vector3, b: THREE.Vector3, w: number, ink: number) {
  const d = b.clone().sub(a), L = d.length(), n = Math.max(2, Math.round(L / (w * 1.5)));
  d.normalize();
  const side = new THREE.Vector3().crossVectors(d, Math.abs(d.y) > 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(w / 2);
  const up = new THREE.Vector3().crossVectors(side, d).normalize().multiplyScalar(w / 2);
  const c = [[1, 1], [1, -1], [-1, -1], [-1, 1]] as const;
  const P = (t: number, k: number) => a.clone().addScaledVector(d, t).addScaledVector(side, c[k]![0]).addScaledVector(up, c[k]![1]);
  for (let k = 0; k < 4; k++) q.bar(P(0, k), P(L, k), w * 0.13, ink);
  for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) {
    const t0 = (i / n) * L, t1 = ((i + 1) / n) * L, m = (k + 1) % 4;
    q.bar(i % 2 ? P(t0, k) : P(t0, m), i % 2 ? P(t1, m) : P(t1, k), w * 0.08, ink);
  }
}

export function buildArena() {
  const g = new THREE.Group(), q = new Quads();
  // quay: the slab everything stands on
  const N = 96, RQ = 34, Y = -0.02;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2, b = ((i + 1) / N) * Math.PI * 2;
    const f = (t: number, y: number, R = RQ) => [Math.sin(t) * R * 1.12, y, Math.cos(t) * R * 0.86 + 1.5];
    q.tri([0, Y, 1.5], f(a, Y), f(b, Y), INK.quay);
    q.quad(f(a, Y), f(a, -1.6), f(b, -1.6), f(b, Y), INK.concrete);
  }
  tier(q, LOWER, LOWER_SPAN, 0, 64);
  tier(q, UPPER, UPPER_SPAN, UPPER.base - 1.9, 48, true);
  aisles(q);
  // stage deck, thrust and side wings
  const s = STAGE, z0 = s.front - s.d;
  q.box(-s.w / 2, 0, z0, s.w / 2, s.h, s.front, INK.deck);
  q.box(-2.2, 0, s.front, 2.2, s.h, s.front + 2.0, INK.deck);
  // roof: four towers and a lattice ring
  const T = 13.2, X = s.w / 2 + 0.6, zf = s.front + 0.5, zb = z0 - 0.3;
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  for (const [x, z] of [[-X, zf], [X, zf], [-X, zb], [X, zb]] as const) truss(q, V(x, 0, z), V(x, T, z), 0.75, INK.steel);
  truss(q, V(-X, T, zf), V(X, T, zf), 0.75, INK.steel); truss(q, V(-X, T, zb), V(X, T, zb), 0.75, INK.steel);
  truss(q, V(-X, T, zf), V(-X, T, zb), 0.75, INK.steel); truss(q, V(X, T, zf), V(X, T, zb), 0.75, INK.steel);
  // speaker hangs
  for (const side of [-1, 1]) for (let i = 0; i < 8; i++) {
    const y = T - 1.3 - i * 0.62, dz = -0.02 * i * i;
    q.box(side * (X - 1.9) - 0.75, y - 0.56, zf - 0.4 + dz, side * (X - 1.9) + 0.75, y, zf + 0.5 + dz, INK.deck);
  }
  const mesh = new THREE.Mesh(q.build(), posterMaterial());
  mesh.castShadow = mesh.receiveShadow = true;
  g.add(mesh);
  return { group: g, wall: { w: s.w - 3.2, h: 7.6, y: s.h + 0.9, z: z0 + 0.7 }, tower: { x: X, y: T, z: zf } };
}
