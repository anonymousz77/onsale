import * as THREE from 'three';
import { shared } from './poster';

/** The queue page's cloth: flag Q, hung from a pipe across the whole window like a kabuki drop. */
export class QFlag {
  scene = new THREE.Scene(); cam = new THREE.OrthographicCamera(0, 1, 1, 0, -10, 10);
  u = { uTop: { value: 0.2 }, uDrop: { value: 0 }, uAspect: { value: 1.6 }, uTime: shared.uTime };
  constructor() {
    const g = new THREE.PlaneGeometry(1, 1, 120, 70);
    const m = new THREE.ShaderMaterial({
      uniforms: this.u, side: THREE.DoubleSide, transparent: true,
      vertexShader: /* glsl */ `
        uniform float uTop, uDrop, uAspect, uTime; varying vec2 vP; varying vec3 vN;
        float fold(vec2 p){
          float hang = smoothstep(0.0, 0.5, p.y), x = p.x * uAspect;
          float pleat = abs(sin(p.x * 3.14159 * 8.0));                               // gathers from the eight hooks
          return 0.034 * sin(x * 9.0 + 0.8 * sin(p.y * 3.0 + uTime * 0.6) - uTime * 0.9) * (0.25 + hang)
               + 0.022 * sin(x * 15.0 - p.y * 4.0 + uTime * 1.3) * hang
               + 0.034 * sin(p.y * 5.0 - uTime * 0.8 + x * 2.0) * hang
               + 0.024 * (1.0 - pleat) * (1.0 - pleat) * exp(-p.y * 4.0);
        }
        void main(){
          vec2 p = vec2(uv.x, 1.0 - uv.y); float e = 0.004;
          float f = fold(p), fx = fold(p + vec2(e, 0.0)), fy = fold(p + vec2(0.0, e));
          // each hook lets go a moment after its neighbour, middle first
          float t = max(0.0, uDrop * 1.7 - abs(p.x - 0.5) * 1.2), fall = 1.9 * t * t;
          float sag = 0.010 * abs(sin(p.x * 3.14159 * 8.0)) * (1.0 - smoothstep(0.0, 0.25, p.y));
          vN = normalize(vec3(-(fx - f) / (e * uAspect), (fy - f) / e, 1.0)); vP = p;
          gl_Position = projectionMatrix * vec4(p.x * 1.02 - 0.01, 1.0 - uTop - sag - fall - p.y * 1.12 + f * 0.25 * p.y, 0.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uAspect; varying vec2 vP; varying vec3 vN;
        void main(){
          float l = dot(normalize(vN), normalize(vec3(-0.55, 0.35, 0.76))), w = fwidth(l);
          vec3 c = mix(vec3(0.780, 0.604, 0.294), vec3(0.816, 0.651, 0.353), smoothstep(0.42 - w, 0.42 + w, l));
          c = mix(c, vec3(0.851, 0.702, 0.416), smoothstep(0.60 - w, 0.60 + w, l));
          float hem = 1.0 - smoothstep(0.026, 0.0275, vP.y);                          // white canvas heading tape
          c = mix(c, mix(vec3(0.886, 0.894, 0.867), vec3(0.988, 0.980, 0.961), smoothstep(0.42 - w, 0.42 + w, l)), hem);
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    const mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; this.scene.add(mesh);
  }
  resize(aspect: number) { this.u.uAspect.value = aspect; }
  /** cover: how much of the window the cloth hides, 0..1 */
  setCover(cover: number) { this.u.uTop.value = 1 - cover; }
}
