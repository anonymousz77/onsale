import * as THREE from 'three';
import { CELLS, cellOf, flagSheets } from './flags';
import { shared, posterMaterial } from './poster';
import { Quads } from './geom';
import { INK } from './inks';

const GRID = `#define COLS ${CELLS.cols.toFixed(1)}\n#define ROWS ${CELLS.rows.toFixed(1)}\n`;
const VERT = GRID + /* glsl */ `
attribute float iCell; attribute float iPhase;
uniform float uTime; uniform float uWind;
varying vec2 vUv; varying vec3 vN; varying float vX;
// how far the cloth bellies out at (u across, v down) - pinned along the top edge
float belly(vec2 p){
  float t = uTime * 1.7 + iPhase, k = pow(p.y, 1.25) * uWind;
  return k * (0.26 * sin(p.x * 5.2 - t * 1.6) + 0.12 * sin(p.x * 9.7 + p.y * 3.1 - t * 2.5) + 0.20 * sin(t * 0.7 + p.y * 2.0));
}
void main(){
  vec2 p = vec2(uv.x, 1.0 - uv.y); float e = 0.02;
  float b = belly(p), bx = belly(p + vec2(e, 0.0)), by = belly(p + vec2(0.0, e));
  vec3 q = position; q.z += b; q.y += 0.10 * b * b; q.x += 0.05 * p.y * uWind * sin(uTime * 1.3 + iPhase);
  vec3 n = normalize(vec3(-(bx - b) / (e * 1.32), (by - b) / e, 1.0));
  mat4 m = modelMatrix * instanceMatrix;
  vN = normalize(mat3(m) * n);
  vec2 grid = vec2(COLS, ROWS), cell = vec2(mod(iCell, COLS), floor(iCell / COLS + 0.001));
  vUv = (cell + clamp(p, 0.006, 0.994)) / grid;
  vec4 w = m * vec4(q, 1.0); vX = w.x;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const FRAG = /* glsl */ `
uniform sampler2D uLit; uniform sampler2D uShade; uniform float uNight; uniform vec3 uSun;
varying vec2 vUv; varying vec3 vN; varying float vX;
void main(){
  vec4 lit = texture2D(uLit, vUv), shade = texture2D(uShade, vUv);
  if (lit.a < 0.5) discard;
  float l = abs(dot(normalize(vN), uSun)), w = fwidth(l);
  vec3 c = mix(shade.rgb, lit.rgb, smoothstep(0.50 - w, 0.50 + w, l));
  float n = step(0.5, uNight * 5.0 - floor(clamp((vX + 36.0) / 14.4, 0.0, 4.99)));
  gl_FragColor = vec4(mix(c, c * vec3(0.76, 0.86, 0.84), n * 0.55), 1.0);
}`;

export function clothMaterial() {
  const { lit, shade } = flagSheets();
  return new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide,
    uniforms: {
      uLit: { value: lit }, uShade: { value: shade }, uTime: shared.uTime, uWind: shared.uWind,
      uNight: shared.uNight, uSun: { value: new THREE.Vector3(0.35, 0.42, 0.84).normalize() },
    },
  });
}

/** Flags hung along sagging halyards. Each line is one word. */
export function buildBunting(lines: { word: string; from: THREE.Vector3; to: THREE.Vector3; sag: number; size: number }[]) {
  const g = new THREE.Group(), n = lines.reduce((s, l) => s + l.word.length, 0);
  const geo = new THREE.PlaneGeometry(1.333, 1, 18, 12); geo.translate(0, -0.5, 0);
  const mesh = new THREE.InstancedMesh(geo, clothMaterial(), n);
  const cell = new Float32Array(n), phase = new Float32Array(n), rope = new Quads(), m = new THREE.Matrix4();
  let i = 0;
  for (const L of lines) {
    const P = (t: number) => L.from.clone().lerp(L.to, t).add(new THREE.Vector3(0, -L.sag * 4 * t * (1 - t), 0));
    for (let s = 0; s < 40; s++) rope.bar(P(s / 40), P((s + 1) / 40), 0.09, INK.deck);
    const len = L.from.distanceTo(L.to), gap = L.size * 1.333 * 1.14, start = 0.5 - ((L.word.length - 1) * gap) / 2 / len;
    [...L.word].forEach((ch, k) => {
      const t = start + (k * gap) / len, p = P(t), d = P(t + 0.01).sub(P(t - 0.01));
      const roll = Math.atan2(d.y, Math.hypot(d.x, d.z)), yaw = Math.atan2(-d.z, d.x);
      m.compose(p, new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, roll, 'YXZ')), new THREE.Vector3(L.size, L.size, L.size));
      mesh.setMatrixAt(i, m); cell[i] = cellOf(ch); phase[i] = i * 1.7; i++;
    });
  }
  geo.setAttribute('iCell', new THREE.InstancedBufferAttribute(cell, 1));
  geo.setAttribute('iPhase', new THREE.InstancedBufferAttribute(phase, 1));
  mesh.frustumCulled = false;
  g.add(mesh, new THREE.Mesh(rope.build(), posterMaterial()));
  return g;
}
