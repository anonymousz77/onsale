import * as THREE from 'three';
import { makeInkTexture } from './inks';

/** Shared by every material, so one number turns the whole world from day to night. */
export const shared = {
  uInks: { value: null as THREE.DataTexture | null },
  uNight: { value: 0 },                               // 0 house lights up, 1 down
  uTime: { value: 0 },
  uWind: { value: 1 },
  uSpot: { value: new THREE.Vector4(0, 0, 0, 0) }, // xyz centre, w radius (0 = off)
  uStage: { value: new THREE.Vector3(0, 5, -12) },
};
export const initShared = () => { shared.uInks.value ??= makeInkTexture(); };

const FRAG_HEAD = /* glsl */ `
uniform sampler2D uInks; uniform float uNight; uniform vec4 uSpot; uniform vec3 uStage;
varying float vInk; varying vec3 vWPos; varying vec3 vWNor;
// the house lights go out the way they do in a real arena: five banks, left to right, each with a clunk
float bankDark(float x){ return step(0.5, uNight * 5.0 - floor(clamp((x + 36.0) / 14.4, 0.0, 4.99))); }
vec3 inkAt(int row){ return texelFetch(uInks, ivec2(int(vInk + 0.5), row), 0).rgb; }
// three flat tones with one-pixel anti-aliased edges between them
vec3 tones(vec3 a, vec3 b, vec3 c, float l, float hi, float lo){
  float w = max(fwidth(l), 1e-4);
  return mix(c, mix(b, a, smoothstep(hi - w, hi + w, l)), smoothstep(lo - w, lo + w, l));
}`;

export function posterMaterial(opts: { side?: THREE.Side; hi?: number; lo?: number } = {}) {
  initShared();
  const hi = (opts.hi ?? 0.66).toFixed(3), lo = (opts.lo ?? 0.2).toFixed(3);
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff, side: opts.side ?? THREE.FrontSide });
  m.customProgramCacheKey = () => `poster-${hi}-${lo}`;
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aInk;
        #ifdef USE_INSTANCING
          attribute float iInk;
        #endif
        varying float vInk; varying vec3 vWPos; varying vec3 vWNor;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vInk = aInk;
        vec4 wp = vec4(transformed, 1.0); vec3 wn = objectNormal;
        #ifdef USE_INSTANCING
          if (aInk < 0.0) vInk = iInk;
          wp = instanceMatrix * wp; wn = mat3(instanceMatrix) * wn;
        #endif
        vWPos = (modelMatrix * wp).xyz; vWNor = normalize(mat3(modelMatrix) * wn);`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_HEAD}`)
      .replace('#include <opaque_fragment>', `
        float day = reflectedLight.directDiffuse.r;              // N·L × shadow
        vec3 toStage = uStage - vWPos;
        float night = max(dot(normalize(vWNor), normalize(toStage)), 0.0) * smoothstep(46.0, 8.0, length(toStage));
        vec3 dayCol = tones(inkAt(0), inkAt(1), inkAt(2), day, ${hi}, ${lo});
        vec3 nightCol = tones(inkAt(3), inkAt(4), inkAt(5), night, 0.52, 0.2);
        // after dark the stage is the light source, so everything standing on it keeps its daytime inks
        float lit = step(vWPos.z, -7.5) * step(abs(vWPos.x), 11.4) * step(1.46, vWPos.y) * step(vWPos.y, 11.8);
        nightCol = mix(nightCol, tones(inkAt(0), inkAt(1), inkAt(2), dot(normalize(vWNor), vec3(0.0, 0.5, 0.866)), 0.5, 0.05), lit);
        float d = distance(vWPos.xz, uSpot.xz), e = fwidth(d);
        float spot = uSpot.w > 0.0 ? 1.0 - smoothstep(uSpot.w - e, uSpot.w + e, d) : 0.0;
        gl_FragColor = vec4(mix(dayCol, nightCol, bankDark(vWPos.x) * (1.0 - spot)), opacity);`)
      .replace('#include <tonemapping_fragment>', '')
      .replace('#include <colorspace_fragment>', '');
  };
  return m;
}

/** Paint a whole geometry with one ink; -1 means "take the ink from the instance". */
export function paint<T extends THREE.BufferGeometry>(g: T, ink: number): T {
  const n = g.getAttribute('position').count;
  g.setAttribute('aInk', new THREE.BufferAttribute(new Float32Array(n).fill(ink), 1));
  return g;
}
