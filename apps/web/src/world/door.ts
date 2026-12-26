import * as THREE from 'three';
import { INK } from './inks';
import { Quads } from './geom';
import { paint, posterMaterial } from './poster';
import { clothMaterial } from './bunting';
import { cellOf } from './flags';

/** The mast and barrier beside the gate. It flies one flag: the answer to a scan, or the state of a full-page message. */
export function buildDoor(gate: THREE.Vector3) {
  const g = new THREE.Group(), H = 8.6, S = 3.4, q = new Quads(), V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const mast = V(gate.x - 3.6, 0, gate.z);
  q.bar(mast, V(mast.x, H, mast.z), 0.2, INK.paper); q.bar(V(mast.x, H - 0.25, mast.z), V(mast.x + S * 1.4, H - 0.25, mast.z), 0.13, INK.paper);
  q.box(mast.x - 0.45, 0, mast.z - 0.45, mast.x + 0.45, 0.35, mast.z + 0.45, INK.concrete);
  const still = new THREE.Mesh(q.build(), posterMaterial()); still.castShadow = still.receiveShadow = true; g.add(still);
  const geo = new THREE.PlaneGeometry(1.333, 1, 28, 18); geo.translate(0.7, -0.5, 0);
  const cell = new THREE.InstancedBufferAttribute(new Float32Array([cellOf('C')]), 1);
  geo.setAttribute('iCell', cell); geo.setAttribute('iPhase', new THREE.InstancedBufferAttribute(new Float32Array([2.1]), 1));
  const mat = clothMaterial(); mat.uniforms.uNight = { value: 0 };
  const flag = new THREE.InstancedMesh(geo, mat, 1); flag.frustumCulled = false; flag.visible = false; g.add(flag);
  const arm = new THREE.Mesh(paint(new THREE.BoxGeometry(2.0, 0.12, 0.12).translate(1.0, 0, 0), INK.stop), posterMaterial());
  arm.position.set(gate.x - 1.0, 1.05, gate.z); g.add(arm);
  const m = new THREE.Matrix4(); let h = 0, goal = 0, open = 0, openGoal = 0;
  const put = () => { flag.visible = h > 0.01; flag.setMatrixAt(0, m.compose(V(mast.x + 0.1, 0.9 + (H - 1.25) * h, mast.z + 0.05), new THREE.Quaternion(), V(S, S, S))); flag.instanceMatrix.needsUpdate = true; arm.rotation.y = -open * 1.45; };
  put();
  return {
    group: g,
    /** Raise any flag (null lowers it). C, "yes", is the only one that also swings the barrier open. */
    raise(ch: string | null, now = false) { if (ch) { cell.setX(0, cellOf(ch)); cell.needsUpdate = true; } goal = ch ? 1 : 0; openGoal = ch === 'C' ? 1 : 0; if (now) { h = goal; open = openGoal; put(); } },
    animate(dt: number) { if (Math.abs(h - goal) < 0.002 && Math.abs(open - openGoal) < 0.002) return false; const k = 1 - Math.exp(-dt * 6); h += (goal - h) * k; open += (openGoal - open) * k; put(); return true; },
  };
}
