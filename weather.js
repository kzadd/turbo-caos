// Suciedad y desgaste procedurales: se inyectan en cualquier MeshStandardMaterial sin UV ni texturas.
// mode 'car'  → usa el atributo aCar (posición en espacio del auto: la mugre no "nada" al moverse)
// mode 'local'→ posición local del objeto (props que se mueven)
// mode 'world'→ posición en mundo (pista, muros, terreno)
import * as THREE from 'three';

const MODES = { world: 0, local: 1, car: 2 };
const NOISE = /* glsl */`
varying vec3 vGP;
uniform float uDirt; uniform float uWear; uniform float uLow; uniform float uScale; uniform vec3 uDirtCol;
float gHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float gNoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(gHash(i), gHash(i + vec3(1,0,0)), f.x), mix(gHash(i + vec3(0,1,0)), gHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(gHash(i + vec3(0,0,1)), gHash(i + vec3(1,0,1)), f.x), mix(gHash(i + vec3(0,1,1)), gHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
`;

// shortcut: cada material recibe sus propios uniforms; si se clona después, hay que volver a llamar a grime()
export function grime(mat, { mode = 'world', dirt = 0.5, wear = 0.3, low = 0, scale = 1, color = '#6b5a44' } = {}) {
  if (!mat || !mat.isMeshStandardMaterial || mat.userData.grime) return mat;
  const u = { uDirt: { value: dirt }, uWear: { value: wear }, uLow: { value: low }, uScale: { value: scale }, uDirtCol: { value: new THREE.Color(color) } };
  mat.userData.grime = u;
  mat.defines = { ...(mat.defines || {}), GRIME_MODE: MODES[mode] };
  mat.customProgramCacheKey = () => `grime${MODES[mode]}`;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vGP;\n#if GRIME_MODE == 2\nattribute vec3 aCar;\n#endif`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
#if GRIME_MODE == 2
  vGP = aCar;
#elif GRIME_MODE == 1
  vGP = position;
#else
  vec4 gw = vec4(position, 1.0);
  #ifdef USE_INSTANCING
  gw = instanceMatrix * gw;
  #endif
  vGP = (modelMatrix * gw).xyz;
#endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE}\nfloat gD; float gN2; float gN3;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
  vec3 gp = vGP * uScale;
  float gN1 = gNoise(gp * 1.7); gN2 = gNoise(gp * 6.0 + 3.1); gN3 = gNoise(gp * 21.0 + 7.7);
  float gPatch = gN1 * 0.6 + gN2 * 0.3 + gN3 * 0.1;
  float gLowK = uLow > 0.0 ? 1.0 - smoothstep(uLow * 0.2, uLow, vGP.y) : 0.0;   // barro abajo: bajos, aletas, base de muros
  gD = clamp(gLowK * 0.85 + (gPatch - 0.52) * 1.6, 0.0, 1.0) * uDirt;
  diffuseColor.rgb = mix(diffuseColor.rgb, uDirtCol * (0.75 + gN3 * 0.4), gD * 0.8);
  diffuseColor.rgb *= 1.0 + (gN3 - 0.5) * uWear * 0.3 + (gN2 - 0.5) * uWear * 0.15;   // tono irregular: pintura vieja, sol
`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = clamp(roughnessFactor + gD * 0.45 + (gN2 - 0.5) * uWear * 0.25, 0.04, 1.0);`);
  };
  mat.needsUpdate = true;
  return mat;
}

// Atributo aCar: posición de cada vértice relativa a la raíz del auto (se calcula una vez por modelo)
export function bakeCarSpace(root) {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert(); const m = new THREE.Matrix4(); const v = new THREE.Vector3();
  root.traverse((o) => {
    if (!o.isMesh || o.geometry.attributes.aCar) return;
    m.multiplyMatrices(inv, o.matrixWorld);
    const p = o.geometry.attributes.position; const out = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i += 1) { v.fromBufferAttribute(p, i).applyMatrix4(m); out.set([v.x, v.y, v.z], i * 3); }
    o.geometry.setAttribute('aCar', new THREE.BufferAttribute(out, 3));
  });
}

// Desgaste por auto: unos salen casi nuevos, otros con barro y la pintura cansada
export function grimeCar(obj, seed) {
  const k = seed;                                   // 0 = nuevo · 1 = viejo y sucio
  obj.traverse((o) => {
    if (!o.isMesh) return;
    const mats = [].concat(o.material).map((m) => {
      if (!m.isMeshStandardMaterial || m.transparent || /Glass|Headlight|Taillight/.test(m.name)) return m;
      const c = m.clone(); c.name = m.name;
      const body = /Body|Stripe|Roof|Hood/.test(m.name);
      return grime(c, { mode: 'car', dirt: body ? 0.25 + k * 0.6 : 0.4 + k * 0.4, wear: body ? 0.15 + k * 0.7 : 0.5, low: 0.8, scale: 1.4, color: '#7d6a52' });
    });
    o.material = Array.isArray(o.material) ? mats : mats[0];
  });
}
