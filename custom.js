// Personalización de autos: acabado, llantas, faros, neón, vinilos de capó y lateral, y número en las puertas.
// Los vinilos se proyectan sobre la carrocería (DecalGeometry) y cuelgan de su pieza: si el auto explota, salen volando con ella.
import * as THREE from 'three';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';

export const FINISHES = [['brillo', 'Brillo'], ['mate', 'Mate'], ['metal', 'Metalizado']];
export const RIMS = [['Plata', '#c9ced6'], ['Grafito', '#2a2e36'], ['Oro', '#d4a537'], ['Bronce', '#9a6a3a'], ['Rojo', '#d8322b'], ['Azul', '#39c2ff'], ['Blanco', '#f2f2f2'], ['Morado', '#b45cff']];
export const HEADS = [['Halógeno', '#fff1d0'], ['Xenón', '#bfe3ff'], ['Ámbar', '#ffc23f'], ['Violeta', '#d3a8ff']];
export const NEONS = [['Sin neón', ''], ['Azul', '#39c2ff'], ['Rosa', '#ff4fa3'], ['Verde', '#2fff8a'], ['Naranja', '#ff8a1f'], ['Morado', '#b45cff']];
export const HOODS = [['none', 'Nada'], ['llamas', 'Llamas'], ['rayo', 'Rayo'], ['estrella', 'Estrella'], ['damero', 'Damero'], ['franjas', 'Doble franja'], ['carbono', 'Carbono']];
export const SIDES = [['none', 'Nada'], ['turbo', 'TURBO'], ['caos', 'CAOS'], ['nitro', 'NITRO'], ['raya', 'Raya']];
export const VINYLS = [['Negro', '#16181d'], ['Blanco', '#f2f2f2'], ['Rojo', '#d8322b'], ['Naranja', '#ff8a1f'], ['Amarillo', '#ffd23f'], ['Verde', '#2fbf71'], ['Azul', '#39c2ff'], ['Morado', '#b45cff']];
export const LOOK_DEFAULT = { fin: 'brillo', rim: RIMS[0][1], head: HEADS[0][1], neon: '', hood: 'none', side: 'none', vin: VINYLS[0][1], num: -1 };

const HEX = /^#[0-9a-f]{6}$/i;
const inList = (list, v, i = 1) => list.some((o) => o[i] === v);
// Valida lo que llega de la red o del almacenamiento: lo desconocido vuelve al valor por defecto
export function sanitizeLook(l) {
  const o = { ...LOOK_DEFAULT };
  if (!l || typeof l !== 'object') return o;
  if (inList(FINISHES, l.fin, 0)) o.fin = l.fin;
  for (const k of ['rim', 'head', 'vin']) if (HEX.test(l[k] || '')) o[k] = l[k];
  if (l.neon === '' || HEX.test(l.neon || '')) o.neon = l.neon;
  if (inList(HOODS, l.hood, 0)) o.hood = l.hood;
  if (inList(SIDES, l.side, 0)) o.side = l.side;
  const n = Math.round(Number(l.num)); o.num = Number.isFinite(n) && n >= 0 && n <= 99 ? n : -1;
  return o;
}
export function randomLook(rnd) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  return { fin: pick(FINISHES)[0], rim: pick(RIMS)[1], head: pick(HEADS)[1], neon: rnd() < 0.3 ? pick(NEONS.slice(1))[1] : '',
    hood: rnd() < 0.6 ? pick(HOODS)[0] : 'none', side: rnd() < 0.5 ? pick(SIDES)[0] : 'none', vin: pick(VINYLS)[1], num: rnd() < 0.7 ? Math.floor(rnd() * 99) + 1 : -1 };
}

