import * as THREE from 'three';
import { INK } from './inks';
import { Quads } from './geom';
import { posterMaterial } from './poster';
import { personGeometry } from './seats';

const MAX = 300, STEP = 0.7, FLOW = 60;
/** The real queue, one figure per person waiting, folded on the quay. There is room for 300; beyond that you stand last in the drawn line. */
export class QueueLine {
  group = new THREE.Group();
  gate: THREE.Vector3;
  private mesh: THREE.InstancedMesh; private pts: THREE.Vector3[]; private n = 0; private you = -1;
  private served = 0; private from = 0; private left = 0; private time = 1; private clock = 0;
  constructor(lane = { x: 21.5, z0: -14, z1: 11, lanes: 8, gap: 1.42 }) {
    const pts: THREE.Vector3[] = [];
    // folds run along z; the front of the line is at the gate
    for (let i = 0; i < lane.lanes; i++) {
      const x = lane.x + i * lane.gap, up = i % 2 === 0;
      pts.push(new THREE.Vector3(x, 0, up ? lane.z1 : lane.z0), new THREE.Vector3(x, 0, up ? lane.z0 : lane.z1));
    }
    this.pts = pts;
    const g = personGeometry(true); g.setAttribute('iInk', new THREE.InstancedBufferAttribute(new Float32Array(MAX + FLOW), 1));
    this.mesh = new THREE.InstancedMesh(g, posterMaterial(), MAX + FLOW); this.mesh.castShadow = true; this.mesh.receiveShadow = true; this.mesh.frustumCulled = false;
    const q = new Quads();
    for (let i = 0; i < lane.lanes - 1; i++) {                         // barriers between the folds
      const x = lane.x + (i + 0.5) * lane.gap, a = i % 2 ? lane.z0 + 1.6 : lane.z0, b = i % 2 ? lane.z1 : lane.z1 - 1.6;
      for (let z = a; z <= b + 0.01; z += (b - a) / 7) q.box(x - 0.05, 0, z - 0.05, x + 0.05, 1.05, z + 0.05, INK.deck);
      q.box(x - 0.03, 0.9, a, x + 0.03, 1.0, b, INK.deck); q.box(x - 0.03, 0.45, a, x + 0.03, 0.52, b, INK.deck);
    }
    const gx = lane.x, gz = lane.z1 + 1.4; this.gate = new THREE.Vector3(gx, 0, gz);  // the gate
    q.box(gx - 1.5, 0, gz - 0.3, gx - 1.0, 3.0, gz + 0.3, INK.paper); q.box(gx + 1.0, 0, gz - 0.3, gx + 1.5, 3.0, gz + 0.3, INK.paper);
    q.box(gx - 1.5, 3.0, gz - 0.32, gx + 1.5, 4.4, gz + 0.32, INK.you);
    const m = new THREE.Mesh(q.build(), posterMaterial()); m.castShadow = m.receiveShadow = true;
    this.group.add(this.mesh, m); this.set(0);
  }
  /** Where the person at this place is standing, and which way they face. Fractions are between two places; below zero is through the gate. */
  where(place: number, out = new THREE.Vector3()) {
    let d = (place + 1) * STEP, i = 1; const P = this.pts;
    for (; i < P.length - 1; i++) { const l = P[i]!.distanceTo(P[i - 1]!); if (d <= l) break; d -= l; }
    const a = P[i - 1]!, b = P[i]!, l = b.distanceTo(a), k = Math.min(1, d / l);
    this.face = Math.atan2(a.x - b.x, a.z - b.z); return out.copy(a).lerp(b, k);
  }
  private face = 0;
  /**
   * `count` people waiting, `you` = your place (0 = next). `moved` = how many people have been let in since the last call:
   * the whole line walks that far in `seconds`, so it moves at the rate the server is really letting people in.
   */
  set(count: number, you = -1, moved = 0, seconds = 0) {
    this.n = Math.min(MAX, Math.max(0, Math.floor(count))); this.you = Math.min(you, this.n - 1); this.served += Math.max(0, moved);
    this.from = this.left = seconds > 0 ? Math.min(FLOW, Math.max(0, moved)) : 0; this.time = Math.max(0.001, seconds); this.write();
  }
  /** Your place right now, including the steps still to walk. */
  get here() { return Math.max(0, this.you) + this.left; }
  /** Your place once the line has stopped walking. */
  get goal() { return Math.max(0, this.you); }
  animate(dt: number) {
    if (this.left <= 0) return false;
    this.clock += dt; this.left = Math.max(0, this.left - (this.from / this.time) * dt); this.write(); return true;
  }
  private write() {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), s = new THREE.Vector3(), p = new THREE.Vector3(), walk = Math.min(1, this.left);
    const ink = this.mesh.geometry.getAttribute('iInk') as THREE.BufferAttribute; let k = 0;
    for (let i = -Math.min(FLOW, Math.floor(this.left) + 3); i < this.n; i++) {
      const place = i + this.left; if (place < -3 || (i < 0 && this.left <= 0)) continue;     // three steps past the front is through the gate
      this.where(place, p); const id = i + this.served, j = Math.sin(id * 12.9898) * 43758.5453, r = j - Math.floor(j);
      p.x += (r - 0.5) * 0.34; p.y = Math.abs(Math.sin(this.clock * 9 + r * 6.3)) * 0.08 * walk;
      q.setFromAxisAngle(Y, this.face); s.setScalar(0.93 + r * 0.14); this.mesh.setMatrixAt(k, m.compose(p, q, s));
      ink.setX(k++, i === this.you ? INK.you : r < 0.62 ? INK.sold : r < 0.76 ? INK.stop : r < 0.9 ? INK.cloth : INK.lower);
    }
    this.mesh.count = k; this.mesh.instanceMatrix.needsUpdate = true; ink.needsUpdate = true;
  }
}
