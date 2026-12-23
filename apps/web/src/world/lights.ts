import * as THREE from 'three';
import { shared } from './poster';

/** Follow-spots drawn the way a screenprint would: flat translucent wedges, no glow. */
function wedge(from: THREE.Vector3, to: THREE.Vector3, r0: number, r1: number, color: string, alpha: number) {
  const h = from.distanceTo(to), g = new THREE.CylinderGeometry(r0, r1, h, 28, 1, true);
  g.translate(0, -h / 2, 0);
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uC: { value: new THREE.Color().setStyle(color, THREE.LinearSRGBColorSpace) }, uA: { value: alpha }, uNight: shared.uNight },
    vertexShader: 'void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 uC; uniform float uA; uniform float uNight; void main(){ gl_FragColor = vec4(uC, uA * uNight); }',
  }));
  m.position.copy(from);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), to.clone().sub(from).normalize());
  m.renderOrder = 5; return m;
}
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export function buildBeams() {
  const g = new THREE.Group();
  const rig: [THREE.Vector3, THREE.Vector3, string][] = [
    [V(-9, 12.6, -7.2), V(-5.2, 1.5, -10), '#C9D8F2'], [V(-3, 12.6, -7.2), V(0, 1.5, -9.6), '#FFFFFF'],
    [V(9, 12.6, -7.2), V(5.2, 1.5, -10), '#C9D8F2'], [V(4, 12.6, -16.6), V(9, 0, 6), '#74B4E8'],
    [V(-4, 12.6, -16.6), V(-9, 0, 6), '#74B4E8'], [V(8.6, 12.6, -16.6), V(24, 4, 2), '#74B4E8'], [V(-8.6, 12.6, -16.6), V(-24, 4, 2), '#74B4E8'],
  ];
  for (const [a, b, c] of rig) g.add(wedge(a, b, 0.22, 1.7, c, 0.085));
  let yours: THREE.Mesh | null = null;
  return {
    group: g,
    /** Put the follow-spot on a seat (or a small group of seats). radius 0 turns it off. */
    follow(x: number, y: number, z: number, radius: number) {
      if (yours) { g.remove(yours); yours.geometry.dispose(); (yours.material as THREE.Material).dispose(); yours = null; }
      shared.uSpot.value.set(x, y, z, radius);
      if (radius > 0) { yours = wedge(V(0, 13.4, -7.1), V(x, y, z), 0.25, radius, '#FFD659', 0.36); g.add(yours); }
    },
  };
}