// ── Texturas de los vinilos (canvas, cacheadas por diseño y color) ──
const texCache = new Map();
function canvasTex(key, w, h, draw) {
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  texCache.set(key, t); return t;
}
const lighter = (hex, k) => `#${new THREE.Color(hex).lerp(new THREE.Color('#ffffff'), k).getHexString()}`;
// En el capó la parte de arriba de la textura mira al morro
function hoodTex(design, col) {
  return canvasTex(`h|${design}|${col}`, 256, 256, (g, w, h) => {
    if (design === 'llamas') {
      for (const [c, s] of [[col, 1], [lighter(col, 0.45), 0.62]]) {
        g.fillStyle = c; g.beginPath(); g.moveTo(0, 0);
        for (let i = 0; i <= 6; i += 1) { const x = (i / 6) * w; const len = (0.55 + ((i * 37) % 5) * 0.08) * h * s; g.quadraticCurveTo(x - 18, len * 0.6, x + (i % 2 ? 14 : -10), len); g.quadraticCurveTo(x + 10, len * 0.5, x + w / 12, 0); }
        g.lineTo(w, 0); g.closePath(); g.fill();
      }
    } else if (design === 'rayo') {
      g.fillStyle = col; g.beginPath(); g.moveTo(150, 0); g.lineTo(80, 130); g.lineTo(128, 130); g.lineTo(96, 256); g.lineTo(184, 104); g.lineTo(134, 104); g.lineTo(176, 0); g.closePath(); g.fill();
    } else if (design === 'estrella') {
      g.fillStyle = col; g.beginPath(); g.arc(128, 128, 112, 0, Math.PI * 2); g.lineWidth = 14; g.strokeStyle = col; g.stroke();
      g.beginPath(); for (let i = 0; i < 10; i += 1) { const r = i % 2 ? 40 : 96; const a = -Math.PI / 2 + i * Math.PI / 5; g.lineTo(128 + Math.cos(a) * r, 128 + Math.sin(a) * r); } g.closePath(); g.fill();
    } else if (design === 'damero') {
      for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) if ((x + y) % 2 === 0) { g.globalAlpha = 1 - y / 9; g.fillStyle = col; g.fillRect(x * 32, y * 32, 32, 32); }
    } else if (design === 'franjas') {
      g.fillStyle = col; g.fillRect(70, 0, 46, h); g.fillRect(140, 0, 46, h);
    } else if (design === 'carbono') {
      g.fillStyle = '#17191d'; g.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 16) for (let x = 0; x < w; x += 16) { g.fillStyle = (x + y) % 32 ? '#23262c' : '#101215'; g.fillRect(x, y, 16, 8); g.fillStyle = (x + y) % 32 ? '#101215' : '#23262c'; g.fillRect(x, y + 8, 16, 8); }
    }
  });
}
function sideTex(design, col) {
  return canvasTex(`s|${design}|${col}`, 512, 160, (g, w, h) => {
    if (design === 'raya') { g.fillStyle = col; g.fillRect(0, 54, w, 26); g.fillRect(0, 92, w, 10); return; }
    const text = design.toUpperCase();
    g.font = 'italic 800 120px Kanit, Impact, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 14; g.strokeStyle = col === '#f2f2f2' ? '#16181d' : '#f2f2f2'; g.strokeText(text, w / 2, h / 2 + 6);
    g.fillStyle = col; g.fillText(text, w / 2, h / 2 + 6);
  });
}
function numberTex(num) {
  return canvasTex(`n|${num}`, 128, 128, (g) => {
    g.fillStyle = '#f4f4f0'; g.beginPath(); g.arc(64, 64, 60, 0, Math.PI * 2); g.fill();
    g.lineWidth = 6; g.strokeStyle = '#16181d'; g.stroke();
    g.fillStyle = '#16181d'; g.font = 'italic 800 74px Kanit, Impact, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(num), 64, 70);
  });
}
const NEON_TEX = canvasTex('neon', 64, 64, (g) => {
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, '#fff'); gr.addColorStop(0.5, '#777'); gr.addColorStop(1, '#000');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
});

