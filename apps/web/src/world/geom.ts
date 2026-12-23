import * as THREE from 'three';

/** Tiny mesh builder: flat quads with an ink index, merged into one draw call. */
export class Quads {
  p: number[] = []; n: number[] = []; k: number[] = []; i: number[] = [];
  quad(a: number[], b: number[], c: number[], d: number[], ink: number) {
    const ux = b[0]! - a[0]!, uy = b[1]! - a[1]!, uz = b[2]! - a[2]!;
    const vx = d[0]! - a[0]!, vy = d[1]! - a[1]!, vz = d[2]! - a[2]!;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    const s = this.p.length / 3;
    for (const q of [a, b, c, d]) { this.p.push(q[0]!, q[1]!, q[2]!); this.n.push(nx, ny, nz); this.k.push(ink); }
    this.i.push(s, s + 1, s + 2, s, s + 2, s + 3);
  }
  tri(a: number[], b: number[], c: number[], ink: number) {
    this.quad(a, b, c, c, ink); // same normal as the first corner, second triangle collapses
    const n = this.n.length; const ux = b[0]! - a[0]!, uy = b[1]! - a[1]!, uz = b[2]! - a[2]!, vx = c[0]! - a[0]!, vy = c[1]! - a[1]!, vz = c[2]! - a[2]!;
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z) || 1;
    for (let k = 0; k < 4; k++) { this.n[n - 12 + k * 3] = x / l; this.n[n - 11 + k * 3] = y / l; this.n[n - 10 + k * 3] = z / l; }
  }
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, ink: number) {
    const A = [x0, y0, z1], B = [x1, y0, z1], C = [x1, y1, z1], D = [x0, y1, z1];
    const E = [x0, y0, z0], F = [x1, y0, z0], G = [x1, y1, z0], H = [x0, y1, z0];
    this.quad(A, B, C, D, ink); this.quad(F, E, H, G, ink); this.quad(D, C, G, H, ink);
    this.quad(E, F, B, A, ink); this.quad(B, F, G, C, ink); this.quad(E, A, D, H, ink);
  }
  /** A straight bar between two points (square section). */
  bar(a: THREE.Vector3, b: THREE.Vector3, t: number, ink: number) {
    const d = b.clone().sub(a).normalize();
    const up = Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const s = new THREE.Vector3().crossVectors(d, up).normalize().multiplyScalar(t / 2);
    const u = new THREE.Vector3().crossVectors(s, d).normalize().multiplyScalar(t / 2);
    const c = (p: THREE.Vector3, i: number, j: number) => p.clone().addScaledVector(s, i).addScaledVector(u, j).toArray();
    const P = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
    for (let q = 0; q < 4; q++) {
      const m = P[q]!, n = P[(q + 1) % 4]!;
      this.quad(c(a, m[0], m[1]), c(b, m[0], m[1]), c(b, n[0], n[1]), c(a, n[0], n[1]), ink);
    }
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('aInk', new THREE.Float32BufferAttribute(this.k, 1));
    g.setIndex(this.i); g.computeBoundingSphere();
    return g;
  }
}