// ── Dónde va cada vinilo: se calcula una vez por modelo ──
const PAINT_RE = /Body_Primary|Stripe|Roof|Hood/;
const slotCache = new Map();
const ray = new THREE.Raycaster();
function project(node, pos, normal, up, size) {
  const z = normal.clone().normalize();
  const y = up.clone().sub(z.clone().multiplyScalar(up.dot(z))).normalize();
  const x = new THREE.Vector3().crossVectors(y, z);
  const rot = new THREE.Euler().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  const inv = node.matrixWorld.clone().invert(); const geos = [];
  node.traverse((m) => {
    if (!m.isMesh || !PAINT_RE.test([].concat(m.material)[0].name)) return;
    const g = new DecalGeometry(m, pos, rot, size);
    if (g.attributes.position.count) { g.applyMatrix4(inv); geos.push(g); }
  });
  return { name: node.name, geos };
}
function hitOn(node, from, dir) {
  ray.set(from, dir);
  const h = ray.intersectObject(node, true).find((i) => PAINT_RE.test([].concat(i.object.material)[0].name));
  return h ? { p: h.point, n: h.face.normal.clone().transformDirection(h.object.matrixWorld) } : null;
}
function slotsFor(id, model) {
  if (slotCache.has(id)) return slotCache.get(id);
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model); const size = box.getSize(new THREE.Vector3()); const ctr = box.getCenter(new THREE.Vector3());
  const byName = (p) => { let hit = null; model.traverse((o) => { if (!hit && o.name.startsWith(p)) hit = o; }); return hit; };
  const body = byName('Body'); const fwd = new THREE.Vector3(0, 0, 1); const upV = new THREE.Vector3(0, 1, 0);
  const s = { hood: [], side: [], door: [] };
  const hood = body && hitOn(body, new THREE.Vector3(ctr.x, box.max.y + 1, box.max.z - size.z * 0.2), new THREE.Vector3(0, -1, 0));
  if (hood) s.hood.push(project(body, hood.p, hood.n, fwd, new THREE.Vector3(size.x * 0.6, size.z * 0.32, 0.9)));
  for (const sd of [-1, 1]) {
    const side = body && hitOn(body, new THREE.Vector3(ctr.x + sd * 3, box.min.y + size.y * 0.6, box.min.z + size.z * 0.17), new THREE.Vector3(-sd, 0, 0));
    if (side) s.side.push(project(body, side.p, side.n, upV, new THREE.Vector3(size.z * 0.26, size.z * 0.08, 0.5)));
  }
  for (const d of [byName('Door_L'), byName('Door_R')]) {
    if (!d) continue;
    const c = new THREE.Box3().setFromObject(d).getCenter(new THREE.Vector3()); const sd = Math.sign(c.x - ctr.x) || 1;
    const h = hitOn(d, new THREE.Vector3(c.x + sd * 3, c.y, c.z), new THREE.Vector3(-sd, 0, 0));
    if (h) s.door.push(project(d, h.p, h.n, upV, new THREE.Vector3(0.6, 0.6, 0.5)));
  }
  slotCache.set(id, s); return s;
}

const FIN = { brillo: [0.32, 0.12], mate: [0.88, 0], metal: [0.26, 0.65] };
function decalMat(map) {
  return new THREE.MeshStandardMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, roughness: 0.5, metalness: 0.05 });
}
// Viste el auto ya clonado (obj) a partir del modelo base (model)
export function applyLook(obj, id, model, look) {
  const l = sanitizeLook(look);
  const own = (m) => { if (m.userData.own) return m; const c = m.clone(); c.userData.own = true; return c; };
  obj.traverse((o) => {
    if (!o.isMesh) return;
    let wheel = false; for (let p = o; p; p = p.parent) if (p.name.startsWith('Wheel_')) wheel = true;
    const mats = [].concat(o.material).map((m) => {
      if (m.name.startsWith('Mat_Body_Primary')) { const c = own(m); [c.roughness, c.metalness] = FIN[l.fin]; return c; }
      if (wheel && m.name.startsWith('Mat_Metal_Silver')) { const c = own(m); c.color.set(l.rim); c.metalness = /f2f2f2|d8322b|39c2ff|b45cff/.test(l.rim) ? 0.35 : 0.9; c.roughness = 0.3; return c; }
      if (m.name.startsWith('Mat_Headlight')) { const c = own(m); c.color.set(l.head); c.emissive.set(l.head); c.emissiveIntensity = 1.4; return c; }
      return m;
    });
    o.material = Array.isArray(o.material) ? mats : mats[0];
  });
  const slots = slotsFor(id, model);
  const put = (list, map) => { const mat = decalMat(map); for (const { name, geos } of list) { const node = obj.getObjectByName(name); if (node) for (const g of geos) node.add(new THREE.Mesh(g, mat)); } };
  if (l.hood !== 'none') put(slots.hood, hoodTex(l.hood, l.vin));
  if (l.side !== 'none') put(slots.side, sideTex(l.side, l.vin));
  if (l.num >= 0) put(slots.door, numberTex(l.num));
  if (l.neon) {
    const box = new THREE.Box3().setFromObject(model); const size = box.getSize(new THREE.Vector3());
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(size.x * 1.7, size.z * 1.3), new THREE.MeshBasicMaterial({ map: NEON_TEX, color: l.neon, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    const c = box.getCenter(new THREE.Vector3());
    glow.rotation.x = -Math.PI / 2; glow.position.set(c.x, 0.04, c.z); glow.name = 'neon'; obj.add(glow);
  }
  return l;
}
