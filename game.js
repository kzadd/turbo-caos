import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { initAudio, toggleMute, updateEngine, updateSkid, sfx, startMusic, stopMusic } from './audio.js';
import { net, on, connect, send } from './net.js';
import { grime, grimeCar, bakeCarSpace } from './weather.js';
import { applyLook, sanitizeLook, randomLook, FINISHES, RIMS, HEADS, NEONS, HOODS, SIDES, VINYLS } from './custom.js';

// ───────────────────────── Configuración ─────────────────────────
let LAPS = 3;                       // lo fija la sala
const MAIN_HALF_WIDTH = 9;          // pista principal: 18 m de ancho
const SECRET_HALF_WIDTH = 5.5;      // atajos: 11 m
const CAR_HALF_WIDTH = 1.0;
const SAMPLE_STEP = 4;              // m entre muestras de la línea central
const params = new URLSearchParams(location.search);
const AUTOPILOT = params.has('autopilot');                   // prueba: la IA conduce tu auto
const TIME_SCALE = Number(params.get('speed') ?? 1);         // prueba: acelerar la simulación

// Balance (dic 2026): reparto de puntos entre punta, aceleración, giro y agarre; vueltas simuladas dentro de ±3 %.
const CARS = [
  { id: 'interceptor', name: 'Interceptor', desc: 'Deportivo equilibrado. Buen agarre y buena punta.', max: 65, acc: 18.75, turn: 2.15, grip: 7.3 },
  { id: 'striker', name: 'Striker', desc: 'Coupé negro de franjas rojas. Ágil en curvas lentas.', max: 63.8, acc: 19.2, turn: 2.27, grip: 6.86 },
  { id: 'voltage', name: 'Voltage', desc: 'Muscle moderno. Sale disparado de cada curva.', max: 63.8, acc: 20.55, turn: 2.07, grip: 7.3 },
  { id: 'vendetta', name: 'Vendetta', desc: 'Superdeportivo de motor central. Rey de las rectas.', max: 67.4, acc: 17.4, turn: 2.11, grip: 7.08 },
  { id: 'outlaw', name: 'Outlaw', desc: 'Muscle clásico. Mucha fuerza, cola muy suelta.', max: 64.4, acc: 21, turn: 2.11, grip: 6.64 },
  { id: 'phantom', name: 'Phantom', desc: 'Hiperdeportivo con alerón. El que mejor gira.', max: 64.4, acc: 16.95, turn: 2.35, grip: 7.52 },
  { id: 'tsunami', name: 'Tsunami', desc: 'Fastback de los 70. Derrapes largos y bonitos.', max: 65, acc: 19.65, turn: 2.19, grip: 6.64 },
  { id: 'apex', name: 'Apex', desc: 'Coupé moderno con doble franja. Todoterreno de circuito.', max: 65.6, acc: 18.3, turn: 2.15, grip: 7.3 },
];
const BOT_NAMES = ['Nova', 'Rayo_77', 'Kaiser', 'Luna', 'Drifter', 'Ventisca', 'Toro', 'Sombra', 'Chispa', 'Mako', 'Turbo', 'Bala', 'Cometa', 'Furia', 'Rayo', 'Halcón', 'Pixel', 'Vórtice', 'Zeta', 'Orca'];
const PAINTS = [['Rojo', '#d8322b'], ['Naranja', '#ff8a1f'], ['Amarillo', '#ffd23f'], ['Verde', '#2fbf71'], ['Azul', '#39c2ff'], ['Morado', '#b45cff'], ['Blanco', '#f2f2f2'], ['Negro', '#1b1e26']];

// Circuito "Costa Dorada" (x, z en metros). La salida está en la recta de x = 0.
// Chicane en la recta de salida (z 70–210) y horquilla al sur (x 285–366, z −100).
const MAIN_POINTS = [[0, -60], [0, 70], [16, 112], [-16, 160], [0, 205], [0, 250], [60, 380], [200, 420], [330, 360], [360, 220], [300, 100],
  [285, 0], [292, -70], [322, -102], [352, -76], [366, -20], [440, -26], [520, -40],
  [600, 60], [620, 220], [560, 380], [620, 520], [540, 640], [380, 660], [200, 620], [40, 560], [-120, 600], [-260, 540],
  [-300, 380], [-220, 260], [-280, 120], [-260, -120], [-180, -320], [-60, -380], [0, -300]];
// Pasadizos secretos: entrada y salida se enganchan a la pista principal.
const SECRETS = [
  { name: 'Túnel de la colina', from: [560, 380], via: [[535, 450], [528, 520], [535, 590]], to: [540, 640], surface: 'asphalt', tunnel: { x: 528, z: 515, r: 62 } },
  { name: 'Atajo del bosque', from: [-120, 600], via: [[-170, 520], [-205, 430], [-225, 340]], to: [-220, 260], surface: 'dirt', fence: true },
];

// ───────────────────────── Utilidades ─────────────────────────
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const $ = (id) => document.getElementById(id);
const fmtTime = (s) => (s == null ? '—' : `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`);

// Línea central muestreada con búsqueda del punto más cercano.
class Path {
  constructor(points, closed, halfWidth) {
    this.curve = new THREE.CatmullRomCurve3(points.map((p) => (p.isVector3 ? p : new THREE.Vector3(p[0], 0, p[1]))), closed, 'centripetal');
    this.length = this.curve.getLength();
    this.n = Math.ceil(this.length / SAMPLE_STEP);
    this.pts = this.curve.getSpacedPoints(this.n);
    this.closed = closed;
    this.hw = halfWidth;
  }

  pointAt(t) {
    const u = this.closed ? ((t % 1) + 1) % 1 : clamp(t, 0, 1);
    return this.curve.getPointAt(u);
  }

  tangentAt(t) {
    const u = this.closed ? ((t % 1) + 1) % 1 : clamp(t, 0, 1);
    return this.curve.getTangentAt(u);
  }

  nearest(x, z) {
    let best = { d2: Infinity };
    for (let i = 0; i < this.n; i += 1) {
      const a = this.pts[i]; const b = this.pts[i + 1];
      const abx = b.x - a.x; const abz = b.z - a.z;
      const len2 = abx * abx + abz * abz || 1;
      const f = clamp(((x - a.x) * abx + (z - a.z) * abz) / len2, 0, 1);
      const qx = a.x + abx * f; const qz = a.z + abz * f;
      const d2 = (x - qx) ** 2 + (z - qz) ** 2;
      if (d2 < best.d2) best = { d2, i, f, qx, qz };
    }
    const d = Math.sqrt(best.d2);
    return { d, t: (best.i + best.f) / this.n, qx: best.qx, qz: best.qz, nx: d > 1e-6 ? (x - best.qx) / d : 0, nz: d > 1e-6 ? (z - best.qz) / d : 0 };
  }
}

// ───────────────────────── Render y escena base ─────────────────────────
const renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const camera = new THREE.PerspectiveCamera(68, innerWidth / innerHeight, 0.3, 5000);
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  garageCam.aspect = camera.aspect;
  garageCam.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
});

const flat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.9, ...extra });

// ───────────────────────── Mundo: circuito Costa Dorada ─────────────────────────
const world = new THREE.Scene();
// Postproceso de la carrera: brillo suave en luces, sol, llamas y emisivos
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(world, camera));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.32, 0.55, 0.9));
composer.addPass(new OutputPass());
const main = new Path(MAIN_POINTS, true, MAIN_HALF_WIDTH);
const secrets = SECRETS.map((s) => {
  const a = main.nearest(...s.from); const b = main.nearest(...s.to);
  const back = 14 / main.length;
  const pts = [main.pointAt(a.t - back), main.pointAt(a.t), ...s.via.map(([x, z]) => new THREE.Vector3(x, 0, z)), main.pointAt(b.t), main.pointAt(b.t + back)];
  const path = new Path(pts, false, SECRET_HALF_WIDTH);
  return { ...s, path, ta: a.t, tb: b.t };
});
const allPaths = [main, ...secrets.map((s) => s.path)];
// Controles de paso: cualquier zona que no salte un atajo.
const CHECKPOINTS = [0.2, 0.35, 0.5, 0.62, 0.85].filter((c) => secrets.every((s) => c < s.ta - 0.01 || c > s.tb + 0.01));

function distToPaths(x, z, step = 3) {
  let best = Infinity;
  for (const p of allPaths) {
    for (let i = 0; i <= p.n; i += step) {
      const q = p.pts[i];
      const d = (x - q.x) ** 2 + (z - q.z) ** 2;
      if (d < best) best = d;
    }
  }
  return Math.sqrt(best);
}

function terrainHeight(x, z, d) {
  const n = Math.sin(x * 0.004) * Math.cos(z * 0.005) * 0.5 + Math.sin(x * 0.011 + 1.3) * Math.sin(z * 0.009 + 0.7) * 0.3
    + Math.sin((x + z) * 0.02) * 0.12;
  const r = Math.hypot(x - 160, z - 140);
  const ring = Math.max(0, (r - 820) / 260) * 70;
  return (n * 30 + 12 + ring) * smooth(24, 150, d) - 0.15;
}

// Ruido suave determinista (sin aleatorio: los clientes ven el mismo mundo)
const hash = (x, z) => { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); };
function vnoise(x, z) {
  const xi = Math.floor(x); const zi = Math.floor(z); const xf = x - xi; const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf); const v = zf * zf * (3 - 2 * zf);
  return lerp(lerp(hash(xi, zi), hash(xi + 1, zi), u), lerp(hash(xi, zi + 1), hash(xi + 1, zi + 1), u), v);
}
const SUN_DIR = new THREE.Vector3(-180, 120, -120).normalize();
const worldAnim = { clouds: null, birds: [], flags: [], t: 0 };
const rng = seeded(20261201);   // decoración igual para todos

function buildSky() {
  // Cielo: degradado de horizonte cálido a cénit azul, con sol y su halo
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { sun: { value: SUN_DIR }, top: { value: new THREE.Color('#47546a') }, mid: { value: new THREE.Color('#7c8798') },
      low: { value: new THREE.Color('#aeb4bd') }, glow: { value: new THREE.Color('#d9d2c4') } },   // nublado de lluvia
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `varying vec3 vDir; uniform vec3 sun, top, mid, low, glow;
      void main(){ float h = vDir.y;
        vec3 c = mix(low, mid, smoothstep(0.0, 0.18, h)); c = mix(c, top, smoothstep(0.18, 0.7, h));
        c = mix(c, low * 0.9, smoothstep(0.0, -0.2, h));
        float d = max(dot(normalize(vDir), sun), 0.0);
        c += glow * pow(d, 8.0) * 0.25;   // el sol apenas se intuye tras las nubes
        gl_FragColor = vec4(c, 1.0); }`,
  });
  world.add(new THREE.Mesh(new THREE.SphereGeometry(4000, 32, 16), mat));
  world.fog = new THREE.Fog('#9aa2ad', 220, 1500);
  // Nubes facetadas que derivan despacio
  const clouds = new THREE.Group();
  const cMat = new THREE.MeshStandardMaterial({ color: '#9ca4b0', emissive: '#5d6573', emissiveIntensity: 0.6, flatShading: true, roughness: 1, fog: false });
  const cGeo = new THREE.IcosahedronGeometry(1, 0);
  for (let k = 0; k < 60; k += 1) {
    const a = rng() * Math.PI * 2; const r = 500 + rng() * 1300;
    const cl = new THREE.Group(); cl.position.set(160 + Math.cos(a) * r, 140 + rng() * 140, 140 + Math.sin(a) * r);
    const n = 3 + Math.floor(rng() * 4);
    for (let j = 0; j < n; j += 1) {
      const b = new THREE.Mesh(cGeo, cMat); const s = 22 + rng() * 30;
      b.scale.set(s * 1.6, s * 0.55, s); b.position.set((j - n / 2) * s * 1.1, rng() * 8, (rng() - 0.5) * s); b.rotation.y = rng() * 3;
      cl.add(b);
    }
    clouds.add(cl);
  }
  world.add(clouds); worldAnim.clouds = clouds;
  // Cordillera lejana en tonos de niebla
  const mGeo = new THREE.ConeGeometry(1, 1, 5);
  const mounts = new THREE.InstancedMesh(mGeo, new THREE.MeshStandardMaterial({ color: '#ffffff', flatShading: true, roughness: 1, fog: false }), 70);
  const m4 = new THREE.Matrix4(); const q = new THREE.Quaternion();
  for (let k = 0; k < 70; k += 1) {
    const a = (k / 70) * Math.PI * 2 + rng() * 0.05; const r = 1500 + rng() * 300;
    const h = 120 + rng() * 260; const w = 160 + rng() * 200;
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * 6);
    m4.compose(new THREE.Vector3(160 + Math.cos(a) * r, h / 2 - 10, 140 + Math.sin(a) * r), q, new THREE.Vector3(w, h, w));
    mounts.setMatrixAt(k, m4); mounts.setColorAt(k, new THREE.Color().setHSL(0.64 + rng() * 0.05, 0.22, 0.5 + rng() * 0.08));   // azul lavanda de lejanía
  }
  world.add(mounts);
}

function buildWorld() {
  buildSky();
  world.add(new THREE.HemisphereLight('#c3cede', '#4d4a44', 1.35));
  const sun = new THREE.DirectionalLight('#f1e6d6', 1.55);   // luz de día nublado: sombras suaves
  sun.position.copy(SUN_DIR).multiplyScalar(220);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -80, right: 80, top: 80, bottom: -80, near: 10, far: 600 });
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.6;
  world.add(sun, sun.target);
  world.userData.sun = sun;

  // Terreno: hierba en manchas, arcén de tierra junto a la pista, roca en pendientes y nieve en cumbres
  const size = 3600; const seg = 170;
  const g = new THREE.PlaneGeometry(size, size, seg, seg);
  g.rotateX(-Math.PI / 2); g.translate(160, 0, 140);
  const pos = g.attributes.position;
  const dist = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i); const z = pos.getZ(i);
    dist[i] = distToPaths(x, z, 4);
    pos.setY(i, terrainHeight(x, z, dist[i]) + (vnoise(x * 0.08, z * 0.08) - 0.5) * 0.8 * smooth(14, 40, dist[i]));
  }
  const idx = g.index.array;
  const terrain = g.toNonIndexed();
  const tp = terrain.attributes.position; const tc = [];
  const grassA = new THREE.Color('#5f8f3a'); const grassB = new THREE.Color('#86ad48'); const dry = new THREE.Color('#b5ad5c');
  const dirt = new THREE.Color('#b59a72'); const rock = new THREE.Color('#8a7d6c'); const snow = new THREE.Color('#eef0f2');
  const a = new THREE.Vector3(); const b = new THREE.Vector3(); const c = new THREE.Vector3(); const nrm = new THREE.Vector3();
  for (let i = 0; i < tp.count; i += 3) {
    a.fromBufferAttribute(tp, i); b.fromBufferAttribute(tp, i + 1); c.fromBufferAttribute(tp, i + 2);
    nrm.subVectors(c, b).cross(b.clone().sub(a)).normalize();
    const cx = (a.x + b.x + c.x) / 3; const cz = (a.z + b.z + c.z) / 3; const y = (a.y + b.y + c.y) / 3;
    const d = (dist[idx[i]] + dist[idx[i + 1]] + dist[idx[i + 2]]) / 3;
    const patch = vnoise(cx * 0.012, cz * 0.012);
    const col = grassA.clone().lerp(grassB, patch * 0.8 + hash(cx, cz) * 0.25);
    if (patch > 0.7) col.lerp(dry, (patch - 0.7) * 1.6);
    col.lerp(dirt, 1 - smooth(11, 17, d));
    const steep = 1 - Math.abs(nrm.y);
    if (steep > 0.35) col.lerp(rock, smooth(0.35, 0.6, steep));
    if (y > 45) col.lerp(rock, smooth(45, 85, y) * 0.8);
    if (y > 105) col.lerp(snow, smooth(105, 135, y));
    col.multiplyScalar(0.94 + hash(cz, cx) * 0.1);
    for (let k = 0; k < 3; k += 1) tc.push(col.r, col.g, col.b);
  }
  terrain.setAttribute('color', new THREE.Float32BufferAttribute(tc, 3));
  terrain.computeVertexNormals();
  const ground = new THREE.Mesh(terrain, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1 }));
  ground.receiveShadow = true;
  world.add(ground);

  // Asfalto con grano, líneas de borde y línea central
  const asphalt = asphaltTexture();
  world.add(ribbon(main, MAIN_HALF_WIDTH, 0.02, '#ffffff', 0, 0, asphalt));
  world.add(ribbon(main, 0.28, 0.035, '#f4f4f0', 0, 2.2));
  for (const sd of [-1, 1]) world.add(ribbon(main, 0.2, 0.035, '#f4f4f0', sd * (MAIN_HALF_WIDTH - 0.7)));
  const dirtMap = dirtTexture();
  for (const s of secrets) world.add(ribbon(s.path, SECRET_HALF_WIDTH, 0.03, '#ffffff', 0, 0, s.surface === 'dirt' ? dirtMap : asphalt, 7));   // el camino empieza detrás del seto: desde la pista no se ve
  buildCurbsAndWalls();
  buildStart();
  buildTunnel(secrets[0]);
  buildHedge(secrets[0]);
  buildHedge(secrets[1]);   // sin cartel: el atajo se descubre
  buildDecoyHedges();
  buildScenery();
  buildPickups();
  buildBattle();
  weatherWorld();
}

function weatherWorld() {
  world.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) {
      if (!m.isMeshStandardMaterial || m.transparent || m.fog === false || (m.emissive.getHex() && m.emissiveIntensity > 0.2)) continue;
      if (m.vertexColors) grime(m, { dirt: 0.2, wear: 0.45, scale: 0.35 });                                  // terreno y montañas: solo variación
      else if (m.map && o.geometry.attributes.uv && !m.flatShading) grime(m, { dirt: 0.35, wear: 0.4, scale: 0.6, color: '#25231f' });   // asfalto y tierra: manchas de aceite y goma
      else if (!m.flatShading) grime(m, { dirt: 0.55, wear: 0.6, scale: 1.1, color: '#4a4741' });          // pintura del suelo gastada
      else grime(m, { dirt: 0.45, wear: 0.45, low: 0.9, scale: 0.9 });                                      // muros, bordillos, mobiliario: barro abajo
    }
  });
}

function dirtTexture() {
  // Camino de tierra: grano, piedritas y dos rodadas más oscuras
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#8f6c48'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 7000; i += 1) {
    const v = hash(i, 21); g.fillStyle = v > 0.5 ? `rgba(160,124,86,${0.5 * v})` : `rgba(96,70,46,${0.6 * (1 - v)})`;
    g.fillRect(hash(i, 22) * 256, hash(i, 23) * 256, 1 + hash(i, 24) * 3, 1 + hash(i, 25) * 3);
  }
  g.fillStyle = 'rgba(70,50,32,0.35)'; g.fillRect(60, 0, 34, 256); g.fillRect(162, 0, 34, 256);
  g.fillStyle = 'rgba(120,150,70,0.35)';
  for (let i = 0; i < 60; i += 1) g.fillRect(hash(i, 31) > 0.5 ? 236 + hash(i, 32) * 20 : hash(i, 33) * 18, hash(i, 34) * 256, 3, 6);   // hierba en los bordes
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

function asphaltTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#3b3e45'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 9000; i += 1) {   // grano
    const v = 40 + Math.floor(hash(i, 7) * 40); g.fillStyle = `rgb(${v},${v + 2},${v + 6})`;
    g.fillRect(hash(i, 1) * 256, hash(i, 2) * 256, 1 + hash(i, 3) * 2, 1 + hash(i, 4) * 2);
  }
  g.globalAlpha = 0.18;   // parches de reparación y zona gastada por las ruedas
  for (let i = 0; i < 6; i += 1) { g.fillStyle = i % 2 ? '#2c2f35' : '#474a51'; g.fillRect(hash(i, 9) * 200, hash(i, 10) * 200, 30 + hash(i, 11) * 60, 20 + hash(i, 12) * 40); }
  g.fillStyle = '#2a2c31'; g.fillRect(70, 0, 30, 256); g.fillRect(156, 0, 30, 256);
  g.globalAlpha = 0.35; g.strokeStyle = '#1c1d21'; g.lineWidth = 1;   // grietas finas
  for (let i = 0; i < 9; i += 1) {
    let x = hash(i, 41) * 256; let y = hash(i, 42) * 256; g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 6; k += 1) { x += (hash(i * 7 + k, 43) - 0.5) * 30; y += (hash(i * 7 + k, 44) - 0.5) * 30; g.lineTo(x, y); }
    g.stroke();
  }
  g.globalAlpha = 0.22; g.strokeStyle = '#141416'; g.lineWidth = 7; g.lineCap = 'round';   // frenadas: dos rodadas paralelas
  for (let i = 0; i < 3; i += 1) {
    const x0 = 60 + hash(i, 51) * 120; const y0 = hash(i, 52) * 200; const bend = (hash(i, 53) - 0.5) * 50;
    for (const dx of [0, 26]) { g.beginPath(); g.moveTo(x0 + dx, y0); g.quadraticCurveTo(x0 + dx + bend, y0 + 40, x0 + dx + bend * 1.6, y0 + 90); g.stroke(); }
  }
  g.globalAlpha = 1;
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

function ribbon(path, hw, y, color, offset = 0, dash = 0, map = null, skipMain = 0) {
  const v = []; const uv = [];
  let along = 0;
  for (let i = 0; i < path.n; i += 1) {
    const a = path.pts[i]; const b = path.pts[i + 1];
    const seg = a.distanceTo(b);
    if (dash && Math.floor(i / dash) % 2) { along += seg; continue; }
    if (skipMain && main.nearest(a.x, a.z).d < MAIN_HALF_WIDTH + skipMain) { along += seg; continue; }   // el atajo no pinta sobre la pista
    const ta = path.tangentAt(i / path.n); const tb = path.tangentAt((i + 1) / path.n);
    const la = new THREE.Vector3(-ta.z, 0, ta.x); const lb = new THREE.Vector3(-tb.z, 0, tb.x);
    const a1 = a.clone().addScaledVector(la, offset - hw); const a2 = a.clone().addScaledVector(la, offset + hw);
    const b1 = b.clone().addScaledVector(lb, offset - hw); const b2 = b.clone().addScaledVector(lb, offset + hw);
    for (const p of [a1, b1, b2, a1, b2, a2]) v.push(p.x, y, p.z);
    const u0 = along / 18; const u1 = (along + seg) / 18;
    uv.push(0, u0, 0, u1, 1, u1, 0, u0, 1, u1, 1, u0);
    along += seg;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, map, roughness: map ? 0.55 : 0.6, metalness: map ? 0.15 : 0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1 }));   // mojado por la lluvia
  m.receiveShadow = true;
  return m;
}

function nearSecret(x, z, margin) {
  return secrets.some((s) => s.path.pts.some((q, i) => i > 3 && i < s.path.n - 3 && Math.hypot(q.x - x, q.z - z) < s.path.hw + margin));
}

function buildCurbsAndWalls() {
  // Bordillo en cuña (sube hacia fuera) y muro tipo New Jersey de hormigón con franja de peligro
  const curbShape = new THREE.Shape([new THREE.Vector2(-0.6, 0), new THREE.Vector2(0.6, 0), new THREE.Vector2(0.6, 0.16), new THREE.Vector2(-0.6, 0.04)]);
  const curbGeo = new THREE.ExtrudeGeometry(curbShape, { depth: 4.1, bevelEnabled: false }); curbGeo.translate(0, 0, -2.05);
  const wallShape = new THREE.Shape([new THREE.Vector2(-0.45, 0), new THREE.Vector2(0.45, 0), new THREE.Vector2(0.38, 0.22), new THREE.Vector2(0.18, 0.5),
    new THREE.Vector2(0.14, 1.05), new THREE.Vector2(-0.14, 1.05), new THREE.Vector2(-0.18, 0.5), new THREE.Vector2(-0.38, 0.22)]);
  const wallGeo = new THREE.ExtrudeGeometry(wallShape, { depth: 7.9, bevelEnabled: true, bevelSize: 0.04, bevelThickness: 0.06, bevelSegments: 1 }); wallGeo.translate(0, 0, -3.95);
  const capGeo = new THREE.BoxGeometry(0.3, 0.14, 7.9);
  const curbs = new THREE.InstancedMesh(curbGeo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.7, flatShading: true }), main.n * 2);
  const walls = new THREE.InstancedMesh(wallGeo, new THREE.MeshStandardMaterial({ color: '#cfd1d4', roughness: 0.85, flatShading: true }), main.n);
  const caps = new THREE.InstancedMesh(capGeo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6 }), main.n);
  const m = new THREE.Matrix4(); const q = new THREE.Quaternion(); const one = new THREE.Vector3(1, 1, 1);
  const red = new THREE.Color('#d8322b'); const white = new THREE.Color('#f2f2f2'); const blue = new THREE.Color('#2c6fd1');
  let ci = 0; let wi = 0;
  for (let i = 0; i < main.n; i += 1) {
    const t = (i + 0.5) / main.n;
    const p = main.pointAt(t); const tan = main.tangentAt(t);
    const left = new THREE.Vector3(-tan.z, 0, tan.x);
    const yaw = Math.atan2(tan.x, tan.z);
    for (const side of [-1, 1]) {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw + (side < 0 ? Math.PI : 0));   // la parte alta del bordillo mira hacia fuera
      const c = p.clone().addScaledVector(left, side * (MAIN_HALF_WIDTH + 0.4));
      m.compose(c.setY(0.01), q, one); curbs.setMatrixAt(ci, m); curbs.setColorAt(ci, i % 2 ? red : white); ci += 1;
      if (i % 2 === 0) {
        const w = p.clone().addScaledVector(left, side * (MAIN_HALF_WIDTH + 2.2));
        if (!nearSecret(w.x, w.z, 0.5)) {
          q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
          m.compose(w.setY(0), q, one); walls.setMatrixAt(wi, m);
          m.compose(w.clone().setY(1.12), q, one); caps.setMatrixAt(wi, m); caps.setColorAt(wi, (i / 2) % 2 ? red : (i % 8 === 0 ? blue : white));
          wi += 1;
        }
      }
    }
  }
  curbs.count = ci; walls.count = wi; caps.count = wi;
  walls.castShadow = true; walls.receiveShadow = true; curbs.receiveShadow = true;
  world.add(curbs, walls, caps);
}

function checkerTexture() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 16;
  const g = c.getContext('2d');
  for (let x = 0; x < 16; x += 1) for (let y = 0; y < 4; y += 1) { g.fillStyle = (x + y) % 2 ? '#111' : '#fff'; g.fillRect(x * 4, y * 4, 4, 4); }
  const t = new THREE.CanvasTexture(c); t.magFilter = THREE.NearestFilter; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildStart() {
  const p = main.pointAt(0); const tan = main.tangentAt(0); const yaw = Math.atan2(tan.x, tan.z);
  const line = new THREE.Mesh(new THREE.PlaneGeometry(MAIN_HALF_WIDTH * 2, 3), new THREE.MeshStandardMaterial({ map: checkerTexture(), roughness: 0.8 }));
  line.rotation.set(-Math.PI / 2, 0, yaw); line.position.set(p.x, 0.04, p.z); line.receiveShadow = true;
  const gantry = new THREE.Group();
  const post = new THREE.BoxGeometry(1, 8, 1); const dark = flat('#2b2f38');
  for (const s of [-1, 1]) { const m = new THREE.Mesh(post, dark); m.position.set(s * (MAIN_HALF_WIDTH + 2), 4, 0); m.castShadow = true; gantry.add(m); }
  const banner = new THREE.Mesh(new THREE.BoxGeometry(MAIN_HALF_WIDTH * 2 + 5, 1.6, 0.6), [dark, dark, dark, dark,
    new THREE.MeshStandardMaterial({ map: bannerTexture('TURBO CAOS'), roughness: 0.7 }), new THREE.MeshStandardMaterial({ map: bannerTexture('META'), roughness: 0.7 })]);
  banner.position.y = 8.2; banner.castShadow = true; gantry.add(banner);
  gantry.position.copy(p); gantry.rotation.y = yaw;
  world.add(line, gantry);
  // Gradas a la izquierda de la recta
  const left = new THREE.Vector3(-tan.z, 0, tan.x);
  const crowdGeo = new THREE.BoxGeometry(0.7, 1, 0.7);
  const crowd = new THREE.InstancedMesh(crowdGeo, flat('#ffffff'), 900);
  let k = 0; const m = new THREE.Matrix4(); const palette = ['#ff7a1a', '#39c2ff', '#ffd23f', '#e0457b', '#ffffff', '#7bd389'].map((c) => new THREE.Color(c));
  for (const off of [-60, 40]) {
    const base = main.pointAt(off / main.length);
    const stand = new THREE.Group();
    for (let r = 0; r < 5; r += 1) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(60, 1.2, 2.4), flat(r % 2 ? '#d6d2c8' : '#c4bfb3'));
      step.position.set(0, r * 1.2 + 0.6, r * 2.4); step.castShadow = true; step.receiveShadow = true; stand.add(step);
      for (let j = 0; j < 36; j += 1) {
        if (Math.random() < 0.15) continue;
        m.makeTranslation(-29 + j * 1.65 + Math.random() * 0.4, r * 1.2 + 1.7, r * 2.4);
        crowd.setMatrixAt(k, m.clone().premultiply(new THREE.Matrix4().compose(base.clone().addScaledVector(left, -(MAIN_HALF_WIDTH + 12)),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw + Math.PI / 2), new THREE.Vector3(1, 1, 1))));
        crowd.setColorAt(k, palette[(Math.random() * palette.length) | 0]); k += 1;
      }
    }
    stand.position.copy(base.clone().addScaledVector(left, -(MAIN_HALF_WIDTH + 12)));
    stand.rotation.y = yaw + Math.PI / 2;
    world.add(stand);
  }
  crowd.count = k;
  world.add(crowd);
}

function bannerTexture(text) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#ff7a1a'; g.fillRect(0, 0, 512, 64);
  g.fillStyle = '#1a0d02'; g.font = 'italic 800 44px Kanit, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 256, 34);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildTunnel(secret) {
  // Montaña rocosa facetada con un desfiladero que lleva a la boca del túnel
  const { x, z, r } = secret.tunnel;
  const H = r * 1.05;                                               // altura de la cumbre
  const p = secret.path;
  // punto del camino más cercano: distancia lateral y recorrido (s) a lo largo del camino
  const cum = [0]; for (let i = 1; i <= p.n; i += 1) cum.push(cum[i - 1] + Math.hypot(p.pts[i].x - p.pts[i - 1].x, p.pts[i].z - p.pts[i - 1].z));
  const nearPath = (px, pz) => { let best = Infinity; let bi = 0; for (let i = 0; i <= p.n; i += 1) { const q = p.pts[i]; const d = (px - q.x) ** 2 + (pz - q.z) ** 2; if (d < best) { best = d; bi = i; } } return { d: Math.sqrt(best), i: bi }; };
  // tramo cubierto: donde la ladera (sin ruido, a la baja) ya pasa de 12 m
  const prof = (q) => { const k = Math.hypot(q.x - x, q.z - z) / r; return k >= 1 ? -99 : H * 0.65 * Math.pow(Math.sqrt(1 - k * k), 1.7) - 4; };
  let iS = -1; let iE = -1; for (let i = 0; i <= p.n; i += 1) if (prof(p.pts[i]) > 12) { if (iS < 0) iS = i; iE = i; }
  const sS = iS < 0 ? -1 : cum[iS]; const sE = iS < 0 ? -1 : cum[iE];
  const geo = new THREE.IcosahedronGeometry(1, 13);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    let vx = pos.getX(i); let vy = pos.getY(i); let vz = pos.getZ(i);
    if (vy < 0) vy *= 0.05;                                         // media esfera: la base queda plana, enterrada
    const n = vnoise(vx * 3.1 + 7, vz * 3.1 + 3) * 0.6 + vnoise(vx * 7.3, vz * 7.3 + 11) * 0.4;   // ruido por posición: sin grietas
    let wx = x + vx * r * (0.92 + n * 0.16); let wz = z + vz * r * (0.92 + n * 0.16);
    let wy = Math.pow(Math.max(0, vy), 1.7) * H * (0.65 + n * 0.7) - 4;   // laderas cóncavas: pico, no cúpula
    // desfiladero: junto al camino, fuera del tramo cubierto, la roca baja hasta el suelo
    const np = nearPath(wx, wz); const dp = np.d; const sv = cum[np.i];
    if (iS >= 0 && dp < SECRET_HALF_WIDTH + 4) {
      const covered = sv > sS && sv < sE;
      if (!covered) wy = Math.min(wy, -1.5 + Math.max(0, dp - SECRET_HALF_WIDTH - 1) * 2.5);   // desfiladero
      else if (dp < SECRET_HALF_WIDTH + 2) wy = Math.max(wy, 9);                               // roca siempre por encima del techo
      // junto a cada boca, los vértices se alinean con el plano del arco: cara de roca vertical, nada cuelga sobre el camino
      for (const [sb, ib] of [[sS, iS], [sE, iE]]) {
        if (Math.abs(sv - sb) < 7) { const q = p.pts[ib]; const tq = p.pts[Math.min(p.n, ib + 1)]; const tp = p.pts[Math.max(0, ib - 1)];
          const tx = tq.x - tp.x; const tz = tq.z - tp.z; const tl = Math.hypot(tx, tz) || 1;
          const along = ((wx - q.x) * tx + (wz - q.z) * tz) / tl; wx -= (tx / tl) * along; wz -= (tz / tl) * along; }
      }
    }
    pos.setXYZ(i, wx, wy, wz);
  }
  const mesh = geo.toNonIndexed();
  const mp = mesh.attributes.position; const cols = [];
  const a = new THREE.Vector3(); const b = new THREE.Vector3(); const c = new THREE.Vector3(); const nrm = new THREE.Vector3();
  const rockA = new THREE.Color('#7b7066'); const rockB = new THREE.Color('#948a7d'); const rockC = new THREE.Color('#5f564e');
  const moss = new THREE.Color('#5f7f3a'); const snow = new THREE.Color('#eef0f2');
  for (let i = 0; i < mp.count; i += 3) {
    a.fromBufferAttribute(mp, i); b.fromBufferAttribute(mp, i + 1); c.fromBufferAttribute(mp, i + 2);
    nrm.subVectors(c, b).cross(b.clone().sub(a)).normalize();
    const y = (a.y + b.y + c.y) / 3; const h = y / H; const v = hash(Math.round(a.x / 9), Math.round(a.z / 9));   // manchas grandes, no salpicado
    const col = (v < 0.33 ? rockA : v < 0.66 ? rockB : rockC).clone();
    if (nrm.y < 0) nrm.negate();
    if (h < 0.35 && nrm.y > 0.6) col.lerp(moss, 0.8);              // musgo en la falda
    if (h > 0.62 && nrm.y > 0.45) col.lerp(snow, smooth(0.62, 0.78, h));   // nieve en la cumbre
    col.multiplyScalar(0.92 + v * 0.14);
    for (let k = 0; k < 3; k += 1) cols.push(col.r, col.g, col.b);
  }
  mesh.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  mesh.computeVertexNormals();
  const mountain = new THREE.Mesh(mesh, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1, side: THREE.DoubleSide }));
  mountain.castShadow = true; mountain.receiveShadow = true;
  world.add(mountain);

  // Interior del túnel (donde la montaña cubre el camino) y bocas con arco de piedra
  const dark = flat('#3d3935', { side: THREE.DoubleSide }); const lamp = new THREE.MeshBasicMaterial({ color: '#ffd27a' });
  const wallGeo = new THREE.BoxGeometry(0.8, 6, SAMPLE_STEP + 0.3); const roofGeo = new THREE.BoxGeometry(SECRET_HALF_WIDTH * 2 + 2.4, 0.8, SAMPLE_STEP + 0.3);
  const lampGeo = new THREE.BoxGeometry(1.4, 0.15, 0.5);
  const stone = flat('#857a6e'); const stoneDark = flat('#5c534b');
  let inside = false; let lights = 0;
  for (let i = 0; i < p.n; i += 1) {
    const t = (i + 0.5) / p.n; const cpt = p.pointAt(t);
    const sc = cum[Math.min(p.n, Math.round(t * p.n))]; const now = iS >= 0 && sc >= sS && sc <= sE;
    const tan = p.tangentAt(t); const yaw = Math.atan2(tan.x, tan.z);
    if (now) {
      const seg = new THREE.Group(); seg.position.copy(cpt); seg.rotation.y = yaw;
      for (const sd of [-1, 1]) { const w = new THREE.Mesh(wallGeo, dark); w.position.set(sd * (SECRET_HALF_WIDTH + 1), 3, 0); w.castShadow = true; seg.add(w); }
      const roof = new THREE.Mesh(roofGeo, dark); roof.position.y = 6.2; roof.castShadow = true; seg.add(roof);
      if (i % 3 === 0) { const l = new THREE.Mesh(lampGeo, lamp); l.position.y = 5.75; seg.add(l); }
      // shortcut: solo 4 luces reales para no cargar el shader de toda la escena
      if (i % 9 === 4 && lights < 4) { const pl = new THREE.PointLight('#ffcf80', 60, 26, 1.6); pl.position.y = 5; seg.add(pl); lights += 1; }
      world.add(seg);
    }
    if (now !== inside) {                                           // boca: arco de sillares con dovela central
      const portal = new THREE.Group(); portal.position.copy(cpt); portal.rotation.y = yaw;
      const W = SECRET_HALF_WIDTH + 1.6;
      for (const sd of [-1, 1]) {
        const pil = new THREE.Mesh(new THREE.BoxGeometry(2, 7.4, 2.4), stone); pil.position.set(sd * W, 3.7, 0); pil.castShadow = true; portal.add(pil);
        const cap = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.5, 2.6), stoneDark); cap.position.set(sd * W, 7.6, 0); portal.add(cap);
      }
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(W * 2 + 2, 1.6, 2.4), stone); lintel.position.y = 8.6; lintel.castShadow = true; portal.add(lintel);
      const key = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2, 2.6), stoneDark); key.position.y = 8.8; portal.add(key);
      const mouth = new THREE.Mesh(new THREE.PlaneGeometry(W * 2 - 1.6, 7), new THREE.MeshBasicMaterial({ color: '#0d0c0b', side: THREE.DoubleSide, transparent: true, opacity: 0.55 }));
      mouth.position.set(0, 3.6, now ? 1.2 : -1.2); portal.add(mouth);   // sombra de la boca: el interior se ve oscuro
      world.add(portal);
      inside = now;
    }
  }
}

const planks = [];
// Seto en el hueco del muro: tapa la entrada del pasadizo y se rompe al atravesarlo (hay que descubrirlo)
function buildHedge(secret) {
  const p = secret.path;
  let k = 2;
  while (k < p.n && main.nearest(p.pts[k].x, p.pts[k].z).d < MAIN_HALF_WIDTH + 2.2) k += 1;
  const c = p.pts[k]; const tan = p.tangentAt(k / p.n); const yaw = Math.atan2(tan.x, tan.z);
  const hedge = { x: c.x, z: c.z, broken: false, parts: hedgeCluster(c, tan, yaw, k) };
  planks.push(hedge);
}
const HEDGE_GEO = new THREE.IcosahedronGeometry(1, 0);
function hedgeCluster(c, tan, yaw, k) {
  const left = new THREE.Vector3(-tan.z, 0, tan.x);
  const greens = ['#4c7f35', '#5f9640', '#3f6e30', '#55893a'];
  const geo = HEDGE_GEO; const parts = [];
  for (let row = 0; row < 2; row += 1) {
    for (let j = 0; j < 6; j += 1) {
      const lat = (j - 2.5) * ((SECRET_HALF_WIDTH * 2 + 3) / 6) + (row ? 0.9 : 0);
      const b = new THREE.Mesh(geo, flat(greens[(j + row) % greens.length]));
      const sc = 1.5 + hash(j, row + k) * 0.6;
      b.scale.set(sc * 1.2, sc * (1 + hash(row, j) * 0.4), sc);
      b.position.copy(c).addScaledVector(left, lat).addScaledVector(tan, row * 1.8).setY(sc * 0.8);
      b.rotation.set(0, yaw + hash(j, row) * 3, 0); b.castShadow = true;
      b.userData.home = { p: b.position.clone(), r: b.rotation.clone() };
      world.add(b); parts.push(b);
    }
  }
  return parts;
}
// Setos de señuelo junto a la pista, iguales al que tapa el atajo: el de verdad no destaca
function buildDecoyHedges() {
  const wallOut = MAIN_HALF_WIDTH + 4.5;
  for (let i = 0; i < 12; i += 1) {
    const t = 0.04 + i * 0.08 + hash(i, 77) * 0.03; const c = main.pointAt(t); const tan = main.tangentAt(t);
    const side = i % 2 ? 1 : -1; const left = new THREE.Vector3(-tan.z, 0, tan.x);
    c.addScaledVector(left, side * wallOut);
    if (nearSecret(c.x, c.z, 25) || ramps.some((r) => Math.hypot(r.x - c.x, r.z - c.z) < 20)) continue;
    const nt = new THREE.Vector3(left.x * side, 0, left.z * side);   // la fila mira hacia fuera, como la del atajo
    hedgeCluster(c, nt, Math.atan2(nt.x, nt.z), i + 40);
  }
}
function buildFence(secret) {
  const p = secret.path;
  let k = 4;
  while (k < p.n && main.nearest(p.pts[k].x, p.pts[k].z).d < MAIN_HALF_WIDTH + 2.5) k += 1;
  const c = p.pts[k]; const tan = p.tangentAt(k / p.n); const yaw = Math.atan2(tan.x, tan.z);
  const wood = flat('#a8743f'); const warn = new THREE.MeshStandardMaterial({ map: signTexture(), roughness: 0.8 });
  const fence = { x: c.x, z: c.z, broken: false, parts: [] };
  for (let j = 0; j < 6; j += 1) {
    const plank = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.6 + (j % 2) * 0.4, 0.25), j === 2 || j === 3 ? [wood, wood, wood, wood, warn, warn] : wood);
    const local = new THREE.Vector3((j - 2.5) * 2.05, 0.9, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    plank.position.copy(c).add(local); plank.rotation.y = yaw; plank.castShadow = true;
    plank.userData.home = { p: plank.position.clone(), r: plank.rotation.clone() };
    world.add(plank); fence.parts.push(plank);
  }
  planks.push(fence);
}

function signTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#f2c14e'; g.fillRect(0, 0, 128, 64);
  g.fillStyle = '#1b1b1b'; g.font = 'bold 18px Inter, sans-serif'; g.textAlign = 'center';
  g.fillText('PROHIBIDO', 64, 28); g.fillText('PASAR', 64, 50);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildScenery() {
  // Vegetación facetada en tres especies, arbustos, flores, rocas de dos tonos, farolas y pájaros
  const m = new THREE.Matrix4(); const q = new THREE.Quaternion(); const up = new THREE.Vector3(0, 1, 0);
  const tunnel = secrets[0].tunnel;
  const spot = (minD, maxD, maxY = 70) => {
    for (let tries = 0; tries < 40; tries += 1) {
      const x = 160 + (rng() - 0.5) * 1750; const z = 140 + (rng() - 0.5) * 1750;
      const d = distToPaths(x, z, 3);
      if (d < minD || d > maxD || Math.hypot(x - tunnel.x, z - tunnel.z) < tunnel.r) continue;
      const y = terrainHeight(x, z, d);
      if (y > maxY) continue;
      return { x, y, z, d };
    }
    return null;
  };
  const mat = (opts = {}) => new THREE.MeshStandardMaterial({ color: '#ffffff', flatShading: true, roughness: 0.9, ...opts });
  const inst = (geo, count, opts) => { const im = new THREE.InstancedMesh(geo, mat(opts), count); im.castShadow = true; im.receiveShadow = true; im.count = 0; world.add(im); return im; };
  const put = (im, pos, rotY, sx, sy, sz, color) => {
    q.setFromAxisAngle(up, rotY); m.compose(pos, q, new THREE.Vector3(sx, sy, sz));
    im.setMatrixAt(im.count, m); if (color) im.setColorAt(im.count, color); im.count += 1;
  };
  const shade = (hex, l = 0.08) => new THREE.Color(hex).offsetHSL((rng() - 0.5) * 0.03, 0, (rng() - 0.5) * l);

  // Pinos: tronco + dos conos apilados
  const trunkGeo = new THREE.CylinderGeometry(0.28, 0.45, 3, 5); trunkGeo.translate(0, 1.5, 0);
  const coneA = new THREE.ConeGeometry(2.7, 4.6, 7); coneA.translate(0, 4.4, 0);
  const coneB = new THREE.ConeGeometry(1.9, 3.8, 7); coneB.translate(0, 6.9, 0);
  const N1 = 900;
  const trunks = inst(trunkGeo, 1700, { color: '#6b4a32' }); const pa = inst(coneA, N1); const pb = inst(coneB, N1);
  // Árboles redondos: copa de icosaedros
  const blobGeo = new THREE.IcosahedronGeometry(1, 0);
  const N2 = 520; const crowns = inst(blobGeo, N2 * 2);
  // Abedules claros (toques otoñales)
  for (let k = 0; k < N1; k += 1) {
    const s = spot(16, 700); if (!s) continue;
    const sc = 0.75 + rng() * 0.8; const r = rng() * 6; const pos = new THREE.Vector3(s.x, s.y - 0.2, s.z);
    put(trunks, pos, r, sc, sc, sc); const g1 = shade(['#2f5a2f', '#3a6b37', '#4b7d3c'][Math.floor(rng() * 3)]);
    put(pa, pos, r, sc, sc, sc, g1); put(pb, pos, r + 0.5, sc, sc, sc, g1.clone().offsetHSL(0, 0, 0.05));
  }
  for (let k = 0; k < N2; k += 1) {
    const s = spot(18, 500); if (!s) continue;
    const sc = 0.8 + rng() * 0.7; const pos = new THREE.Vector3(s.x, s.y - 0.2, s.z); const r = rng() * 6;
    put(trunks, pos, r, sc * 0.9, sc * 0.9, sc * 0.9);
    const autumn = rng() < 0.18;
    const col = shade(autumn ? ['#d98b2b', '#c9612e', '#e0b23a'][Math.floor(rng() * 3)] : ['#5a9a3f', '#6fae46', '#4f8a3a'][Math.floor(rng() * 3)]);
    put(crowns, pos.clone().setY(pos.y + 3.6 * sc), r, 2.4 * sc, 2.1 * sc, 2.4 * sc, col);
    put(crowns, pos.clone().add(new THREE.Vector3(0.9 * sc, 4.6 * sc, 0.4 * sc)), r + 1, 1.6 * sc, 1.5 * sc, 1.6 * sc, col.clone().offsetHSL(0, 0, 0.06));
  }
  // Arbustos bajos junto a la pista
  const bushes = inst(blobGeo, 700);
  for (let k = 0; k < 700; k += 1) {
    const s = spot(14, 60); if (!s) continue;
    const sc = 0.8 + rng() * 1.2;
    put(bushes, new THREE.Vector3(s.x, s.y + 0.3 * sc, s.z), rng() * 6, sc * 1.3, sc * 0.75, sc * 1.1, shade(['#4c7f35', '#5f9640', '#3f6e30'][Math.floor(rng() * 3)]));
  }
  // Flores y matas de hierba: puntos de color que dan vida al arcén
  const tuftGeo = new THREE.ConeGeometry(0.22, 0.7, 4); tuftGeo.translate(0, 0.35, 0);
  const tufts = inst(tuftGeo, 3200); tufts.castShadow = false;
  const flowerCols = ['#ffd23f', '#ffffff', '#ff7aa8', '#b88cff', '#ff8a3a'];
  for (let k = 0; k < 3200; k += 1) {
    const s = spot(12, 45); if (!s) continue;
    const flower = rng() < 0.35;
    const col = flower ? new THREE.Color(flowerCols[Math.floor(rng() * flowerCols.length)]) : shade('#7fae4a', 0.12);
    const sc = flower ? 0.6 + rng() * 0.4 : 0.8 + rng() * 0.8;
    put(tufts, new THREE.Vector3(s.x, s.y - 0.05, s.z), rng() * 6, sc, sc * (flower ? 0.8 : 1.2), sc, col);
  }
  // Rocas de dos tonos (musgo arriba), como el kit de la biblioteca
  const rockGeo = new THREE.DodecahedronGeometry(1, 0);   // ya viene sin índices: una cara, un color
  { const p = rockGeo.attributes.position; const cols = []; const tmp = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = 0; i < p.count; i += 3) {
      for (let k = 0; k < 3; k += 1) tmp[k].fromBufferAttribute(p, i + k);
      const n = tmp[2].clone().sub(tmp[1]).cross(tmp[0].clone().sub(tmp[1])).normalize();
      const c = n.y > 0.55 ? new THREE.Color('#6f9a3f') : new THREE.Color('#9a8f80').offsetHSL(0, 0, (hash(i, 3) - 0.5) * 0.08);
      for (let k = 0; k < 3; k += 1) cols.push(c.r, c.g, c.b);
    }
    rockGeo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3)); rockGeo.computeVertexNormals(); }
  const rocks = new THREE.InstancedMesh(rockGeo, mat({ vertexColors: true, roughness: 1 }), 320); rocks.count = 0; rocks.castShadow = rocks.receiveShadow = true; world.add(rocks);
  for (let k = 0; k < 320; k += 1) {
    const s = spot(14, 650, 90); if (!s) continue;
    const sc = 1 + rng() * 3.6; q.setFromEuler(new THREE.Euler(rng() * 0.4, rng() * 6, rng() * 0.4));
    m.compose(new THREE.Vector3(s.x, s.y + sc * 0.25, s.z), q, new THREE.Vector3(sc, sc * 0.7, sc * 1.1)); rocks.setMatrixAt(rocks.count, m); rocks.count += 1;
  }
  for (const im of [trunks, pa, pb, crowns, bushes, tufts]) { im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; }

  // Farolas en la recta de meta
  const poleGeo = new THREE.CylinderGeometry(0.12, 0.16, 9, 6); poleGeo.translate(0, 4.5, 0);
  const headGeo = new THREE.BoxGeometry(1.6, 0.25, 0.5);
  const poleMat = mat({ color: '#3b414d', metalness: 0.5, roughness: 0.5 }); const lampMat = new THREE.MeshBasicMaterial({ color: '#fff0c8' });
  for (let k = -6; k <= 6; k += 1) {
    const t = k * 24 / main.length; const p = main.pointAt(t); const tan = main.tangentAt(t); const left = new THREE.Vector3(-tan.z, 0, tan.x);
    for (const sd of [-1, 1]) {
      const g = new THREE.Group(); g.position.copy(p).addScaledVector(left, sd * (MAIN_HALF_WIDTH + 3.2)); g.rotation.y = Math.atan2(tan.x, tan.z);
      const pole = new THREE.Mesh(poleGeo, poleMat); pole.castShadow = true;
      const head = new THREE.Mesh(headGeo, poleMat); head.position.set(-sd * 0.7, 9, 0);
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.08, 0.36), lampMat); lamp.position.set(-sd * 0.7, 8.85, 0);
      g.add(pole, head, lamp); world.add(g);
    }
  }
  // Bandadas de pájaros que vuelan en círculos
  const birdGeo = new THREE.BufferGeometry();
  birdGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.4, -1.1, 0.25, -0.2, 0, 0, -0.3, 0, 0, 0.4, 0, 0, -0.3, 1.1, 0.25, -0.2], 3));
  birdGeo.computeVertexNormals();
  const birdMat = new THREE.MeshBasicMaterial({ color: '#2a2630', side: THREE.DoubleSide });
  for (let f = 0; f < 4; f += 1) {
    const flock = new THREE.Group(); const cx = 160 + (rng() - 0.5) * 900; const cz = 140 + (rng() - 0.5) * 900;
    for (let k = 0; k < 7; k += 1) { const b = new THREE.Mesh(birdGeo, birdMat); b.position.set((rng() - 0.5) * 14, (rng() - 0.5) * 4, (rng() - 0.5) * 14); b.scale.setScalar(1.4); flock.add(b); }
    world.add(flock);
    worldAnim.birds.push({ g: flock, cx, cz, r: 80 + rng() * 120, h: 55 + rng() * 40, a: rng() * 6, sp: 0.08 + rng() * 0.06 });
  }
}

// Lluvia: segmentos inclinados que caen alrededor de la cámara y vuelven a arriba al tocar el suelo
const RAIN_N = 3200; const RAIN_BOX = 70;
const rain = (() => {
  const pos = new Float32Array(RAIN_N * 6); const drops = [];
  for (let i = 0; i < RAIN_N; i += 1) drops.push({ x: (Math.random() - 0.5) * RAIN_BOX * 2, y: Math.random() * 40, z: (Math.random() - 0.5) * RAIN_BOX * 2, v: 32 + Math.random() * 10 });
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: '#c9d4e3', transparent: true, opacity: 0.38, depthWrite: false }));
  lines.frustumCulled = false; world.add(lines);
  return { pos, drops, geo };
})();
function updateRain(dt) {
  const cx = camera.position.x; const cz = camera.position.z; const cy = camera.position.y;
  const wind = 0.18; const p = rain.pos;
  for (let i = 0; i < RAIN_N; i += 1) {
    const d = rain.drops[i];
    d.y -= d.v * dt; d.x += d.v * wind * dt;
    if (d.y < -2) { d.y = 30 + Math.random() * 10; d.x = (Math.random() - 0.5) * RAIN_BOX * 2; d.z = (Math.random() - 0.5) * RAIN_BOX * 2; }
    let x = d.x; let z = d.z;
    x = ((x + RAIN_BOX) % (RAIN_BOX * 2) + RAIN_BOX * 2) % (RAIN_BOX * 2) - RAIN_BOX;   // la caja sigue a la cámara
    const o = i * 6; const wx = cx + x; const wz = cz + z; const wy = cy - 6 + d.y;
    p[o] = wx; p[o + 1] = wy; p[o + 2] = wz; p[o + 3] = wx - wind * 1.4; p[o + 4] = wy + 1.4; p[o + 5] = wz;
  }
  rain.geo.attributes.position.needsUpdate = true;
}

// Vida en el escenario: nubes que derivan y pájaros que planean
function updateWorld(dt) {
  updateRain(dt);
  worldAnim.t += dt;
  if (worldAnim.clouds) worldAnim.clouds.rotation.y += dt * 0.0025;
  for (const f of worldAnim.birds) {
    f.a += dt * f.sp;
    f.g.position.set(f.cx + Math.cos(f.a) * f.r, f.h + Math.sin(f.a * 3) * 4, f.cz + Math.sin(f.a) * f.r);
    f.g.rotation.y = -f.a;
    f.g.children.forEach((b, i) => { b.rotation.z = Math.sin(worldAnim.t * 6 + i) * 0.35; });
  }
}

// ───────────────────────── Autos ─────────────────────────
const carModels = {};
async function loadCars(onProgress) {
  const loader = new GLTFLoader();
  let done = 0;
  await Promise.all(CARS.map(async (c) => {
    const gltf = await loader.loadAsync(`./export/car_${c.id}.glb`);
    gltf.scene.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; } });
    bakeCarSpace(gltf.scene);
    carModels[c.id] = gltf.scene;
    gltf.scene.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) if (DETAIL_RE.test(m.name) && !/White/.test(m.name)) c.detail = /Stripe/.test(m.name) ? 'Franjas' : 'Techo'; });
    done += 1; onProgress(done / CARS.length);
  }));
}

const DETAIL_RE = /^Mat_(Stripe|Roof)/;          // franjas o techo: el segundo color de cada auto
function paintCar(obj, color, detail) {
  obj.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const out = mats.map((m) => {
      const body = m.name.startsWith('Mat_Body_Primary');
      const det = detail && DETAIL_RE.test(m.name) && !/White/.test(m.name);   // la franja blanca de contorno se queda blanca
      if (!body && !det) return m;
      const c = m.userData.paintable ? m : m.clone(); c.userData.paintable = true; c.color.set(body ? color : detail); return c;
    });
    o.material = Array.isArray(o.material) ? out : out[0];
  });
}

// Estado del auto (0 nuevo … 1 viejo y embarrado), fijo por modelo + pintura para que todos lo vean igual
function wearOf(id, paint) { let h = 7; for (const ch of `${id}${paint}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return (h % 1000) / 1000; }
function makeCarObject(id, paint, detail, look) {
  const obj = carModels[id].clone(true);
  if (paint) paintCar(obj, paint, detail);
  applyLook(obj, id, carModels[id], look);
  grimeCar(obj, wearOf(id, paint));
  obj.rotation.order = 'YXZ';                                         // cabeceo local en los saltos
  const find = (prefix) => { let hit = null; obj.traverse((o) => { if (!hit && o.name.startsWith(prefix)) hit = o; }); return hit; };
  const wheels = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'].map(find);
  wheels.forEach((w) => { if (w) w.rotation.order = 'YXZ'; });
  const box = new THREE.Box3().setFromObject(obj);
  // Llamas de nitro en los escapes
  const flames = [];
  for (const s of [-1, 1]) { const f = nitroFlame(); f.position.set(s * 0.55, 0.34, box.min.z + 0.08); f.visible = false; obj.add(f); flames.push(f); }
  // Piezas sueltas (carrocería, ruedas, puertas…) que salen volando al explotar
  const root = obj.children.find((o) => o.name.startsWith('Car_')) || obj.children[0];
  const parts = [...root.children];
  parts.forEach((p) => { p.userData.home = { p: p.position.clone(), r: p.rotation.clone() }; });
  // Pilotos traseros propios de cada auto: rojo tenue al circular, rojo intenso al frenar
  const tail = [];
  obj.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const out = mats.map((m) => {
      if (!m.name.startsWith('Mat_Taillight')) return m;
      const c = m.clone(); c.color.set('#5a0d08'); c.emissive.set('#ff1e10'); c.emissiveIntensity = 0.6; tail.push(c); return c;
    });
    o.material = Array.isArray(o.material) ? out : out[0];
  });
  const size = box.getSize(new THREE.Vector3());
  return { obj, wheels, flames, parts, tail, rearZ: box.min.z, hx: size.x * 0.46, hz: size.z * 0.47 };
}

// kind: 'local' (tú), 'bot' (IA; la simula el anfitrión) o 'net' (otro jugador; llega por la red)
class Racer {
  constructor(name, carDef, kind = 'local', id = 'solo', paint = '#d8322b', detail = null, look = null) {
    this.name = name; this.def = carDef; this.kind = kind; this.id = id; this.paint = paint;
    this.isPlayer = kind === 'local'; this.human = kind !== 'bot'; this.sim = kind === 'local';
    this.kills = 0; this.driftTime = 0;
    const parts = makeCarObject(carDef.id, paint, detail, look);
    Object.assign(this, parts);
    this.lane = (Math.random() - 0.5) * 8;
    this.shieldMesh = props.escudo ? props.escudo.clone(true) : new THREE.Mesh(SHIELD_GEO, SHIELD_MAT);
    if (!props.escudo) { this.shieldMesh.scale.set(1.6, 1.15, 2.8); this.shieldMesh.position.y = 0.7; }
    this.shieldMesh.visible = false;
    this.iceMesh = new THREE.Mesh(ICE_GEO, ICE_MAT); this.iceMesh.scale.set(this.hx * 1.5, 0.95, this.hz * 1.25); this.iceMesh.position.y = 0.6;
    this.iceMesh.visible = false; this.obj.add(this.iceMesh); this.frozen = 0; this.turbo = 0; this.rolling = 0;
    this.obj.add(this.shieldMesh);
    this.skill = 0.9 + Math.random() * 0.08;
  }

  place(x, z, yaw) {
    for (const p of this.parts) { p.position.copy(p.userData.home.p); p.rotation.copy(p.userData.home.r); p.userData.v = null; }
    this.obj.visible = true;
    Object.assign(this, { x, z, yaw, vx: 0, vz: 0, speed: 0, nitro: 0.3, lap: 0, wrecked: 0, ghost: 0, yawRate: 0, t: main.nearest(x, z).t, prevT: null, cps: new Set(),
      finished: false, finishTime: null, lapStart: 0, bestLap: null, offTrack: false, drifting: false, stuck: 0, wheelSpin: 0, steer: 0,
      onSecret: null, shake: 0, y: 0, vy: 0, air: false, onRamp: false, spin: 0, spinDir: 1, weapon: null, weaponWait: 0, shield: 0, oilSafe: 0 });
    this.prevT = this.t;
    this.obj.position.set(x, 0, z); this.obj.rotation.set(0, yaw, 0);
  }

  get progress() { return this.lap + (this.t > 0.95 && this.lap === 0 ? this.t - 1 : this.t); }
}

// ───────────────────────── Física arcade ─────────────────────────
function locate(x, z) {
  let best = null;
  for (const p of allPaths) {
    const n = p.nearest(x, z);
    const inside = n.d - p.hw;
    if (!best || inside < best.inside) best = { ...n, path: p, inside };
  }
  return best;
}

// Nitro de 4 niveles por timing (estilo arcade):
//  1 toque → AMARILLO · 2º toque fuera de la zona azul → NARANJA · 2º toque en la zona azul → AZUL (perfecto)
//  doble toque rápido con la barra al 100 % → MORADO (shockwave)
// Llama de nitro: núcleo blanco azulado, cono exterior del color del nivel que se desvanece, diamantes de choque y brillo en la boca
const FLAME_TEX = (() => {
  const c = document.createElement('canvas'); c.width = 4; c.height = 128; const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 128);                  // arriba = punta (transparente), abajo = boca (intenso)
  gr.addColorStop(0, '#000'); gr.addColorStop(0.55, '#555'); gr.addColorStop(0.9, '#fff'); gr.addColorStop(1, '#fff');
  g.fillStyle = gr; g.fillRect(0, 0, 4, 128); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
const GLOW_TEX = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, '#fff'); gr.addColorStop(0.3, '#999'); gr.addColorStop(1, '#000');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
function nitroFlame() {
  const add = (color) => ({ color, map: FLAME_TEX, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const cone = (rad, len, seg, mat) => { const g = new THREE.ConeGeometry(rad, len, seg, 1, true); g.translate(0, len / 2, 0); const m = new THREE.Mesh(g, mat); m.rotation.x = -Math.PI / 2; return m; };
  const f = new THREE.Group();
  const outerMat = new THREE.MeshBasicMaterial(add('#39c2ff'));
  const outer = cone(0.2, 1.3, 10, outerMat); const inner = cone(0.1, 0.75, 8, new THREE.MeshBasicMaterial(add('#e8f7ff')));
  const dMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
  const diamonds = [0.32, 0.62, 0.9].map((z) => { const d = new THREE.Mesh(new THREE.OctahedronGeometry(0.06, 0), dMat); d.position.z = -z; d.scale.z = 1.8; return d; });
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: GLOW_TEX, color: '#39c2ff', blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  glow.scale.setScalar(0.75); glow.position.z = -0.05;
  f.add(outer, inner, ...diamonds, glow);
  f.userData.set = (nt) => {
    const k = nt.flame; const flick = 0.85 + Math.random() * 0.3;
    outerMat.color.set(nt.color); glow.material.color.set(nt.color);
    outer.scale.set(k * 0.9, k * flick, k * 0.9); inner.scale.set(k, k * (0.8 + Math.random() * 0.4), k);
    diamonds.forEach((d, i) => { d.position.z = -(0.3 + i * 0.3) * k * flick; d.visible = Math.random() > 0.15; });
    glow.scale.setScalar(0.6 * k + Math.random() * 0.15);
  };
  return f;
}

const NITRO_TIERS = {
  yellow: { name: 'AMARILLO', color: '#ffd23f', force: 9, top: 1.08, fov: 70, flame: 1.0, burn: 0.12, time: 2.0 },
  orange: { name: 'NARANJA', color: '#ff8a1f', force: 16, top: 1.12, fov: 74, flame: 1.35, burn: 0.24, time: 2.2 },
  blue: { name: 'AZUL', color: '#39c2ff', force: 16, top: 1.12, fov: 76, flame: 1.45, burn: 0.2, time: 2.4, perfect: true },
  purple: { name: 'MORADO', color: '#b45cff', force: 20, top: 1.18, fov: 80, flame: 1.9, burn: 0.34, time: 3.0, perfect: true, immune: true, accelX: 2 },
};
const NITRO_SWEEP = 1.1;                 // s que tarda el cursor en recorrer la barra
const PERFECT_ZONE = [0.58, 0.78];       // zona azul (fracción del recorrido del cursor)
const DOUBLE_TAP = 0.28;                 // s entre toques para el morado

// Gestiona los toques de nitro de un piloto
function nitroInput(c, tap, now) {
  if (!tap) return;
  const b = c.boost;
  // morado: el 2º toque llega muy rápido y el primero se hizo con la barra llena (el amarillo ya gastó un poco)
  if (b && b.tier === 'yellow' && b.fromFull && now - c.lastTap < DOUBLE_TAP) {
    startBoost(c, 'purple');
  } else if (!b && c.nitro > 0.08) {
    startBoost(c, 'yellow');
    c.boost.fromFull = c.nitro >= 0.999;
  } else if (b && b.tier === 'yellow' && !b.upgraded) {
    const k = b.sweep / NITRO_SWEEP;
    startBoost(c, k >= PERFECT_ZONE[0] && k <= PERFECT_ZONE[1] ? 'blue' : 'orange');
  }
  c.lastTap = now;
}

function startBoost(c, tier) {
  const t = NITRO_TIERS[tier];
  c.boost = { tier, left: t.time, sweep: 0, upgraded: tier !== 'yellow' };
  if (c.drift) {
    // salida catapulta: la velocidad se alinea al instante con el morro
    const sp = Math.hypot(c.vx, c.vz);
    c.vx = Math.sin(c.yaw) * sp; c.vz = Math.cos(c.yaw) * sp;
    c.exitGrip = 0.4;
  }
  c.drift = null;                                                    // el nitro cancela el derrape al instante
  if (c.isPlayer) {
    sfx.nitroStart(tier === 'yellow' ? 1 : tier === 'purple' ? 3 : 2);
    if (tier === 'blue') mid('¡NITRO PERFECTO!', 'AZUL', '#39c2ff', 1.1);
    if (tier === 'purple') mid('¡SHOCKWAVE!', 'MORADO', '#b45cff', 1.3);
  }
}

// Marchas (km/h a los que cambia): solo para el sonido del motor
const GEAR_KMH = [0, 40, 75, 110, 150, 195, 999];
// Pacejka simplificada (0..1): sube rápido hasta ~8° de deriva y luego cae suave, sin desplomarse
const tyreGrip = (slip) => Math.sin(1.5 * Math.atan(10 * Math.abs(slip)));
const ACCEL_K = 0.62;                    // escala del empuje del motor (más bajo = aceleración más progresiva)
const DRIFT_DRAG = 4.5;                  // m/s² que se pierden al derrapar (con el ángulo máximo, 1,5 veces)
const DRIFT_MIN_SPEED = 0.35;            // fracción de la velocidad máxima para poder derrapar
// Ángulo de derrape controlado por el jugador (rad): entra suave, crece manteniendo A/D hacia la curva,
// se relaja al soltar y baja rápido con contravolante. Tope de 40° para que nunca haya trompo.
const DRIFT_ANGLE = { start: 0.1, max: 0.55, rest: 0.28, min: 0.08, grow: 0.42, relax: 0.35, counter: 1.3 };   // ~31° de cruce máximo

function stepCar(c, inp, dt) {
  if (c.air) return stepAir(c, inp, dt);
  const s = c.def;
  const fx = Math.sin(c.yaw); const fz = Math.cos(c.yaw);
  const rx = -Math.cos(c.yaw); const rz = Math.sin(c.yaw);          // derecha del auto
  let vf = c.vx * fx + c.vz * fz;
  let vl = c.vx * rx + c.vz * rz;
  const speed = Math.hypot(c.vx, c.vz);
  const slip = speed > 3 ? Math.atan2(vl, Math.abs(vf)) : 0;
  const baseTop = s.max * (c.isPlayer ? 1 : c.skill);
  c.steer = lerp(c.steer, inp.steer, 1 - Math.exp(-9 * dt));
  const spinning = c.spin > 0;                                        // trompo por aceite o barril
  if (spinning) c.spin -= dt;

  // ── Nitro ──
  const b = c.boost;
  if (b) {
    const t = NITRO_TIERS[b.tier];
    b.left -= dt; b.sweep += dt;
    c.nitro = Math.max(0, c.nitro - t.burn * dt);
    if (b.left <= 0 || c.nitro <= 0) c.boost = null;
  }
  const nt = c.boost ? NITRO_TIERS[c.boost.tier] : null;
  const boosting = !!nt && vf > 4;
  c.boosting = boosting; c.tier = c.boost ? c.boost.tier : null;
  const perfect = boosting && nt.perfect;
  const offPenalty = c.offTrack && !perfect ? 0.55 : 1;

  // ── Derrape: un toque de freno girando lo activa; otro toque, el nitro o enderezar lo cancela ──
  if (inp.hbTap) {
    if (c.drift) c.drift = null;
    else if (Math.abs(c.steer) > 0.1 && vf > baseTop * DRIFT_MIN_SPEED && !boosting && !spinning) c.drift = { dir: Math.sign(c.steer), straight: 0, angle: DRIFT_ANGLE.start };
  }
  if (c.drift) {
    c.drift.straight = Math.abs(inp.steer) < 0.05 ? c.drift.straight + dt : 0;
    if (vf < baseTop * 0.25 || c.drift.straight > 1.2) c.drift = null;   // soltar abre la curva; mucho rato suelto, termina
  }
  const drifting = !!c.drift;
  // limitador en derrape según el manejo: los coches con más agarre conservan más velocidad (75 %–85 %)
  const driftGov = 0.6 + 0.1 * clamp((s.grip - 6) / 2.6, 0, 1);   // derrapando vas al 60–70 % de la punta
  if (c.rampBoost > 0) c.rampBoost -= dt;
  const top = baseTop * offPenalty * (boosting ? nt.top : 1) * (c.rampBoost > 0 ? 1.12 : 1) * (c.turbo > 0 ? 1.22 : 1) * (c.frozen > 0 ? 0.1 : 1) * (drifting && !perfect ? driftGov : 1);

  // ── Motor: arranque explosivo que se suaviza al acercarse al tope ──
  if (inp.throttle && vf < top && !spinning) {
    let drive = s.acc * ACCEL_K * Math.max(0, 1 - Math.max(0, vf) / top) ** 0.6;
    if (boosting) drive = drive * (nt.accelX || 1) + nt.force;
    if (c.turbo > 0) drive += 14;
    vf += drive * dt;
  }
  // Por encima del tope (tras el nitro) se pierde la inercia poco a poco, no de golpe
  if (vf > top) vf -= ((vf - top) * 0.55 + 0.8) * dt;
  // Freno con ABS (S)
  if (inp.reverse) { if (vf > 1) vf -= 28 * dt; else vf = Math.max(vf - 9 * dt, -16); }
  c.braking = (inp.reverse && vf > 1) || (inp.handbrake && !c.drift);
  if (!inp.throttle && !inp.reverse) vf -= Math.sign(vf) * Math.min(Math.abs(vf), (2 + Math.abs(vf) * 0.03) * dt);
  // Freno puro: mantener el freno sin derrapar
  if (inp.handbrake && !drifting) vf -= Math.sign(vf) * Math.min(Math.abs(vf), 26 * dt);

  if (drifting) {
    // ── Derrape asistido: el ángulo lo controla el jugador con A/D; trayectoria y morro van por separado ──
    const along = c.steer * c.drift.dir;                             // + hacia la curva, − contravolante
    const D = DRIFT_ANGLE; const dr = c.drift;
    if (along > 0.3) dr.angle = Math.min(D.max, dr.angle + D.grow * dt);
    else if (along < -0.3) dr.angle = Math.max(D.min, dr.angle - D.counter * dt);
    else dr.angle = lerp(dr.angle, D.rest, 1 - Math.exp(-D.relax * 3 * dt));
    if (along < -0.3 && dr.angle <= D.min + 0.005) { c.drift = null; c.exitGrip = 0.4; }   // enderezado del todo: termina
    const angle = dr.angle;
    // a más ángulo, curva más cerrada; a más velocidad, más abierta
    const turn = s.turn * (1 - 0.3 * Math.min(1, vf / s.max)) * (0.55 + 0.6 * angle / D.max) * dr.dir;   // a tope ≈ el giro normal a fondo, no más
    let velYaw = Math.atan2(c.vx, c.vz) - turn * dt;
    // asistencia de trayectoria: empuja suave hacia la dirección de la pista para no comerse el muro exterior
    if (c.trackYaw != null) { let d = c.trackYaw - velYaw; d = Math.atan2(Math.sin(d), Math.cos(d)); velYaw += clamp(d, -0.4, 0.4) * 0.9 * dt; }
    const wantYaw = velYaw - dr.dir * angle;                         // el morro apunta hacia dentro de la curva
    let dyaw = wantYaw - c.yaw; dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    c.yawRate = dyaw * (1 - Math.exp(-6 * dt)) / dt;   // el morro se cruza progresivo, sin latigazo
    c.yaw += c.yawRate * dt;
    let spd = Math.max(0, Math.hypot(vf, vl));                       // la velocidad sigue la trayectoria, no el morro
    if (spd > top) spd = lerp(spd, top, 1 - Math.exp(-2.4 * dt));   // derrapar cuesta velocidad (limitador)
    spd = Math.max(baseTop * 0.45, spd - DRIFT_DRAG * (0.5 + angle / D.max) * dt);   // y el roce de lado frena más cuanto más cruzado
    c.vx = Math.sin(velYaw) * spd; c.vz = Math.cos(velYaw) * spd;
    c.exitGrip = 0.35;
    c.drifting = true;
    c.nitro = Math.min(1, c.nitro + dt * 0.3 * (angle / DRIFT_ANGLE.max));   // más ángulo y más tiempo, más nitro
  } else {
    // ── Conducción normal con agarre ──
    c.exitGrip = Math.max(0, (c.exitGrip || 0) - dt);               // al salir del derrape, agarre extra: sales disparado
    const latGrip = s.grip * 3.2 * (c.exitGrip > 0 ? 3 : 1) * (boosting ? 1.15 : 1) * (c.offTrack && !perfect ? 0.7 : 1) * (spinning ? 0.12 : 1);
    const gripFactor = speed > 3 ? Math.max(0.7, tyreGrip(slip)) : 1;   // girar sin el botón no derrapa: el auto agarra
    vl -= Math.sign(vl) * Math.min(Math.abs(vl), gripFactor * latGrip * dt);
    c.vx = fx * vf + rx * vl; c.vz = fz * vf + rz * vl;
    const steerGain = Math.min(1, Math.abs(vf) / 6) * (1 - 0.2 * Math.min(1, Math.abs(vf) / s.max));
    let targetRate = -c.steer * s.turn * steerGain * Math.sign(vf || 1);
    targetRate -= slip * 2.6;                                         // alinea el morro con la marcha
    c.yawRate = spinning ? c.spinDir * 14 * (c.spin / SPIN_TIME) : lerp(c.yawRate || 0, targetRate, 1 - Math.exp(-7 * dt));   // trompo: ~1 vuelta
    c.yaw += c.yawRate * dt;
    c.drifting = false;                                                // humo, aviso y nitro de derrape solo con el botón
  }
  c.x += c.vx * dt; c.z += c.vz * dt;
  return trackLimits(c);
}

// En el aire: sin agarre ni motor; algo de giro y gravedad
function stepAir(c, inp, dt) {
  c.vy -= 22 * dt; c.y += c.vy * dt;
  const b = c.boost;
  if (b) { b.left -= dt; b.sweep += dt; if (b.left <= 0) c.boost = null; }
  c.steer = lerp(c.steer, inp.steer, 1 - Math.exp(-9 * dt));
  if (c.spin > 0) { c.spin -= dt; c.yaw += c.spinDir * 14 * (c.spin / SPIN_TIME) * dt; } else c.yaw -= c.steer * 0.5 * dt;
  c.drift = null; c.drifting = false; c.yawRate = 0;
  if (c.y <= 0) {
    c.y = 0; c.air = false;
    if (c.fromRamp) { c.fromRamp = false; c.rampBoost = 2; }
    if (c.vy < -5) {
      c.shake = Math.min(1, c.shake - c.vy * 0.05);
      if (c.isPlayer) sfx.crash(-c.vy * 0.4);
      puff(c.x, 0.4, c.z);
    }
    c.vy = 0;
  }
  c.x += c.vx * dt; c.z += c.vz * dt;
  return trackLimits(c);
}

function trackLimits(c) {
  // Límites de la pista (barreras)
  const loc = locate(c.x, c.z);
  c.offTrack = loc.d > loc.path.hw + 0.2;
  const limit = loc.path.hw + (loc.path === main ? 1.4 : 0.4) - CAR_HALF_WIDTH;
  if (loc.d > limit) {
    c.x = loc.qx + loc.nx * limit; c.z = loc.qz + loc.nz * limit;
    const vn = c.vx * loc.nx + c.vz * loc.nz;
    if (vn > 0) {
      c.vx -= loc.nx * vn * 1.5; c.vz -= loc.nz * vn * 1.5; c.vx *= 0.92; c.vz *= 0.92; c.shake = Math.min(1, c.shake + vn * 0.05);
      c.yawRate = (c.yawRate || 0) * 0.5;
      if (c.isPlayer && vn > 4) sfx.crash(vn);
    }
  }
  c.onSecret = loc.path === main ? null : secrets.find((s2) => s2.path === loc.path);
  { const tg = loc.path.tangentAt(loc.t); c.trackYaw = Math.atan2(tg.x, tg.z); }
  c.speed = c.vx * Math.sin(c.yaw) + c.vz * Math.cos(c.yaw);
  return loc;
}

// Caja de cada auto vista desde arriba: rectángulo orientado (medio ancho hx, medio largo hz)
function carOverlap(a, b) {
  const dx = b.x - a.x; const dz = b.z - a.z;
  if (dx * dx + dz * dz > 49) return null;                          // lejos: ni se miran
  const ax = [[Math.sin(a.yaw), Math.cos(a.yaw)], [-Math.cos(a.yaw), Math.sin(a.yaw)], [Math.sin(b.yaw), Math.cos(b.yaw)], [-Math.cos(b.yaw), Math.sin(b.yaw)]];
  const rad = (c, [x, z]) => c.hz * Math.abs(Math.sin(c.yaw) * x + Math.cos(c.yaw) * z) + c.hx * Math.abs(-Math.cos(c.yaw) * x + Math.sin(c.yaw) * z);
  let best = null;
  for (const n of ax) {
    const dist = dx * n[0] + dz * n[1];
    const over = rad(a, n) + rad(b, n) - Math.abs(dist);
    if (over <= 0) return null;                                     // hay un eje que los separa: no se tocan
    if (!best || over < best.over) best = { over, nx: n[0] * Math.sign(dist || 1), nz: n[1] * Math.sign(dist || 1) };
  }
  return best;                                                      // normal de a hacia b y cuánto se meten
}

function collideCars(list) {
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const a = list[i]; const b = list[j];
      if (a.wrecked || b.wrecked || a.ghost > 0 || b.ghost > 0) continue;
      const dy = a.y - b.y;
      if (Math.abs(dy) > 0.5 && Math.abs(dy) < 2.2 && carOverlap(a, b)) {   // uno cae encima del otro desde una rampa
        const top = dy > 0 ? a : b; const under = top === a ? b : a;
        if (top.y > 0.5 && !under.air && under.sim) { wreck(under, top, false, 'ramp'); continue; }
      }
      if (Math.abs(dy) > 1.5) continue;
      const hit = carOverlap(a, b);
      if (!hit) continue;
      const { nx, nz, over } = hit;
      const closing = -((b.vx - a.vx) * nx + (b.vz - a.vz) * nz);
      // Derribo solo con embestida de verdad: nitro activo, sin derrapar, golpeando con el morro y con fuerza.
      const frontHit = (r, o) => { const d = Math.hypot(o.x - r.x, o.z - r.z) || 1; return (Math.sin(r.yaw) * (o.x - r.x) + Math.cos(r.yaw) * (o.z - r.z)) / d > 0.7; };
      const canWreck = (r, o) => r.human && r.boosting && !r.drift && frontHit(r, o);
      const rammer = canWreck(a, b) ? a : canWreck(b, a) ? b : null;
      const victim = rammer === a ? b : a;
      if (rammer && closing > 8 && victim.sim && wreck(victim, rammer)) continue;   // con escudo o morado rebota
      if (!a.sim && !b.sim) continue;                                    // dos autos remotos: lo resuelven sus dueños
      // separar: cada uno sale por su lado (si el otro es remoto, me aparto yo entero)
      const share = a.sim && b.sim ? 0.5 : 1;
      if (a.sim) { a.x -= nx * over * share; a.z -= nz * over * share; }
      if (b.sim) { b.x += nx * over * share; b.z += nz * over * share; }
      const rel = (b.vx - a.vx) * nx + (b.vz - a.vz) * nz;
      if (rel < 0) {
        // empujón: quien llega con nitro (sin llegar a derribar) arrastra al otro con fuerza
        const shove = (r) => (r && r.boosting ? 1.7 : 1);
        const imp = rel * (a.sim && b.sim ? 0.55 : 1.1);   // choque casi inelástico: se reparten la velocidad
        if (a.sim) { const k = shove(b === rammer || b.boosting ? b : null); a.vx += nx * imp * k; a.vz += nz * imp * k; a.shake = Math.min(1, 0.3 - rel * 0.05); a.yawRate += (Math.random() - 0.5) * (b.boosting ? 3 : 1.2); }
        if (b.sim) { const k = shove(a === rammer || a.boosting ? a : null); b.vx -= nx * imp * k; b.vz -= nz * imp * k; b.shake = Math.min(1, 0.3 - rel * 0.05); b.yawRate += (Math.random() - 0.5) * (a.boosting ? 3 : 1.2); }
        if ((a.isPlayer || b.isPlayer) && rel < -2) sfx.crash(-rel);
      }
    }
  }
}

// Progreso por vueltas (los atajos cuentan como el tramo que saltan)
function updateProgress(c, loc, now) {
  let t = loc.t;
  if (c.onSecret) t = lerp(c.onSecret.ta, c.onSecret.tb, loc.t);
  c.t = t;
  for (const cp of CHECKPOINTS) if (Math.abs(t - cp) < 0.02) c.cps.add(cp);
  const crossed = c.prevT > 0.85 && t < 0.15;
  if (crossed) {
    if (c.lap === 0) { c.lap = 1; c.lapStart = now; c.cps.clear(); }
    else if (c.cps.size === CHECKPOINTS.length) {
      const lapTime = now - c.lapStart;
      c.bestLap = c.bestLap == null ? lapTime : Math.min(c.bestLap, lapTime);
      c.lapStart = now; c.cps.clear(); c.lap += 1;
      if (c.lap > LAPS && !c.finished) { c.finished = true; c.finishTime = now; }
      if (c.isPlayer && !c.finished) {
        if (c.lap === LAPS) mid('ÚLTIMA VUELTA', `${LAPS}/${LAPS}`, '#ffb347', 1.6); else toast(`VUELTA ${c.lap}/${LAPS} · ${fmtTime(lapTime)}`, '#eef2f8', null, 2);
        sfx.lap();
      }
    }
  }
  c.prevT = t;
}

// ───────────────────────── Pilotos IA ─────────────────────────
function aiInput(c, dt) {
  const speed = Math.max(0, c.speed);
  const ahead = (14 + speed * 0.6) / main.length;
  const target = main.pointAt(c.t + ahead);
  const tan = main.tangentAt(c.t + ahead);
  c.lane = clamp(c.lane + (Math.random() - 0.5) * dt * 3, -5, 5);
  avoidObstacles(c, speed);
  target.addScaledVector(new THREE.Vector3(-tan.z, 0, tan.x), c.lane);
  const dx = target.x - c.x; const dz = target.z - c.z;
  const fx = Math.sin(c.yaw); const fz = Math.cos(c.yaw); const rx = -Math.cos(c.yaw); const rz = Math.sin(c.yaw);
  const steer = clamp(Math.atan2(dx * rx + dz * rz, dx * fx + dz * fz) * 2.2, -1, 1);
  // varias muestras: en una chicane las tangentes de los extremos coinciden aunque haya curvas entre medias
  const t1 = main.tangentAt(c.t); let bend = 0;
  for (const k of [0.4, 0.8, 1.2]) bend = Math.max(bend, Math.acos(clamp(t1.dot(main.tangentAt(c.t + (20 + speed * k) / main.length)), -1, 1)));
  const want = c.def.max * c.skill * (1 - Math.min(0.58, bend * 0.8));
  if (speed < 2 && c.started) c.stuck += dt; else c.stuck = 0;
  if (c.stuck > 2.5) respawn(c);
  // IA: toca nitro en rectas; a veces un segundo toque (naranja, o azul si cae en la zona)
  const nitroTap = bend < 0.12 && ((!c.boost && c.nitro > 0.4) || (c.boost && c.boost.tier === 'yellow' && !c.boost.upgraded && c.boost.sweep > 0.5 && Math.random() < 0.05));
  return { throttle: speed < want, reverse: speed > want + 6, steer, handbrake: false, nitroTap, fireTap: aiWantsToFire(c, dt) };
}

function respawn(c, back = 0) {
  const t = c.t - back / main.length;
  const p = main.pointAt(t); const tan = main.tangentAt(t);
  c.x = p.x; c.z = p.z; c.yaw = Math.atan2(tan.x, tan.z); c.vx = c.vz = 0; c.yawRate = 0; c.stuck = 0;
  c.y = 0; c.vy = 0; c.air = false; c.onRamp = false; c.spin = 0;
}

// ───────────────────────── Derribos con nitro ─────────────────────────
function wreck(victim, attacker, quiet = false, how = 'ram') {
  if (protectedFrom(victim)) return false;
  wreckFx(victim, attacker, quiet, how);
  netEvent({ k: 'wreck', v: victim.id, a: attacker.id, how, quiet });
  return true;
}

// Efecto del derribo (en todos los clientes): piezas volando, marcador, avisos
function wreckFx(victim, attacker, quiet, how) {
  victim.wrecked = 2.6; victim.spin = 0; victim.air = false; victim.y = victim.vy = 0; victim.shield = 0; victim.obj.rotation.x = 0; victim.vx = victim.vz = 0; victim.boosting = false; victim.boost = null; victim.drift = null;
  victim.flames.forEach((f) => { f.visible = false; });
  const lfx = Math.sin(victim.yaw); const lfz = Math.cos(victim.yaw);
  const push = (attacker.vx * lfx + attacker.vz * lfz) * 0.35;      // empuje en el eje del coche
  for (const p of victim.parts) {
    p.userData.v = new THREE.Vector3((Math.random() - 0.5) * 9, 5 + Math.random() * 8, push + (Math.random() - 0.5) * 8);
    p.userData.w = new THREE.Vector3((Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12);
  }
  if (!quiet || !victim.sim) { explode(victim.x, victim.z); if (nearPlayer(victim.x, victim.z)) sfx.explosion(); }
  if (attacker !== victim) attacker.kills += 1;
  if (victim.isPlayer) mid('¡TE DERRIBARON!', `${attacker === victim ? 'tu propia arma' : attacker.name} · ${HOW[how] || ''}`, '#ff5a4d', 1.6);
  if (attacker.sim && attacker !== victim) { attacker.nitro = Math.min(1, attacker.nitro + 0.25); attacker.shake = 1; }
  if (attacker.isPlayer && attacker !== victim) big('¡DERRIBO!', '#ffb347', '#1a0d02', 1.3);
  addFeed(attacker, victim, how);
}
const HOW = { ram: 'embestida', missile: 'misil', mine: 'mina' };

function updateWreck(c, dt) {
  c.wrecked -= dt;
  for (const p of c.parts) {
    const v = p.userData.v; if (!v) continue;
    v.y -= 20 * dt; p.position.addScaledVector(v, dt);
    p.rotation.x += p.userData.w.x * dt; p.rotation.y += p.userData.w.y * dt; p.rotation.z += p.userData.w.z * dt;
    if (p.position.y < 0.1) { p.position.y = 0.1; v.multiplyScalar(0.45); v.y = Math.abs(v.y) * 0.35; p.userData.w.multiplyScalar(0.6); }
  }
  if (c.wrecked <= 0) {
    for (const p of c.parts) { p.position.copy(p.userData.home.p); p.rotation.copy(p.userData.home.r); p.userData.v = null; }
    if (c.sim) respawn(c, 25);
    c.ghost = 1.8;                                                    // invulnerable y sin choques un rato
    c.wrecked = 0;
  }
}

// ───────────────────────── Botellas de nitro ─────────────────────────
const pickups = [];
function buildPickups() {
  if (props.nitro) {
    const spots = [];
    for (let k = 1; k < 16; k += 1) spots.push({ path: main, t: k / 16 + 0.012, lat: k % 2 ? 3.5 : -3.5 });
    for (const s of secrets) spots.push({ path: s.path, t: 0.5, lat: 0 });
    for (const sp of spots) {
      const p = sp.path.pointAt(sp.t); const tan = sp.path.tangentAt(sp.t);
      p.addScaledVector(new THREE.Vector3(-tan.z, 0, tan.x), sp.lat);
      const g = props.nitro.clone(true); g.scale.setScalar(1.25); g.position.set(p.x, 0, p.z);
      world.add(g); pickups.push({ g, x: p.x, z: p.z, cool: 0, base: 0 });
    }
    return;
  }
  const geo = new THREE.CylinderGeometry(0.45, 0.45, 1.2, 8);
  const capGeo = new THREE.CylinderGeometry(0.22, 0.3, 0.3, 8);
  const ringGeo = new THREE.TorusGeometry(1.1, 0.07, 6, 20);
  const mat = new THREE.MeshStandardMaterial({ color: '#2aa8ff', emissive: '#1a7fe0', emissiveIntensity: 1.2, flatShading: true, roughness: 0.4 });
  const capMat = flat('#d9dde3');
  const ringMat = new THREE.MeshBasicMaterial({ color: '#7fd4ff', transparent: true, opacity: 0.7 });
  const spots = [];
  for (let k = 1; k < 16; k += 1) spots.push({ path: main, t: k / 16 + 0.012, lat: k % 2 ? 3.5 : -3.5 });
  for (const s of secrets) spots.push({ path: s.path, t: 0.5, lat: 0 });
  for (const sp of spots) {
    const p = sp.path.pointAt(sp.t); const tan = sp.path.tangentAt(sp.t);
    p.addScaledVector(new THREE.Vector3(-tan.z, 0, tan.x), sp.lat);
    const g = new THREE.Group();
    const body = new THREE.Mesh(geo, mat); body.castShadow = true;
    const cap = new THREE.Mesh(capGeo, capMat); cap.position.y = 0.75;
    const ring = new THREE.Mesh(ringGeo, ringMat); ring.rotation.x = Math.PI / 2; ring.position.y = -0.4;
    g.add(body, cap, ring); g.position.set(p.x, 1.2, p.z);
    world.add(g);
    pickups.push({ g, x: p.x, z: p.z, cool: 0 });
  }
}

function updatePickups(dt, time) {
  for (const pk of pickups) {
    if (pk.cool > 0) { pk.cool -= dt; pk.g.visible = pk.cool <= 0; continue; }
    pk.g.rotation.y = time * 2; pk.g.position.y = (pk.base ?? 1.2) + Math.sin(time * 3 + pk.x) * 0.25;
    for (const r of racers) {
      if (!r.sim || r.wrecked || Math.hypot(r.x - pk.x, r.z - pk.z) > 3.2) continue;
      r.nitro = Math.min(1, r.nitro + 0.35);
      pk.cool = 8; pk.g.visible = false;
      netEvent({ k: 'pick', i: pickups.indexOf(pk) });
      if (r.isPlayer) { sfx.pickup(); toast('+ NITRO', '#39c2ff', 'nitro', 1.2); }
      break;
    }
  }
}

// ───────────────────────── Batalla: rampa, obstáculos y armas ─────────────────────────
// Posiciones en coordenadas del mapa, proyectadas sobre la pista (lat > 0: a la izquierda)
function onMain(x, z, lat = 0) {
  const t = main.nearest(x, z).t; const p = main.pointAt(t); const tan = main.tangentAt(t);
  return { t, x: p.x - tan.z * lat, z: p.z + tan.x * lat, yaw: Math.atan2(tan.x, tan.z) };
}
const RAMP = { at: [-225, -215], len: 9, h: 1.3 };
// Rampas pequeñas (5 m de ancho) a un lado de la pista: saltos opcionales
const SMALL_RAMPS = [[130, 402, -4], [440, -26, 4], [610, 140, -3.5], [460, 655, 3.5], [-30, 575, 3.5], [-250, 200, 3.5], [-120, -360, -3.5]];
const ramps = [];
const PILLAR_SPOTS = [];   // los pilares fijos se sustituyen por tornados que cruzan la pista
const tornadoes = []; let tornadoTimer = 5; let tornadoSeq = 0;
const TORNADO_R = 2.6;
const BARREL_SPOTS = [[60, 380, 4], [330, 360, -4], [600, 60, -3], [40, 560, 3], [-300, 380, -4]];
const WEAPON_ROWS = [0.1, 0.35, 0.6, 0.85];          // filas de 3 cajas a lo ancho
const WEAPONS = {
  missile: { name: 'MISIL', img: 'misil' }, mine: { name: 'MINA', img: 'mina' },
  oil: { name: 'ACEITE', img: 'aceite' }, shield: { name: 'ESCUDO', img: 'escudo' },
  turbo: { name: 'TURBO', img: 'turbo.svg' }, freeze: { name: 'CONGELAR', img: 'congelar.svg' }, bolt: { name: 'RAYO', img: 'rayo.svg' },
};
const iconSrc = (img) => `img/${img.includes('.') ? img : `${img}.png`}`;
const ROLL_TIME = 1.6;                    // s que gira la ruleta de la caja
// Qué sale en la caja según tu puesto: f = 0 líder … 1 último. Delante, defensa; atrás, armas para remontar.
function pickWeapon(c) {
  const order = standings(); const n = order.length; const f = n > 1 ? order.indexOf(c) / (n - 1) : 0;
  const w = { missile: 0.6 + 2.6 * f, mine: 3 - 2.4 * f, oil: 2.6 - 2 * f, shield: 2.4 - 1.4 * f, turbo: 0.3 + 2.4 * f, freeze: Math.max(0, f - 0.3) * 3.4, bolt: Math.max(0, f - 0.55) * 4.4 };
  let roll = Math.random() * Object.values(w).reduce((a, b) => a + b, 0);
  for (const [k, v] of Object.entries(w)) { roll -= v; if (roll <= 0) return k; }
  return 'missile';
}
const WEAPON_KINDS = Object.keys(WEAPONS);
const SPIN_TIME = 0.9;
const SHIELD_GEO = new THREE.IcosahedronGeometry(1, 1);
const ICE_GEO = new THREE.IcosahedronGeometry(1, 0);
const shards = [];
const SHARD_GEO = new THREE.BoxGeometry(0.28, 0.28, 0.28);
const SHARD_MATS = ['#ff8a1f', '#ffd23f', '#39c2ff', '#f2f2f2'].map((c) => new THREE.MeshBasicMaterial({ color: c, transparent: true }));
function boxBurst(b) {
  if (!nearPlayer(b.x, b.z, 120)) return;
  for (let i = 0; i < 12; i += 1) {
    const m = new THREE.Mesh(SHARD_GEO, SHARD_MATS[i % SHARD_MATS.length].clone());
    const a = (i / 12) * Math.PI * 2; const sp = 5 + Math.random() * 5;
    m.position.set(b.x, 1, b.z); world.add(m);
    shards.push({ m, vx: Math.cos(a) * sp, vy: 4 + Math.random() * 5, vz: Math.sin(a) * sp, life: 0.8, spin: Math.random() * 12 });
  }
}
function updateShards(dt) {
  for (let i = shards.length - 1; i >= 0; i -= 1) {
    const s = shards[i]; s.life -= dt; s.vy -= 18 * dt;
    s.m.position.x += s.vx * dt; s.m.position.y = Math.max(0.15, s.m.position.y + s.vy * dt); s.m.position.z += s.vz * dt;
    s.m.rotation.x += s.spin * dt; s.m.rotation.y += s.spin * dt; s.m.material.opacity = Math.min(1, s.life * 2.5);
    if (s.life <= 0) { world.remove(s.m); s.m.material.dispose(); shards.splice(i, 1); }
  }
}
const ICE_MAT = new THREE.MeshStandardMaterial({ color: '#bfeaff', emissive: '#3aa6d8', emissiveIntensity: 0.35, transparent: true, opacity: 0.55, flatShading: true, roughness: 0.15, metalness: 0.1, depthWrite: false });
const SHIELD_MAT = new THREE.MeshStandardMaterial({ color: '#5fd7ff', emissive: '#2aa8ff', emissiveIntensity: 0.9, transparent: true, opacity: 0.3, flatShading: true, depthWrite: false });
const solids = []; const barrelGroups = []; const boxes = []; const hazards = [];   // hazards: misiles, minas y manchas activas
let ramp = null;
const nearPlayer = (x, z, d = 120) => !!player && Math.hypot(player.x - x, player.z - z) < d;

function boxTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#ff8a1f'; g.fillRect(0, 0, 64, 64); g.strokeStyle = '#7a3300'; g.lineWidth = 6; g.strokeRect(3, 3, 58, 58);
  g.fillStyle = '#fff'; g.font = 'bold 44px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('?', 32, 35);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildBattle() {
  // Rampa: cuña de lado a lado de la pista
  const addRamp = (spot, w, len, h) => {
    const r = { ...spot, w, len, h };
    let rm;
    if (props.rampa) { rm = props.rampa.clone(true); rm.scale.set(w / 18, h / 1.3, len / 9); }
    else {
      const shape = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(len, 0), new THREE.Vector2(len, h)]);
      const rg = new THREE.ExtrudeGeometry(shape, { depth: w, bevelEnabled: false });
      rg.rotateY(-Math.PI / 2); rg.translate(w / 2, 0, 0);           // x del perfil → avance (z), extrusión → ancho (x)
      rm = new THREE.Mesh(rg, flat('#e8a33a'));
    }
    rm.position.set(r.x, 0, r.z); rm.rotation.y = r.yaw; rm.traverse((o) => { o.castShadow = o.receiveShadow = true; });
    world.add(rm); ramps.push(r);
    return r;
  };
  ramp = addRamp(onMain(...RAMP.at), MAIN_HALF_WIDTH * 2, RAMP.len, RAMP.h);
  for (const [x, z, lat] of SMALL_RAMPS) addRamp(onMain(x, z, lat), 5, 6, 1.0);
  // Pilares de hormigón con banda roja: hay que esquivarlos
  const pGeo = new THREE.CylinderGeometry(1.6, 1.9, 7, 6); const bGeo = new THREE.CylinderGeometry(1.9, 1.95, 0.9, 6);
  for (const [x, z, lat] of PILLAR_SPOTS) {
    const p = onMain(x, z, lat);
    let g;
    if (props.pilar) g = props.pilar.clone(true);
    else {
      g = new THREE.Group();
      const col = new THREE.Mesh(pGeo, flat('#b9b4aa')); col.position.y = 3.5;
      const band = new THREE.Mesh(bGeo, flat('#d8322b')); band.position.y = 1.4;
      g.add(col, band);
    }
    g.position.set(p.x, 0, p.z); g.traverse((o) => { o.castShadow = true; });
    world.add(g); solids.push({ x: p.x, z: p.z, r: 1.9 });
  }
  // Grupos de barriles explosivos
  const barGeo = new THREE.CylinderGeometry(0.6, 0.6, 1.3, 7); const ringGeo = new THREE.CylinderGeometry(0.63, 0.63, 0.18, 7);
  const barMat = flat('#c8322b', { emissive: '#3a0500' }); const ringMat = flat('#f0c43a');
  for (const [x, z, lat] of BARREL_SPOTS) {
    const c = onMain(x, z, lat); const group = { x: c.x, z: c.z, items: [] };
    for (const [ox, oz] of [[0, 0], [1.4, 0.5], [0.3, 1.5]]) {
      let m;
      if (props.barril) { m = props.barril.clone(true); m.rotation.y = Math.random() * 6; m.position.set(c.x + ox - 0.6, 0, c.z + oz - 0.6); }
      else {
        m = new THREE.Group();
        const ring = new THREE.Mesh(ringGeo, ringMat); ring.position.y = 0.25;
        m.add(new THREE.Mesh(barGeo, barMat), ring);
        m.position.set(c.x + ox - 0.6, 0.65, c.z + oz - 0.6);
      }
      m.traverse((o) => { o.castShadow = true; });
      world.add(m); group.items.push({ mesh: m, x: m.position.x, z: m.position.z, alive: true, cool: 0 });
    }
    barrelGroups.push(group);
  }
  // Cajas de armas
  const bxGeo = new THREE.BoxGeometry(1.5, 1.5, 1.5);
  const bxMat = new THREE.MeshStandardMaterial({ map: boxTexture(), emissive: '#ff6a00', emissiveIntensity: 0.35, roughness: 0.6 });
  for (const t of WEAPON_ROWS) {
    for (const lat of [-5, 0, 5]) {
      const p = main.pointAt(t); const tan = main.tangentAt(t);
      const g = props.caja_arma ? props.caja_arma.clone(true) : new THREE.Mesh(bxGeo, bxMat); g.traverse((o) => { o.castShadow = true; });
      g.position.set(p.x - tan.z * lat, 1.3, p.z + tan.x * lat);
      world.add(g); boxes.push({ g, x: g.position.x, z: g.position.z, cool: 0 });
    }
  }
}

// Tornado: embudo facetado de anillos que giran a distinta velocidad, con polvo en la base
// Vetas de viento: bandas diagonales semitransparentes que giran con el embudo
const TORNADO_ALPHA = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  g.fillStyle = '#3a3a3a'; g.fillRect(0, 0, 128, 128);
  for (let k = 0; k < 14; k += 1) { g.strokeStyle = `rgba(255,255,255,${0.35 + hash(k, 5) * 0.6})`; g.lineWidth = 3 + hash(k, 6) * 9; const x = hash(k, 7) * 128; g.beginPath(); g.moveTo(x - 64, 128); g.lineTo(x + 64, 0); g.stroke(); g.beginPath(); g.moveTo(x + 64, 128); g.lineTo(x + 192, 0); g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
})();
function tornadoMesh() {
  // Embudo continuo: cada anillo sigue el mismo perfil (fino abajo, ancho arriba) y se solapa con el siguiente
  const g = new THREE.Group();
  const prof = (y) => 0.5 + Math.pow(y / 24, 1.8) * 8.5;
  const rings = [];
  for (let k = 0; k < 8; k += 1) {
    const y0 = k * 3; const y1 = y0 + 3.6;
    const m = new THREE.Mesh(new THREE.CylinderGeometry(prof(y1), prof(y0), y1 - y0, 14, 2, true),
      new THREE.MeshStandardMaterial({ color: k % 2 ? '#9b958c' : '#aaa399', transparent: true, opacity: 0.75 - k * 0.04, alphaMap: TORNADO_ALPHA, flatShading: true, roughness: 1, side: THREE.DoubleSide, depthWrite: false }));
    m.position.y = (y0 + y1) / 2; m.userData.k = k; m.userData.spin = 2.8 - k * 0.2; rings.push(m); g.add(m);
  }
  // polvo levantado en la base
  const dust = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 4.4, 1.8, 12, 1, true), new THREE.MeshStandardMaterial({ color: '#8a7458', transparent: true, opacity: 0.5, alphaMap: TORNADO_ALPHA, roughness: 1, side: THREE.DoubleSide, depthWrite: false }));
  dust.position.y = 0.8; g.add(dust); rings.push(dust); dust.userData.spin = 1.4; dust.userData.k = 0;
  const debris = [];
  for (let k = 0; k < 10; k += 1) {
    const d = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.25, 0.5), flat(k % 3 ? '#6b4a32' : '#4c7f35'));
    d.userData = { a: k * 0.63, r: 2.5 + (k % 4), h: 1 + (k % 5) * 2.2, s: 3 + (k % 3) }; debris.push(d); g.add(d);
  }
  g.userData = { rings, debris };
  return g;
}
function spawnTornado(ev) {
  const mesh = tornadoMesh(); mesh.position.set(ev.x, 0, ev.z); mesh.scale.setScalar(0.01); world.add(mesh);
  tornadoes.push({ ...ev, mesh, t: 0, cx: ev.x, cz: ev.z });
}
function updateTornadoes(dt, racing) {
  // El anfitrión decide cuándo y dónde aparecen (cerca de un piloto, por delante) y se lo cuenta al resto
  if (racing && amHost()) {
    tornadoTimer -= dt;
    if (tornadoTimer <= 0) {
      tornadoTimer = 7 + Math.random() * 6;
      const alive = racers.filter((r) => !r.wrecked);
      const who = alive[Math.floor(Math.random() * alive.length)];
      if (who) {
        const t = who.t + (70 + Math.random() * 70) / main.length;
        const p = main.pointAt(t); const tan = main.tangentAt(t); const side = Math.random() < 0.5 ? -1 : 1;
        const lx = -tan.z; const lz = tan.x; const sp = 3 + Math.random() * 1.5;
        const ev = { k: 'tornado', id: `${net.id}-t${tornadoSeq++}`, x: p.x + lx * side * 20, z: p.z + lz * side * 20, vx: -lx * side * sp, vz: -lz * side * sp, life: 40 / sp };
        spawnTornado(ev); netEvent(ev);
      }
    }
  }
  for (let i = tornadoes.length - 1; i >= 0; i -= 1) {
    const tw = tornadoes[i]; tw.t += dt;
    tw.cx = tw.x + tw.vx * tw.t + Math.sin(tw.t * 1.7) * 1.2; tw.cz = tw.z + tw.vz * tw.t + Math.cos(tw.t * 1.3) * 1.2;
    const grow = Math.min(1, tw.t / 0.8, (tw.life - tw.t) / 0.8);
    tw.mesh.position.set(tw.cx, 0, tw.cz); tw.mesh.scale.setScalar(Math.max(0.01, grow));
    tw.mesh.rotation.z = Math.sin(tw.t * 2) * 0.06;
    TORNADO_ALPHA.offset.y -= dt * 0.25;   // las vetas suben
    for (const r of tw.mesh.userData.rings) { r.rotation.y += r.userData.spin * dt * 3; r.position.x = Math.sin(tw.t * 1.8 + r.userData.k * 0.55) * r.userData.k * 0.18; }   // el embudo se retuerce
    for (const d of tw.mesh.userData.debris) { const u = d.userData; u.a += u.s * dt; d.position.set(Math.cos(u.a) * u.r, u.h + Math.sin(u.a * 2) * 0.5, Math.sin(u.a) * u.r); d.rotation.x += dt * 5; }
    if (Math.random() < 0.5) puff(tw.cx + (Math.random() - 0.5) * 5, 0.5, tw.cz + (Math.random() - 0.5) * 5);
    if (tw.t >= tw.life) { world.remove(tw.mesh); tornadoes.splice(i, 1); }
  }
}

function resetBattle() {
  for (const tw of tornadoes) world.remove(tw.mesh);
  tornadoes.length = 0; tornadoTimer = 5;
  for (const h of hazards) world.remove(h.mesh);
  hazards.length = 0;
  for (const g of barrelGroups) for (const b of g.items) { b.alive = true; b.cool = 0; b.mesh.visible = true; }
  for (const b of boxes) { b.cool = 0; b.g.visible = true; }
}

// Escudo o nitro morado: el golpe no hace nada (el escudo se gasta)
function protectedFrom(c) {
  if (c.boosting && c.tier === 'purple') return true;
  if (c.shield > 0) {
    c.shield = 0; puff(c.x, 1.2, c.z);
    if (nearPlayer(c.x, c.z, 90)) sfx.shield();
    if (c.isPlayer) toast('ESCUDO ROTO', '#9aa6bb', null, 1.2);
    return true;
  }
  return false;
}

function spinOut(c, slow) {
  if (c.spin > 0 || c.wrecked) return;
  c.spin = SPIN_TIME; c.spinDir = Math.random() < 0.5 ? -1 : 1; c.drift = null; c.boost = null;
  c.vx *= slow; c.vz *= slow; c.shake = 1;
  if (c.isPlayer) sfx.crash(8);
}

function boom(x, z) { explode(x, z); if (nearPlayer(x, z)) sfx.explosion(); }

function blowBarrel(b, remote = false) {
  if (!b.alive) return;
  b.alive = false; b.cool = 12; b.mesh.visible = false;
  boom(b.x, b.z);
  if (!remote) { const gi = barrelGroups.findIndex((g) => g.items.includes(b)); netEvent({ k: 'barrel', g: gi, j: barrelGroups[gi].items.indexOf(b) }); }
  for (const r of racers) {
    if (!r.sim || r.wrecked || r.y > 3 || Math.hypot(r.x - b.x, r.z - b.z) > 5.5) continue;
    if (protectedFrom(r)) continue;
    spinOut(r, 0.4); r.air = true; r.vy = 7; r.y = Math.max(r.y, 0.02);   // sale por los aires dando un trompo
  }
  for (const g of barrelGroups) for (const o of g.items) if (o.alive && Math.hypot(o.x - b.x, o.z - b.z) < 4) blowBarrel(o, true);   // reacción en cadena (cada cliente la calcula)
}

function hazardMesh(kind) {
  const glb = { missile: props.misil, mine: props.mina, oil: props.aceite }[kind];
  if (glb) { const g = glb.clone(true); if (kind === 'missile') g.scale.setScalar(1.3); if (kind === 'mine') { const led = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), new THREE.MeshBasicMaterial({ color: '#ff2a1a' })); led.position.y = 0.42; g.add(led); g.userData.led = led; } return g; }
  if (kind === 'missile') {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.ConeGeometry(0.24, 1.7, 6), flat('#e8ecf2', { emissive: '#331111' }));
    body.rotation.x = Math.PI / 2;
    const tail = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.7, 6), new THREE.MeshBasicMaterial({ color: '#ffb347' }));
    tail.rotation.x = -Math.PI / 2; tail.position.z = -1.1;
    g.add(body, tail);
    return g;
  }
  if (kind === 'mine') {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.85, 0.3, 8), flat('#2b2d33')));
    const led = new THREE.Mesh(new THREE.IcosahedronGeometry(0.18, 0), new THREE.MeshBasicMaterial({ color: '#ff2a2a' }));
    led.position.y = 0.22; g.add(led); g.userData.led = led;
    return g;
  }
  const m = new THREE.Mesh(new THREE.CircleGeometry(1, 9), new THREE.MeshStandardMaterial({ color: '#101114', roughness: 0.15, metalness: 0.4 }));
  m.rotation.x = -Math.PI / 2;
  return m;
}

let hazardSeq = 0;
function useWeapon(c) {
  const kind = c.weapon; c.weapon = null;
  const fx = Math.sin(c.yaw); const fz = Math.cos(c.yaw);
  if (kind === 'shield') { c.shield = 6; if (nearPlayer(c.x, c.z, 90)) sfx.shield(); if (c.isPlayer) toast('ESCUDO ACTIVO 6 s', '#5fd7ff', 'escudo', 1.5); return; }
  if (kind === 'turbo') { c.turbo = 3; if (c.isPlayer) { toast('TURBO 3 s', '#ff8a1f', 'turbo.svg', 1.2); sfx.missile(); } return; }
  if (kind === 'freeze') {                                             // congela a todos los que van por delante
    const ahead = racers.filter((r) => r !== c && !r.wrecked && r.progress > c.progress).map((r) => r.id);
    const ev = { k: 'freeze', id: c.id, ids: ahead }; applyFreeze(ev); netEvent(ev); return;
  }
  if (kind === 'bolt') {                                               // rayo al líder
    const lead = standings().find((r) => r !== c && !r.wrecked); if (!lead) return;
    const ev = { k: 'bolt', id: c.id, target: lead.id }; applyBolt(ev); netEvent(ev); return;
  }
  const ev = { k: 'weapon', kind, id: c.id, hid: `${net.id}-${hazardSeq++}`, yaw: c.yaw };
  if (kind === 'missile') {
    const order = standings(); const i = order.indexOf(c);               // apunta al que va justo delante
    Object.assign(ev, { x: c.x + fx * 3, z: c.z + fz * 3, speed: Math.max(0, c.speed) + 40, target: i > 0 ? order[i - 1].id : null });
  } else {
    const back = c.rearZ - 1.8;                                          // detrás del parachoques
    Object.assign(ev, { x: c.x + fx * back, z: c.z + fz * back, rot: Math.random() * 6, sq: 0.75 + Math.random() * 0.4 });
  }
  spawnHazard(ev);
  netEvent(ev);
}

// Crea el arma en la escena (la propia o la que llega de otro jugador)
function spawnHazard(ev) {
  const owner = racerById(ev.id); if (!owner) return;
  const mesh = hazardMesh(ev.kind); world.add(mesh);
  const loud = nearPlayer(ev.x, ev.z, 90);
  if (ev.kind === 'missile') {
    hazards.push({ kind: 'missile', hid: ev.hid, mesh, owner, target: racerById(ev.target), x: ev.x, z: ev.z, yaw: ev.yaw, speed: ev.speed, life: 6, age: 0 });
    if (loud) sfx.missile();
    return;
  }
  const h = { kind: ev.kind, hid: ev.hid, mesh, owner, x: ev.x, z: ev.z, life: ev.kind === 'mine' ? 45 : 20, age: 0, r: ev.kind === 'oil' ? 3.4 : 2.2 };
  if (ev.kind === 'oil') {
    if (props.aceite) { mesh.scale.set(h.r / 2, 1, h.r / 2 * ev.sq); mesh.rotation.y = ev.rot; }
    else { mesh.scale.set(h.r, h.r * ev.sq, 1); mesh.rotation.z = ev.rot; }
  }
  mesh.position.set(h.x, props.aceite ? 0.02 : ev.kind === 'oil' ? 0.05 : 0.15, h.z);
  if (props.mina && ev.kind === 'mine') mesh.position.y = 0;
  hazards.push(h);
  if (loud) sfx.drop();
}

// Congelar: los afectados casi se paran 2,5 s (el escudo lo absorbe)
function applyFreeze(ev) {
  const by = racerById(ev.id);
  for (const id of ev.ids || []) {
    const r = racerById(id); if (!r || r.wrecked) continue;
    if (r.sim && protectedFrom(r)) continue;
    r.frozen = 2.5;
    if (r.isPlayer) mid('¡CONGELADO!', by ? by.name : '', '#7fd0ff', 1.8);
  }
  if (by && by.isPlayer) toast(`${(ev.ids || []).length} RIVALES CONGELADOS`, '#7fd0ff', 'congelar.svg', 1.6);
  sfx.shield();
}
// Rayo: cae sobre el líder y lo derriba (lo resuelve quien simula a la víctima)
const bolts = [];
function applyBolt(ev) {
  const t = racerById(ev.target); const by = racerById(ev.id); if (!t || !by) return;
  const g = new THREE.Group(); const mat = new THREE.MeshBasicMaterial({ color: '#fff4b0', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  let x = 0; let y = 40; let z = 0;
  while (y > 0) {                                                     // zigzag desde el cielo
    const nx = (Math.random() - 0.5) * 3; const nz = (Math.random() - 0.5) * 3; const ny = Math.max(0, y - 4 - Math.random() * 3);
    const a = new THREE.Vector3(x, y, z); const b = new THREE.Vector3(nx, ny, nz); const len = a.distanceTo(b);
    const seg = new THREE.Mesh(new THREE.BoxGeometry(0.35, len, 0.35), mat); seg.position.copy(a).add(b).multiplyScalar(0.5);
    seg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()); g.add(seg);
    x = nx; y = ny; z = nz;
  }
  g.position.set(t.x, 0, t.z); world.add(g); bolts.push({ g, mat, life: 0.45 });
  boom(t.x, t.z); if (nearPlayer(t.x, t.z, 200)) sfx.explosion();
  if (t.sim) wreck(t, by, true, 'bolt');
  if (t.isPlayer) mid('¡RAYO!', by.name, '#ffd23f', 1.6);
}
function updateBolts(dt) {
  for (let i = bolts.length - 1; i >= 0; i -= 1) {
    const b = bolts[i]; b.life -= dt; b.mat.opacity = Math.max(0, b.life / 0.45) * (Math.random() > 0.3 ? 1 : 0.3);
    if (b.life <= 0) { world.remove(b.g); bolts.splice(i, 1); }
  }
}

function removeHazard(hid, withBoom) {
  const i = hazards.findIndex((h) => h.hid === hid); if (i < 0) return;
  const h = hazards[i]; if (withBoom) boom(h.x, h.z);
  world.remove(h.mesh); hazards.splice(i, 1);
}

function updateMissile(h, dt) {
  h.speed = Math.min(95, h.speed + 40 * dt);
  // sigue la pista y, cerca del objetivo, va directo a por él
  const loc = locate(h.x, h.z);
  const t = h.target && !h.target.wrecked ? h.target : null;
  const aim = t && Math.hypot(t.x - h.x, t.z - h.z) < 45 ? t : loc.path.pointAt(loc.t + 22 / loc.path.length);
  let d = Math.atan2(aim.x - h.x, aim.z - h.z) - h.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
  if (h.age > 0.1) h.yaw += clamp(d, -5 * dt, 5 * dt);
  h.x += Math.sin(h.yaw) * h.speed * dt; h.z += Math.cos(h.yaw) * h.speed * dt;
  h.mesh.position.set(h.x, 1.1, h.z); h.mesh.rotation.y = h.yaw;
  if (h.target && h.target.wrecked) h.target = null;
  if (Math.random() < 0.7) puff(h.x - Math.sin(h.yaw) * 1.4, 1.1, h.z - Math.cos(h.yaw) * 1.4);
  for (const r of racers) {
    if (!r.sim || (r === h.owner && h.age < 0.6) || r.wrecked || r.ghost > 0 || r.y > 3) continue;
    if (Math.hypot(r.x - h.x, r.z - h.z) < 2.4) { boom(h.x, h.z); wreck(r, h.owner, true, 'missile'); h.life = 0; netEvent({ k: 'hz', hid: h.hid }); return; }
  }
  const wall = loc.d > loc.path.hw + 2.5; const pillar = solids.some((s) => Math.hypot(s.x - h.x, s.z - h.z) < s.r + 0.3);
  if (wall || pillar || h.life <= dt) { boom(h.x, h.z); h.life = 0; }
}

function updateBattle(dt, time) {
  // Cajas de armas: solo las coge quien no lleva arma
  for (const b of boxes) {
    if (b.cool > 0) { b.cool -= dt; b.g.visible = b.cool <= 0; continue; }
    b.g.visible = weaponsOn;
    if (!weaponsOn) continue;
    b.g.rotation.set(props.caja_arma ? 0.25 : 0.4, time * 1.5, props.caja_arma ? 0.2 : 0.3); b.g.position.y = (props.caja_arma ? 0.6 : 1.3) + Math.sin(time * 2.5 + b.x) * 0.2;
    for (const r of racers) {
      if (!r.sim || r.wrecked || r.weapon || r.rolling > 0 || r.y > 2.5 || Math.hypot(r.x - b.x, r.z - b.z) > 2.6) continue;
      r.rolling = ROLL_TIME; r.rollKind = pickWeapon(r);               // la ruleta decide ya; se muestra girando
      b.cool = 5; b.g.visible = false; boxBurst(b);
      netEvent({ k: 'box', i: boxes.indexOf(b) });
      if (r.isPlayer) sfx.click();
      break;
    }
  }
  for (const r of racers) {
    if (r.wrecked || !r.sim) continue;
    r.shield = Math.max(0, r.shield - dt); r.oilSafe = Math.max(0, r.oilSafe - dt);
    if (r.rolling > 0) {
      r.rolling -= dt;
      if (r.rolling <= 0) {
        r.weapon = r.rollKind; r.weaponWait = 0.6 + Math.random() * 2;
        if (r.isPlayer) { sfx.pickup(); toast(`${WEAPONS[r.weapon].name} · PULSA E`, '#ffb347', WEAPONS[r.weapon].img, 1.6); weaponPop(); }
      }
    }
    // Pilares y tornados: sólidos, rebotas y pierdes velocidad
    for (const s of [...solids, ...tornadoes.map((tw) => ({ x: tw.cx, z: tw.cz, r: TORNADO_R * Math.min(1, tw.t / 0.8, (tw.life - tw.t) / 0.8), tornado: true }))]) {
      const dx = r.x - s.x; const dz = r.z - s.z; const d = Math.hypot(dx, dz); const min = s.r + 1.1;
      if (d >= min || d === 0) continue;
      const nx = dx / d; const nz = dz / d; r.x = s.x + nx * min; r.z = s.z + nz * min;
      const vn = r.vx * nx + r.vz * nz;
      if (vn < 0) {
        r.vx -= nx * vn * 1.6; r.vz -= nz * vn * 1.6; r.vx *= 0.7; r.vz *= 0.7;
        r.shake = Math.min(1, r.shake - vn * 0.06); r.yawRate += (Math.random() - 0.5) * (s.tornado ? 9 : 4);
        if (s.tornado && r.isPlayer) toast('¡TORNADO!', '#c9ced8', null, 1);
        if (r.isPlayer && vn < -4) sfx.crash(-vn);
      }
    }
    if (r.y < 1.2) for (const g of barrelGroups) for (const b of g.items) if (b.alive && Math.hypot(r.x - b.x, r.z - b.z) < 1.8) blowBarrel(b);
  }
  for (const g of barrelGroups) for (const b of g.items) if (!b.alive && (b.cool -= dt) <= 0) { b.alive = true; b.mesh.visible = true; }
  // Misiles, minas y aceite
  for (let i = hazards.length - 1; i >= 0; i -= 1) {
    const h = hazards[i]; h.life -= dt; h.age += dt;
    if (h.kind === 'missile') updateMissile(h, dt);
    else if (h.kind === 'mine') {
      h.mesh.userData.led.visible = Math.floor(h.age * 4) % 2 === 0;
      if (h.age > 0.6) {
        const r = racers.find((o) => o.sim && !o.wrecked && o.ghost <= 0 && o.y < 1.2 && Math.hypot(o.x - h.x, o.z - h.z) < h.r);
        if (r) { boom(h.x, h.z); wreck(r, h.owner, true, 'mine'); h.life = 0; netEvent({ k: 'hz', hid: h.hid }); }
      }
    } else {
      for (const r of racers) {
        if (!r.sim || r.wrecked || r.y > 0.5 || r.oilSafe > 0 || r.spin > 0 || (r === h.owner && h.age < 1)) continue;
        if (Math.hypot(r.x - h.x, r.z - h.z) > h.r) continue;
        r.oilSafe = 2;
        if (r.shield > 0 || (r.boosting && r.tier === 'purple')) continue;   // el escudo te deja pasar sin gastarse
        spinOut(r, 0.75);
        if (r.isPlayer) toast('¡ACEITE!', '#ffd23f', 'aceite', 1.2);
      }
    }
    if (h.life <= 0) { world.remove(h.mesh); hazards.splice(i, 1); }
  }
}

// La rampa te sube y, al pasar el borde con velocidad, sales volando
function updateRamp(c) {
  if (c.air) return;
  // posición del auto en el sistema de cada rampa: a lo largo (sube) y de lado
  const was = c.onRamp; let on = null; let along = 0;
  for (const r of ramps) {
    const dx = c.x - r.x; const dz = c.z - r.z;
    const a = dx * Math.sin(r.yaw) + dz * Math.cos(r.yaw); const lat = -dx * Math.cos(r.yaw) + dz * Math.sin(r.yaw);
    if (a >= 0 && a <= r.len && Math.abs(lat) < r.w / 2) { on = r; along = a; break; }
  }
  if (on) { c.y = (along / on.len) * on.h; c.onRamp = on; return; }
  if (was && c.speed > 8 && c.y > was.h * 0.6) {                    // salió por el borde alto: vuela
    c.air = true; c.vy = c.speed * (was.w < 10 ? 0.15 : 0.17) + 1.5;
    c.vx *= 1.08; c.vz *= 1.08; c.speed *= 1.08; c.fromRamp = true;   // la rampa premia: sales más rápido
    if (c.isPlayer) mid('¡SALTO!', '', '#eef2f8', 0.9);
  } else c.y = 0;
  c.onRamp = false;
}

// IA: cambia de carril para esquivar pilares, barriles, minas y aceite
function avoidObstacles(c, speed) {
  const p = main.pointAt(c.t); const tan = main.tangentAt(c.t); const lx = -tan.z; const lz = tan.x;
  const reach = 18 + speed * 0.9;
  const check = (x, z, rad) => {
    const ox = x - p.x; const oz = z - p.z; const along = ox * tan.x + oz * tan.z;
    if (along < 3 || along > reach) return;
    const lat = ox * lx + oz * lz; const gap = rad + 2.2;
    if (Math.abs(lat - c.lane) >= gap) return;
    let want = lat + (c.lane >= lat ? gap : -gap);
    if (Math.abs(want) > 6.5) want = lat + (c.lane >= lat ? -gap : gap);
    c.lane = clamp(want, -6.5, 6.5);
  };
  for (const s of solids) check(s.x, s.z, s.r);
  for (const tw of tornadoes) check(tw.cx, tw.cz, TORNADO_R + 1.5);
  for (const g of barrelGroups) if (g.items.some((b) => b.alive)) check(g.x, g.z, 2.2);
  for (const h of hazards) if (h.kind !== 'missile') check(h.x, h.z, h.r);
}

function aiWantsToFire(c, dt) {
  if (!c.weapon) return false;
  c.weaponWait -= dt;
  if (c.weaponWait > 0) return false;
  if (c.weaponWait < -10) return true;                                // la lleva demasiado tiempo: la usa igual
  if (c.weapon === 'shield' || c.weapon === 'turbo' || c.weapon === 'freeze' || c.weapon === 'bolt') return true;
  const gap = (r) => (r.progress - c.progress) * main.length;        // + delante, − detrás
  if (c.weapon === 'missile') {
    const order = standings(); const i = order.indexOf(c);
    return i > 0 && gap(order[i - 1]) < 160;
  }
  return racers.some((r) => r !== c && !r.wrecked && gap(r) < -3 && gap(r) > -45);   // mina/aceite: alguien pegado detrás
}

// ───────────────────────── Partículas ─────────────────────────
const smokeTex = (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const g = cv.getContext('2d'); const gr = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  gr.addColorStop(0, 'rgba(255,255,255,0.9)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(cv);
})();
const smoke = [];
for (let i = 0; i < 120; i += 1) {
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: smokeTex, color: '#dcd6cc', transparent: true, depthWrite: false, opacity: 0 }));
  sp.visible = false; world.add(sp); smoke.push({ sp, life: 0 });
}
let smokeIdx = 0;
// Bola de fuego: sprites aditivos que crecen y se apagan
const fire = [];
for (let i = 0; i < 48; i += 1) {
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: smokeTex, color: '#ff9a3c', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
  sp.visible = false; world.add(sp); fire.push({ sp, life: 0, v: new THREE.Vector3() });
}
let fireIdx = 0;
function explode(x, z) {
  for (let i = 0; i < 16; i += 1) {
    const f = fire[fireIdx = (fireIdx + 1) % fire.length];
    f.sp.position.set(x + (Math.random() - 0.5) * 2, 0.8 + Math.random(), z + (Math.random() - 0.5) * 2);
    f.v.set((Math.random() - 0.5) * 9, 2 + Math.random() * 6, (Math.random() - 0.5) * 9);
    f.life = 0.6 + Math.random() * 0.5; f.sp.visible = true;
  }
  for (let i = 0; i < 10; i += 1) puff(x + (Math.random() - 0.5) * 3, 1 + Math.random() * 2, z + (Math.random() - 0.5) * 3);
}
function updateFire(dt) {
  for (const f of fire) {
    if (f.life <= 0) continue;
    f.life -= dt;
    f.sp.position.addScaledVector(f.v, dt); f.v.multiplyScalar(1 - dt * 2);
    f.sp.scale.setScalar(2 + (1.1 - f.life) * 6);
    f.sp.material.opacity = Math.max(0, f.life);
    f.sp.material.color.setHSL(0.08 - (1 - f.life) * 0.06, 1, 0.55);
    if (f.life <= 0) f.sp.visible = false;
  }
}
function puff(x, y, z) {
  const p = smoke[smokeIdx = (smokeIdx + 1) % smoke.length];
  p.sp.position.set(x, y, z); p.life = 1; p.sp.visible = true; p.sp.scale.setScalar(1.2);
}
function updateSmoke(dt) {
  for (const p of smoke) {
    if (p.life <= 0) continue;
    p.life -= dt * 1.2;
    p.sp.position.y += dt * 1.2;
    p.sp.scale.setScalar(1.2 + (1 - p.life) * 3.5);
    p.sp.material.opacity = Math.max(0, p.life) * 0.55;
    if (p.life <= 0) p.sp.visible = false;
  }
}

// ───────────────────────── Modelos de Blender (objetos de pista y armas) ─────────────────────────
const props = {};
async function loadProps() {
  const loader = new GLTFLoader();
  await Promise.all(['caja_arma', 'nitro', 'misil', 'mina', 'aceite', 'escudo', 'barril', 'pilar', 'rampa'].map(async (n) => {
    try {
      const g = await loader.loadAsync(`./export/props/${n}.glb`);
      g.scene.traverse((o) => { if (o.isMesh) { o.castShadow = n !== 'aceite' && n !== 'escudo'; o.receiveShadow = n === 'rampa'; if (n !== 'escudo' && n !== 'aceite') for (const m of [].concat(o.material)) grime(m, { mode: 'local', dirt: 0.45, wear: 0.5, low: 0.5, scale: 2.2 }); } });
      props[n] = g.scene;
    } catch { /* sin el modelo se usa la versión simple */ }
  }));
}

// ───────────────────────── Garaje ─────────────────────────
const garage = new THREE.Scene();
const garageCam = new THREE.PerspectiveCamera(36, innerWidth / innerHeight, 0.1, 200);
let garageCar = null; let garageAngle = -0.6;
const garageFx = { id: null, enter: 1, pulse: 1 };   // 0→1: animación de entrada del auto y pulso al pintar
const garageDrag = { on: false, x: 0, last: -1e9 };
function glowTexture(inner, outer) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'); const gr = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  gr.addColorStop(0, inner); gr.addColorStop(1, outer);
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
function buildGarage() {
  // Estudio: suelo pulido, podio de dos alturas con filos de luz, paneles de neón al fondo y reflejos de entorno
  const pmrem = new THREE.PMREMGenerator(renderer);
  garage.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;
  garage.background = new THREE.Color('#0b1120');
  garage.fog = new THREE.Fog('#0b1120', 20, 44);
  garage.add(new THREE.HemisphereLight('#9fb6ff', '#140f18', 0.45));
  const key = new THREE.SpotLight('#fff1de', 150, 26, 0.36, 0.9); key.position.set(0.5, 12, 2); key.castShadow = true; key.shadow.mapSize.set(2048, 2048); key.shadow.bias = -0.0004;
  const warm = new THREE.PointLight('#ff8a3a', 70, 14); warm.position.set(-5.5, 2.4, 3.5);
  const cool = new THREE.PointLight('#4fc8ff', 70, 14); cool.position.set(5.5, 2.2, -3.5);
  const rimL = new THREE.SpotLight('#ffd2a6', 120, 22, 0.5, 0.8); rimL.position.set(-6, 5, -7);
  garage.add(key, key.target, warm, cool, rimL, rimL.target);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 48), new THREE.MeshStandardMaterial({ color: '#0c1019', roughness: 0.18, metalness: 0.5 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
  const grid = new THREE.PolarGridHelper(16, 12, 6, 48, '#1c2742', '#151d33'); grid.position.y = 0.005;
  // Podio: base ancha, escalón y plato giratorio facetado
  const metal = (c, r = 0.32, m = 0.65) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m, flatShading: true });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 4.8, 0.14, 12), metal('#141b2c', 0.5, 0.5)); base.position.y = 0.07;
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(3.7, 3.9, 0.2, 12), metal('#232d45')); plate.position.y = 0.24;
  const top = new THREE.Mesh(new THREE.CylinderGeometry(3.35, 3.7, 0.04, 12), metal('#2c3854', 0.22, 0.75)); top.position.y = 0.36;
  for (const m of [base, plate, top]) { m.receiveShadow = true; m.castShadow = true; }
  const edge = (r, y, color, h = 0.035) => { const e = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 12, 1, true), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })); e.position.y = y; return e; };
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(13, 13), new THREE.MeshBasicMaterial({ map: glowTexture('rgba(255,122,26,0.55)', 'rgba(255,122,26,0)'), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  halo.rotation.x = -Math.PI / 2; halo.position.y = 0.01;
  garage.add(floor, grid, halo, base, plate, top, edge(3.92, 0.31, '#ff7a1a'), edge(4.82, 0.13, '#39c2ff', 0.025));
  // Fondo: pared facetada con paneles verticales de luz
  const wall = new THREE.Mesh(new THREE.CylinderGeometry(17, 17, 14, 16, 1, true), new THREE.MeshStandardMaterial({ color: '#16203a', roughness: 0.85, side: THREE.BackSide, flatShading: true }));
  wall.position.y = 7; garage.add(wall);
  for (let k = 0; k < 10; k += 1) {
    const a = -1.6 + k * 0.36; const c = k % 3 === 1 ? '#39c2ff' : '#ff9a3c';
    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.12, 7 + (k % 2) * 3, 0.12), new THREE.MeshBasicMaterial({ color: c }));
    panel.position.set(Math.sin(a) * 16.6, 4.5, -Math.cos(a) * 16.6); garage.add(panel);
  }
  const stripe = new THREE.Mesh(new THREE.CylinderGeometry(16.7, 16.7, 0.08, 64, 1, true), new THREE.MeshBasicMaterial({ color: '#ff7a1a', side: THREE.BackSide }));
  stripe.position.y = 0.6; garage.add(stripe);
}

let selected = 3; let paint = PAINTS[0][1]; let stripe = null; let look = sanitizeLook(null); let lookTab = 'paint';   // null = color original de las franjas
const STAT_RANGE = { max: [62, 68], acc: [16.5, 21], turn: [1.95, 2.35], grip: [6.2, 8.4] };
const STAT_LABEL = { max: 'VEL. MÁXIMA', acc: 'ACELERACIÓN', turn: 'MANEJO', grip: 'ESTABILIDAD' };
const STAT_VALUE = { max: (c) => `${Math.round(c.max * 3.6)} km/h`, acc: (c) => `0-100 ${(31 / (c.acc * ACCEL_K)).toFixed(1)} s`,
  turn: (c) => `${Math.round(c.turn * 100)}`, grip: (c) => `${Math.round(c.grip * 10)}` };
const STAT_COLOR = { max: '#ff7a1a', acc: '#ffb347', turn: '#39c2ff', grip: '#b45cff' };
function showGarageCar() {
  if (garageCar) garage.remove(garageCar);
  const c = CARS[selected];
  garageCar = makeCarObject(c.id, paint, c.detail ? stripe : null, look).obj;
  garageCar.position.y = 0.38; garageCar.scale.setScalar(0.98);
  // menos reflejo del estudio en la pintura: con el valor por defecto los colores se ven lavados
  garageCar.traverse((o) => { if (o.isMesh) { o.castShadow = true; for (const m of [].concat(o.material)) m.envMapIntensity = 0.35; } });
  garage.add(garageCar);
  if (garageFx.id !== c.id) {
    garageFx.id = c.id; garageFx.enter = 0;
    const st = $('stats'); st.classList.remove('fill'); void st.offsetWidth; st.classList.add('fill');   // las barras se rellenan
    const nm = $('car-name'); nm.classList.remove('car-name-in'); void nm.offsetWidth; nm.classList.add('car-name-in');
  } else garageFx.pulse = 0;
  $('car-name').textContent = c.name.toUpperCase();
  $('car-desc').textContent = c.desc;
  $('car-index').textContent = `${selected + 1} / ${CARS.length}`;
  const norm = Object.fromEntries(Object.entries(STAT_RANGE).map(([k, [a, b]]) => [k, clamp((c[k] - a) / (b - a), 0, 1)]));
  const best = Object.entries(norm).sort((a, b) => b[1] - a[1])[0][0];
  $('car-tag').textContent = STAT_LABEL[best];
  $('stats').innerHTML = Object.keys(STAT_RANGE).map((k) => {
    const n = Math.round(1 + norm[k] * 9);
    return `<div class="stat"><span>${STAT_LABEL[k]}</span><b>${STAT_VALUE[k](c)}</b><div class="segs">${Array.from({ length: 10 }, (_, i) => `<i style="${i < n ? `background:${STAT_COLOR[k]}` : ''}"></i>`).join('')}</div></div>`;
  }).join('');
  renderLookPanel(c);
  $('car-pills').innerHTML = CARS.map((k, i) => `<button data-car="${i}" class="${i === selected ? 'on' : ''}">${k.name}</button>`).join('');
}
// Panel de personalización: una pestaña a la vez (pintura, llantas, luces, vinilos)
function renderLookPanel(c) {
  const sw = (key, list, cur, label) => `<div class="swatch-group"><span class="label">${label}</span><div class="paints">${list.map(([n, col]) => `<button aria-label="${label} ${n}" title="${n}" aria-pressed="${col === cur}" data-k="${key}" data-v="${col}" class="${col === cur ? 'on' : ''}${col ? '' : ' none'}" style="${col ? `background:${col}` : ''}"></button>`).join('')}</div></div>`;
  const chips = (key, list, cur, label) => `<div class="swatch-group"><span class="label">${label}</span><div class="chips">${list.map(([v, n]) => `<button aria-pressed="${v === cur}" data-k="${key}" data-v="${v}" class="${v === cur ? 'on' : ''}">${n}</button>`).join('')}</div></div>`;
  const body = {
    paint: sw('paint', PAINTS, paint, 'Carrocería') + chips('fin', FINISHES, look.fin, 'Acabado') + (c.detail ? sw('stripe', PAINTS, stripe, c.detail) : ''),
    rims: sw('rim', RIMS, look.rim, 'Color de llantas'),
    lights: sw('head', HEADS, look.head, 'Faros') + sw('neon', NEONS, look.neon, 'Neón bajo el auto'),
    vinyl: chips('hood', HOODS, look.hood, 'Capó') + chips('side', SIDES, look.side, 'Lateral') + sw('vin', VINYLS, look.vin, 'Color del vinilo')
      + `<div class="swatch-group"><span class="label">Número</span><div class="num-row"><button class="icon-btn" data-num="-1" aria-label="Número anterior"><svg class="ico"><use href="#i-minus"/></svg></button><b>${look.num < 0 ? 'Sin número' : `#${look.num}`}</b><button class="icon-btn" data-num="1" aria-label="Número siguiente"><svg class="ico"><use href="#i-plus"/></svg></button></div></div>`,
  };
  document.querySelectorAll('#look-tabs [data-tab]').forEach((b) => { const on = b.dataset.tab === lookTab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
  $('look-body').innerHTML = body[lookTab];
}
function pickCar(i) { selected = (i + CARS.length) % CARS.length; showGarageCar(); }

// ───────────────────────── Pantallas ─────────────────────────
let state = 'loading';
let currentMusic = null;
function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('active', s.id === id);
  state = id;
  document.body.classList.toggle('in-garage', id === 'garage');
  const want = id === 'hud' ? 'race' : id === 'results' || id === 'loading' ? null : 'menu';
  if (want !== currentMusic) { currentMusic = want; if (want) startMusic(want); else stopMusic(); }
  if (id !== 'hud') { updateEngine({ speed: 0, throttle: false, boosting: false, active: false }); updateSkid(false, 0); }
}
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } } };
let noticeTimer = 0;
function notice(text) { const el = $('notice'); el.textContent = text; el.classList.add('on'); clearTimeout(noticeTimer); noticeTimer = setTimeout(() => el.classList.remove('on'), 3200); }
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nick = () => ($('nick').value.trim() || 'Piloto').slice(0, 14);
const amHost = () => !!net.room && net.room.hostId === net.id;
const carName = (id) => (CARS.find((c) => c.id === id) || CARS[0]).name;

// Menú
function enterMenu() {
  stopAttract();
  show('menu');
  $('nick').value ||= store.get('tc-nick') || '';
  $('net-state').classList.toggle('on', net.online);
  $('net-state').querySelector('b').textContent = net.online ? 'Red local · conectado' : 'Sin servidor · modo un jugador';
  renderRooms();
  $('rooms').scrollTop = 0;
  $('nick').focus({ preventScroll: true });
}
const CHEVRON = '<svg class="ico" aria-hidden="true"><use href="#i-right"/></svg>';
function renderRooms() {
  const list = net.online ? net.rooms : [];
  $('rooms-count').textContent = `${list.length} ${list.length === 1 ? 'sala' : 'salas'}`;
  $('rooms').innerHTML = list.length ? list.map((r) => {
    const full = r.count >= r.max; const racing = r.state !== 'lobby';
    const tag = racing ? '<em class="tag race">En carrera</em>' : full ? '<em class="tag full">Llena</em>' : '';
    return `<button class="room-item" data-room="${r.id}" ${racing || full ? 'disabled' : ''} aria-label="${esc(r.name)}${racing ? ', en carrera' : full ? ', llena' : ', entrar'}">
      <span><b>${esc(r.name)}</b><small>Costa Dorada · ${r.laps} ${r.laps === 1 ? 'vuelta' : 'vueltas'}</small></span><span class="go">${tag}${r.count}/${r.max}${racing || full ? '' : CHEVRON}</span></button>`;
  }).join('')
    : `<p class="empty">${net.online ? 'Aún no hay salas. Crea una o espera a que alguien la cree.' : 'No hay servidor. Para jugar en red, el anfitrión ejecuta <b>npm start</b> en la carpeta del juego y los demás abren su dirección. Sin servidor puedes crear una sala y correr contra bots.'}</p>`;
}
function saveNick() { store.set('tc-nick', nick()); }

// Sala
const CHECK = '<svg class="ico" aria-hidden="true"><use href="#i-check"/></svg>';
function renderRoom() {
  const r = net.room; if (!r) return;
  const host = amHost();
  $('room').classList.toggle('not-host', !host);
  $('room-title').textContent = r.name;
  const total = r.players.length + r.bots;
  const ready = r.players.filter((p) => p.ready).length;
  $('room-count').textContent = `${total}/${r.max} pilotos`;
  $('room-ready').textContent = `${ready}/${r.players.length} listos`;
  const slots = r.players.map((p) => {
    const st = p.ready ? `${CHECK}${p.id === r.hostId ? 'Anfitrión · listo' : 'Listo'}` : 'Eligiendo auto…';
    return `<div class="slot ${p.id === net.id ? 'you' : ''}"><div class="nm"><i class="dia" style="background:${esc(p.paint)}"></i><b>${esc(p.name)}${p.id === net.id ? ' (tú)' : ''}</b></div>
      <small>${carName(p.car)}</small><span class="st" style="color:${p.ready ? 'var(--blue)' : 'var(--amber)'}">${st}</span></div>`;
  });
  for (let k = 0; k < r.bots; k += 1) slots.push(`<div class="slot"><div class="nm"><i class="dia" style="background:#a3aec2"></i><b>Bot ${BOT_NAMES[k % BOT_NAMES.length]}</b></div><small>Auto al azar</small><span class="st muted">Bot</span></div>`);
  for (let k = total; k < r.max; k += 1) slots.push('<div class="slot free">Plaza libre</div>');
  $('players').innerHTML = slots.join('');
  $('set-bots').textContent = r.bots; $('set-laps').textContent = r.laps; $('set-max').textContent = r.max;
  $('set-weapons').setAttribute('aria-checked', String(!!r.weapons));
  $('host-label').textContent = host ? 'Tú decides' : `Decide ${(r.players.find((p) => p.id === r.hostId) || {}).name || 'el anfitrión'}`;
  $('map-pick-sub').textContent = host ? 'Cambiar circuito' : 'Ver circuito';
  const missing = r.players.length - ready;
  const alone = total < 2;
  $('room-note').textContent = !host ? 'El anfitrión arranca la carrera cuando todos estén listos.'
    : alone ? 'Necesitas al menos 2 pilotos: añade un bot o espera a otro jugador.'
      : missing ? `Faltan ${missing} ${missing === 1 ? 'piloto' : 'pilotos'} por marcar «Listo».` : '';
  $('start').style.display = host ? '' : 'none';
  $('start').disabled = missing > 0 || alone;
  $('start').querySelector('span').textContent = alone ? 'Comenzar · mín. 2' : missing ? `Comenzar · ${ready}/${r.players.length} listos` : 'Comenzar';
}

// Mapa
function enterMaps() {
  show('maps');
  const host = amHost();
  $('maps-hint').textContent = host ? 'Más circuitos en camino' : 'Solo el anfitrión cambia el circuito';
  $('maps-ok').style.display = host ? '' : 'none';
  const r = net.room;
  $('map-chips').innerHTML = [`${(main.length / 1000).toFixed(1)} km`, `${r ? r.laps : LAPS} vueltas`, 'Chicane', 'Horquilla', 'Rampa', `${secrets.length} pasadizos secretos`, `${boxes.length} cajas de arma`]
    .map((t) => `<span class="chip">${t}</span>`).join('');
  const cv = $('map-preview'); const g = cv.getContext('2d');
  g.clearRect(0, 0, cv.width, cv.height);
  drawTrack(g, cv.width, cv.height, 16, 8, 'rgba(255,255,255,0.2)');
  const map = drawTrack(g, cv.width, cv.height, 16, 2.5, '#ffb347');
  const s = main.pointAt(0); const [sx, sz] = map(s.x, s.z);
  g.fillStyle = '#fff'; g.beginPath(); g.arc(sx, sz, 5, 0, 7); g.fill();
}

function drawTrack(ctx, w, h, pad, lineWidth, color) {
  const xs = main.pts.map((p) => p.x); const zs = main.pts.map((p) => p.z);
  const minX = Math.min(...xs); const maxX = Math.max(...xs); const minZ = Math.min(...zs); const maxZ = Math.max(...zs);
  const s = Math.min((w - pad * 2) / (maxX - minX), (h - pad * 2) / (maxZ - minZ));
  const ox = (w - (maxX - minX) * s) / 2; const oz = (h - (maxZ - minZ) * s) / 2;
  const map = (x, z) => [ox + (maxX - x) * s, oz + (maxZ - z) * s];
  ctx.lineJoin = 'round'; ctx.lineWidth = lineWidth; ctx.strokeStyle = color;
  ctx.beginPath(); main.pts.forEach((p, i) => { const [a, b] = map(p.x, p.z); if (i) ctx.lineTo(a, b); else ctx.moveTo(a, b); }); ctx.closePath(); ctx.stroke();
  return map;
}

// Garaje: entrar y confirmar
function enterGarage() { show('garage'); showGarageCar(); $('choose').focus(); }
const sendCar = () => send({ t: 'car', car: CARS[selected].id, paint, stripe: CARS[selected].detail ? stripe : null, look });
function confirmCar() {
  store.set('tc-car', String(selected)); store.set('tc-paint', paint);
  store.set('tc-stripe', stripe || '');
  store.set('tc-look', JSON.stringify(look));
  sendCar();
  send({ t: 'ready', ready: true });
  show('room'); renderRoom();
}

// Mensajes de red
on('rooms', () => { if (state === 'menu') renderRooms(); });
on('joined', () => { saveNick(); enterGarage(); });
on('room', () => { if (net.room) LAPS = net.room.laps; if (state === 'room') renderRoom(); });
on('error', (m) => notice(m.text));
on('disconnected', () => { notice('Se perdió la conexión con el anfitrión.'); net.room = null; if (state !== 'intro') enterMenu(); });
on('start', (m) => startRace(m));
on('back', () => { if (state !== 'menu') { show('room'); renderRoom(); } });
on('left', (m) => { const r = racerById(m.id); if (r && state === 'hud') { world.remove(r.obj); racers.splice(racers.indexOf(r), 1); removeTag(r); } });
on('s', (m) => { for (const c of m.c) applySnapshot(c); });
on('ev', (m) => onNetEvent(m));

// ───────────────────────── Carrera ─────────────────────────
let racers = []; let player = null; let raceTime = 0; let countdown = 0; let finishWait = 0; let weaponsOn = true;
const discovered = new Set();
const keys = {};
let minimapMap = null; let minimapBg = null;
const racerById = (id) => racers.find((r) => r.id === id) || null;

// Números al azar con semilla: todos los clientes generan los mismos bots
function seeded(seed) {   // mulberry32: el generador anterior repetía colores en valores seguidos
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function startRace(m) {
  stopAttract();
  for (const r of racers) world.remove(r.obj);
  for (const r of racers) removeTag(r);
  const room = m.room; LAPS = room.laps; weaponsOn = room.weapons !== false;
  const rnd = seeded(m.seed || 1);
  const host = room.hostId === net.id;
  racers = m.grid.map((id) => {
    if (id.startsWith('bot')) {
      const k = Number(id.slice(3));
      const def = CARS[Math.floor(rnd() * CARS.length)]; const pnt = PAINTS[Math.floor(rnd() * PAINTS.length)][1];
      const r = new Racer(`Bot ${BOT_NAMES[k % BOT_NAMES.length]}`, def, 'bot', id, pnt, null, randomLook(rnd));   // mismo azar en todos: los bots se ven igual en cada pantalla
      r.sim = host; r.skill = 0.9 + rnd() * 0.08;
      return r;
    }
    const p = room.players.find((q) => q.id === id) || { name: 'Piloto', car: 'interceptor', paint: '#39c2ff' };
    const def = CARS.find((c) => c.id === p.car) || CARS[0];
    return new Racer(p.name, def, id === net.id ? 'local' : 'net', id, p.paint, def.detail ? p.stripe : null, p.look);
  });
  player = racers.find((r) => r.isPlayer);
  racers.forEach((r, i) => {
    const row = Math.floor(i / 2); const col = i % 2;
    const t = 1 - (10 + row * 8) / main.length;
    const p = main.pointAt(t); const tan = main.tangentAt(t); const left = new THREE.Vector3(-tan.z, 0, tan.x);
    p.addScaledVector(left, col ? 3.6 : -3.6);
    r.place(p.x, p.z, Math.atan2(tan.x, tan.z));
    r.started = false; r.net = null; r.kills = 0; r.driftTime = 0;
    world.add(r.obj);
  });
  for (const f of planks) resetFence(f);
  resetBattle();
  for (const pk of pickups) { pk.cool = 0; pk.g.visible = true; }
  discovered.clear(); $('feed').innerHTML = ''; $('toasts').innerHTML = '';
  raceTime = 0; countdown = 3.5; finishWait = 0; sendTimer = 0;
  show('hud');
  const mm = $('minimap'); minimapBg = document.createElement('canvas'); minimapBg.width = mm.width; minimapBg.height = mm.height;
  minimapMap = drawTrack(minimapBg.getContext('2d'), mm.width, mm.height, 14, 6, 'rgba(255,255,255,0.3)');
  $('nitro-segs').innerHTML = '<i></i>'.repeat(12);
  $('board-count').textContent = `${racers.length} PILOTOS`;
  snapCamera();
}

function resetFence(f) {
  f.broken = false;
  for (const p of f.parts) { p.position.copy(p.userData.home.p); p.rotation.copy(p.userData.home.r); p.userData.v = null; }
}

function updateFences(dt) {
  for (const f of planks) {
    if (!f.broken) {
      const hit = racers.find((r) => Math.hypot(r.x - f.x, r.z - f.z) < 6.5);
      if (hit) {
        f.broken = true;
        if (Math.hypot(player.x - f.x, player.z - f.z) < 80) sfx.wood();
        for (const p of f.parts) {
          p.userData.v = new THREE.Vector3(hit.vx * 0.6 + (Math.random() - 0.5) * 6, 5 + Math.random() * 6, hit.vz * 0.6 + (Math.random() - 0.5) * 6);
          p.userData.w = new THREE.Vector3(Math.random() * 8, Math.random() * 8, Math.random() * 8);
        }
      }
    } else {
      for (const p of f.parts) {
        const v = p.userData.v; if (!v) continue;
        v.y -= 22 * dt; p.position.addScaledVector(v, dt);
        p.rotation.x += p.userData.w.x * dt; p.rotation.y += p.userData.w.y * dt; p.rotation.z += p.userData.w.z * dt;
        if (p.position.y < 0.15) { p.position.y = 0.15; v.multiplyScalar(0.4); v.y = Math.abs(v.y) * 0.3; p.userData.w.multiplyScalar(0.5); if (v.length() < 0.5) p.userData.v = null; }
      }
    }
  }
}

// ── Red en carrera: estado de mis autos (15 por segundo) y eventos ──
let sendTimer = 0;
function netEvent(ev) { if (net.online && state === 'hud') send({ t: 'ev', ev }); }
function snapshot(r) {
  return { id: r.id, x: +r.x.toFixed(2), z: +r.z.toFixed(2), y: +r.y.toFixed(2), yaw: +r.yaw.toFixed(3), vx: +r.vx.toFixed(2), vz: +r.vz.toFixed(2),
    sp: +(r.speed || 0).toFixed(1), st: +r.steer.toFixed(2), b: r.boosting || r.turbo > 0 ? 1 : 0, br: r.braking ? 1 : 0, tr: r.tier, dr: r.drift ? 1 : r.drifting ? 2 : 0, sh: +r.shield.toFixed(1),
    lap: r.lap, t: +r.t.toFixed(4), fin: r.finished ? 1 : 0, ft: r.finishTime, bl: r.bestLap, g: r.ghost > 0 ? 1 : 0, k: r.kills, n: +r.nitro.toFixed(2) };
}
function applySnapshot(c) {
  const r = racerById(c.id); if (!r || r.sim) return;
  r.net = c; r.netAge = 0;
  Object.assign(r, { lap: c.lap, t: c.t, finished: !!c.fin, finishTime: c.ft, bestLap: c.bl, boosting: !!c.b, tier: c.tr, drifting: c.dr > 0, drift: c.dr === 1 ? {} : null,
    shield: c.sh, vx: c.vx, vz: c.vz, speed: c.sp, steer: c.st, kills: c.k, nitro: c.n, braking: !!c.br });
  if (!r.wrecked) r.ghost = c.g ? Math.max(r.ghost, 0.2) : 0;
}
// Los autos remotos se mueven hacia su último estado conocido (con un poco de predicción)
function followNet(r, dt) {
  const c = r.net; if (!c) return;
  r.netAge += dt;
  const ahead = Math.min(r.netAge, 0.25);
  const tx = c.x + c.vx * ahead; const tz = c.z + c.vz * ahead;
  if (Math.hypot(tx - r.x, tz - r.z) > 25) { r.x = tx; r.z = tz; } else { const k = 1 - Math.exp(-14 * dt); r.x += (tx - r.x) * k; r.z += (tz - r.z) * k; }
  let dy = c.yaw - r.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); r.yaw += dy * (1 - Math.exp(-14 * dt));
  r.y += (c.y - r.y) * (1 - Math.exp(-14 * dt));
}
function onNetEvent(m) {
  const ev = m.ev; if (!ev || state !== 'hud') return;
  if (ev.k === 'weapon') spawnHazard(ev);
  else if (ev.k === 'hz') removeHazard(ev.hid, true);
  else if (ev.k === 'wreck') {
    const v = racerById(ev.v); const a = racerById(ev.a);
    if (v && a && !v.sim && !v.wrecked) wreckFx(v, a, ev.quiet, ev.how);
  } else if (ev.k === 'box') { const b = boxes[ev.i]; if (b) { b.cool = 5; b.g.visible = false; boxBurst(b); } }
  else if (ev.k === 'pick') { const pk = pickups[ev.i]; if (pk) { pk.cool = 8; pk.g.visible = false; } }
  else if (ev.k === 'freeze') applyFreeze(ev);
  else if (ev.k === 'bolt') applyBolt(ev);
  else if (ev.k === 'tornado') { if (!tornadoes.some((tw) => tw.id === ev.id)) spawnTornado(ev); }
  else if (ev.k === 'barrel') { const b = barrelGroups[ev.g]?.items[ev.j]; if (b) blowBarrel(b, true); }
}

// Toques (no mantener): el freno de mano, el nitro y el arma funcionan por pulsación
const taps = { hb: false, nitro: false, weapon: false };
function playerInput() {
  if (AUTOPILOT) return aiInput(player, 0.016);
  const inp = {
    throttle: keys.KeyW || keys.ArrowUp,
    reverse: keys.KeyS || keys.ArrowDown,
    steer: (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0),
    handbrake: keys.ControlLeft || keys.ControlRight || keys.ShiftLeft || keys.ShiftRight,
    hbTap: taps.hb, nitroTap: taps.nitro, fireTap: taps.weapon,
  };
  taps.hb = false; taps.nitro = false; taps.weapon = false;
  return inp;
}

const idle = { throttle: false, reverse: false, steer: 0, handbrake: false, nitro: false };
function updateRace(dt) {
  if (countdown > 0) {
    const before = Math.ceil(countdown);
    countdown -= dt;
    const now = Math.ceil(countdown);
    if (countdown <= 0) { big('¡YA!', '#39c2ff', '#04121c', 0.9); sfx.countdown(0); racers.forEach((r) => { r.started = true; }); }
    else if (now !== before && now <= 3) { big(String(now), '#ff7a1a', '#1a0d02', 0.95); sfx.countdown(now); }
  } else {
    raceTime += dt;
  }
  const racing = countdown <= 0;
  for (const r of racers) {
    if (r.wrecked > 0) { updateWreck(r, dt); continue; }
    if (r.ghost > 0) { r.ghost -= dt; r.obj.visible = r.ghost <= 0 || Math.floor(r.ghost * 10) % 2 === 0; }
    if (r.frozen > 0) r.frozen -= dt; if (r.turbo > 0) r.turbo -= dt;
    if (!r.sim) { followNet(r, dt); continue; }
    if (r.frozen > 0) { r.vx *= Math.exp(-2.2 * dt); r.vz *= Math.exp(-2.2 * dt); }   // congelado: frena en seco
    const inp = r.frozen > 0 ? idle : !racing ? idle : r.finished && r.isPlayer ? { ...idle, handbrake: true } : r.isPlayer ? playerInput() : aiInput(r, dt);
    if (racing) nitroInput(r, inp.nitroTap, raceTime);
    if (racing && weaponsOn && inp.fireTap && r.weapon) useWeapon(r);
    if (r.isPlayer) r.inp = inp;
    const loc = stepCar(r, inp, dt);
    updateRamp(r);
    if (racing) updateProgress(r, loc, raceTime);
    if (r.drifting) r.driftTime += dt;
    if (r.isPlayer && r.onSecret && !discovered.has(r.onSecret.name)) {
      discovered.add(r.onSecret.name); mid('¡PASADIZO SECRETO!', r.onSecret.name, '#ffd23f', 2.2); sfx.secret();
    }
  }
  collideCars(racers);
  updateFences(dt);
  updatePickups(dt, raceTime);
  updateBattle(dt, raceTime);
  updateTornadoes(dt, racing);
  updateBolts(dt);
  updateShards(dt);
  updateFire(dt);
  updateWorld(dt);
  // Visuales de cada auto
  for (const r of racers) {
    if (r.wrecked > 0) continue;
    r.obj.position.set(r.x, r.y, r.z);
    r.obj.rotation.y = r.yaw;
    r.obj.rotation.x = r.air ? clamp(-r.vy * 0.03, -0.35, 0.35) : r.onRamp ? -Math.atan2(r.onRamp.h, r.onRamp.len) : 0;
    for (const m of r.tail) m.emissiveIntensity = r.braking ? 5 : 0.6;
    r.shieldMesh.visible = r.shield > 1.2 || (r.shield > 0 && Math.floor(r.shield * 8) % 2 === 0);
    r.iceMesh.visible = r.frozen > 0; r.iceMesh.rotation.y += 0.01;
    if (r.shieldMesh.visible) { r.shieldMesh.rotation.y += 0.03; const k = 1 + Math.sin(raceTime * 9) * 0.04; r.shieldMesh.scale.copy(r.shieldMesh.userData.s0 ??= r.shieldMesh.scale.clone()).multiplyScalar(k); }
    r.wheelSpin += (r.speed || 0) * dt / 0.34;
    r.wheels.forEach((w, i) => { if (!w) return; w.rotation.x = r.wheelSpin; w.rotation.y = i < 2 ? -r.steer * 0.45 : 0; });
    const nt = NITRO_TIERS[r.tier || 'yellow'];
    r.flames.forEach((f) => { f.visible = !!r.boosting || r.turbo > 0; if (f.visible) f.userData.set(r.turbo > 0 && !r.boosting ? NITRO_TIERS.orange : nt); });
    if (r.drifting && Math.random() < 0.6) {
      const back = r.rearZ + 0.4; const s = Math.sin(r.yaw); const c = Math.cos(r.yaw);
      for (const side of [-0.8, 0.8]) puff(r.x + c * side + s * back, 0.4, r.z - s * side + c * back);
    }
  }
  updateSmoke(dt);
  // Enviar el estado de mis autos
  sendTimer -= dt;
  if (net.online && sendTimer <= 0) { sendTimer = 1 / 15; send({ t: 's', c: racers.filter((r) => r.sim).map(snapshot) }); }
  const level = { yellow: 1, orange: 2, blue: 2, purple: 3 }[player.tier] || 0;
  updateEngine({ speed: player.speed || 0, throttle: !!player.inp?.throttle, boosting: player.boosting ? level : 0, active: true });
  updateSkid(!!player.drifting, player.speed || 0);
  if (player.finished) {
    finishWait += dt;
    if (finishWait === dt) { const pos = standings().indexOf(player) + 1; big(`META · ${pos}º`, '#eef2f8', '#0b0f1a', 3); sfx.finish(pos); }
    if (finishWait > 7 || racers.filter((r) => r.human).every((r) => r.finished)) showResults();
  }
  // Sentido contrario: la marcha va en contra de la pista más de un segundo
  if (countdown <= 0 && !player.finished && !player.wrecked && Math.abs(player.speed || 0) > 6 && player.trackYaw != null) {
    const velYaw = Math.atan2(player.vx, player.vz);
    player.wrongWay = Math.cos(velYaw - player.trackYaw) < -0.3 ? (player.wrongWay || 0) + dt : 0;
  } else player.wrongWay = 0;
  $('hud-wrong').classList.toggle('on', player.wrongWay > 1);
  updateHud(dt);
}

// ── Intro: carrera de exhibición real (8 bots) con cámara de cine ──
const attract = { on: false, t: 0, shot: 0, shotT: 0 };
function startAttract() {
  for (const r of racers) { world.remove(r.obj); removeTag(r); }
  resetBattle();
  const rnd = seeded(7);
  racers = CARS.map((def, k) => {
    const r = new Racer(`Bot ${BOT_NAMES[k]}`, def, 'bot', `bot${k}`, PAINTS[k % PAINTS.length][1], null, randomLook(rnd));
    r.sim = true; r.skill = 0.9 + rnd() * 0.08; return r;
  });
  player = null;
  racers.forEach((r, i) => {
    const row = Math.floor(i / 2); const col = i % 2;
    const t = 0.02 - (row * 8) / main.length;
    const p = main.pointAt(t); const tan = main.tangentAt(t); const left = new THREE.Vector3(-tan.z, 0, tan.x);
    p.addScaledVector(left, col ? 3.6 : -3.6);
    r.place(p.x, p.z, Math.atan2(tan.x, tan.z)); r.started = true; r.nitro = 0.6;
    world.add(r.obj);
  });
  Object.assign(attract, { on: true, t: 0, shot: 0, shotT: 0 });
}
function stopAttract() {
  if (!attract.on) return;
  attract.on = false;
  for (const r of racers) world.remove(r.obj);
  racers = []; resetBattle();
}
function updateAttract(dt) {
  attract.t += dt; attract.shotT += dt;
  for (const r of racers) {
    if (r.wrecked > 0) { updateWreck(r, dt); continue; }
    const inp = aiInput(r, dt); inp.fireTap = false;                  // sin armas: solo carrera
    nitroInput(r, inp.nitroTap, attract.t);
    const loc = stepCar(r, inp, dt); updateRamp(r); updateProgress(r, loc, attract.t);
    r.obj.position.set(r.x, r.y, r.z); r.obj.rotation.y = r.yaw;
    r.obj.rotation.x = r.air ? clamp(-r.vy * 0.03, -0.35, 0.35) : r.onRamp ? -Math.atan2(r.onRamp.h, r.onRamp.len) : 0;
    r.wheelSpin += (r.speed || 0) * dt / 0.34;
    r.wheels.forEach((w, i) => { if (!w) return; w.rotation.x = r.wheelSpin; w.rotation.y = i < 2 ? -r.steer * 0.45 : 0; });
    const nt = NITRO_TIERS[r.tier || 'yellow'];
    r.flames.forEach((f) => { f.visible = !!r.boosting || r.turbo > 0; if (f.visible) f.userData.set(r.turbo > 0 && !r.boosting ? NITRO_TIERS.orange : nt); });
    for (const m of r.tail) m.emissiveIntensity = r.braking ? 5 : 0.6;
  }
  collideCars(racers);
  updatePickups(dt, attract.t); updateFire(dt); updateSmoke(dt); updateWorld(dt);
  // Planos que se alternan cada 5 s: persecución baja, travelling lateral y plano general alto
  if (attract.shotT > 5) { attract.shotT = 0; attract.shot = (attract.shot + 1) % 3; }
  const order = [...racers].sort((a, b) => b.progress - a.progress);
  const lead = order[Math.min(order.length - 1, attract.shot === 2 ? 3 : 0)];
  const fx = Math.sin(lead.yaw); const fz = Math.cos(lead.yaw); const lx = -fz; const lz = fx;
  const want = new THREE.Vector3(); const look = new THREE.Vector3(lead.x + fx * 6, 1, lead.z + fz * 6);
  if (attract.shot === 0) want.set(lead.x - fx * 7 + lx * 1.5, 1.3, lead.z - fz * 7 + lz * 1.5);
  else if (attract.shot === 1) { want.set(lead.x + lx * 9 + fx * 2, 1.8, lead.z + lz * 9 + fz * 2); look.set(lead.x, 0.8, lead.z); }
  else { want.set(lead.x - fx * 30 + lx * 12, 16, lead.z - fz * 30 + lz * 12); look.set(lead.x + fx * 10, 0, lead.z + fz * 10); }
  if (attract.shotT < dt * 1.5) camera.position.copy(want); else camera.position.lerp(want, 1 - Math.exp(-5 * dt));
  camera.lookAt(look);
  if (camera.fov !== 58) { camera.fov = 58; camera.updateProjectionMatrix(); }
  const sun = world.userData.sun; sun.target.position.set(lead.x, 0, lead.z); sun.position.set(lead.x, 0, lead.z).addScaledVector(SUN_DIR, 220);
}

function standings() {
  return [...racers].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished !== b.finished) return a.finished ? -1 : 1;
    return b.progress - a.progress;
  });
}

// ── Mensajes: grande al centro, banda media y avisos pequeños ──
const msgTimers = { big: 0, mid: 0 };
function big(text, c = '#ff7a1a', fg = '#1a0d02', secs = 1.2) {
  const el = $('msg-big'); el.querySelector('b').textContent = text; el.style.setProperty('--c', c); el.style.setProperty('--fg', fg);
  el.classList.remove('on'); void el.offsetWidth; el.classList.add('on'); msgTimers.big = secs;
}
function mid(text, sub = '', c = '#ffb347', secs = 1.4) {
  const el = $('msg-mid'); el.querySelector('b').textContent = text; el.querySelector('span').textContent = sub; el.style.setProperty('--c', c);
  el.classList.remove('on'); void el.offsetWidth; el.classList.add('on'); msgTimers.mid = secs;
}
function toast(text, c = '#eef2f8', img = null, secs = 1.4) {
  const box = $('toasts'); const d = document.createElement('div');
  d.style.setProperty('--c', c); if (!img) d.className = 'no-img';
  d.innerHTML = `${img ? `<img src="${iconSrc(img)}" alt="">` : ''}${esc(text)}`;
  box.prepend(d); while (box.children.length > 4) box.lastChild.remove();
  setTimeout(() => d.remove(), secs * 1000);
}
function flash(text, seconds, small = false) { if (small) mid(text, '', '#ffb347', seconds); else big(text, '#ff7a1a', '#1a0d02', seconds); }
function addFeed(a, v, how) {
  const feed = $('feed'); const d = document.createElement('div');
  const icon = how === 'missile' ? '<img src="img/misil.png" alt="misil">' : how === 'mine' ? '<img src="img/mina.png" alt="mina">' : how === 'bolt' ? '<img src="img/rayo.svg" alt="rayo">'
    : '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#39c2ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="embestida"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg>';
  const nm = (r) => `<span style="color:${r.isPlayer ? 'var(--orange)' : esc(r.paint)}">${r.isPlayer ? 'Tú' : esc(r.name)}</span>`;
  d.innerHTML = `${nm(a)}${icon}${a === v ? '<span>se derribó</span>' : nm(v)}`;
  feed.prepend(d); while (feed.children.length > 4) feed.lastChild.remove();
  setTimeout(() => d.remove(), 6000);
}
let lastWeapon = null;
let rollStep = -1;
function weaponPop() { const w = $('weapon'); w.classList.remove('pop'); void w.offsetWidth; w.classList.add('pop'); }

// ── Etiquetas con el nombre encima de cada auto ──
const tagEls = new Map();
const tmpV = new THREE.Vector3();
function removeTag(r) { const el = tagEls.get(r); if (el) { el.remove(); tagEls.delete(r); } }
function updateTags(order) {
  const box = $('tags'); const W = innerWidth; const H = innerHeight;
  for (const r of racers) {
    if (r.isPlayer) continue;
    let el = tagEls.get(r);
    if (!el) {
      el = document.createElement('div'); el.className = 'tag3d';
      el.innerHTML = `<div style="border-color:${esc(r.paint)}"><b style="background:${esc(r.paint)}"></b><span>${esc(r.name)}</span></div><i style="background:${esc(r.paint)}"></i>`;
      box.appendChild(el); tagEls.set(r, el);
    }
    const d = Math.hypot(r.x - camera.position.x, r.z - camera.position.z);
    tmpV.set(r.x, r.y + 1.9, r.z).project(camera);
    const visible = !r.wrecked && d < 170 && tmpV.z < 1 && Math.abs(tmpV.x) < 1.1 && Math.abs(tmpV.y) < 1.1;
    el.style.display = visible ? '' : 'none';
    if (!visible) continue;
    const s = clamp(16 / Math.max(d, 1), 0.5, 1);
    el.style.transform = `translate(${(tmpV.x * 0.5 + 0.5) * W}px, ${(-tmpV.y * 0.5 + 0.5) * H}px) translate(-50%, -100%) scale(${s.toFixed(2)})`;
    el.querySelector('b').textContent = order.indexOf(r) + 1;
  }
}

let warnBeat = -1;
const hudFx = { lap: null, pos: null, dir: 0, t: 0 };   // destellos del marcador: verde al adelantar, rojo al perder puesto
function updateHud(dt) {
  for (const k of ['big', 'mid']) if (msgTimers[k] > 0 && (msgTimers[k] -= dt) <= 0) $(`msg-${k}`).classList.remove('on');
  const order = standings();
  const pos = order.indexOf(player);
  if (hudFx.lap !== player.lap) { if (hudFx.lap != null) { const pl = $('hud-lap').parentElement; pl.classList.remove('bump'); void pl.offsetWidth; pl.classList.add('bump'); } hudFx.lap = player.lap; }
  if (hudFx.pos !== pos) { if (hudFx.pos != null && countdown <= 0) { hudFx.dir = pos < hudFx.pos ? 1 : -1; hudFx.t = 0.9; } hudFx.pos = pos; }
  hudFx.t = Math.max(0, (hudFx.t || 0) - dt);
  $('hud-lap').innerHTML = `${clamp(player.lap, 1, LAPS)}<span>/${LAPS}</span>`;
  $('hud-time').textContent = fmtTime(raceTime);
  $('hud-speed').textContent = Math.round(Math.abs(player.speed || 0) * 3.6);
  // Posiciones: los 3 primeros y los que tienes cerca
  const vis = new Set(order.length <= 9 ? order.keys() : [0, 1, 2, pos - 2, pos - 1, pos, pos + 1, pos + 2].filter((i) => i >= 0 && i < order.length));
  let rows = ''; let prev = -1;
  for (const i of [...vis].sort((a, b) => a - b)) {
    if (i > prev + 1) rows += '<div class="brow gap-row">···</div>';
    const r = order[i];
    const gap = i === 0 ? 'LÍDER' : r.wrecked ? 'FUERA' : r.finished ? 'META' : `+${Math.max(0, (order[0].progress - r.progress) * main.length / 60).toFixed(1)}`;
    const flash = r.isPlayer && hudFx.t > 0 ? ` style="background:rgba(${hudFx.dir > 0 ? '47,191,113' : '216,50,43'},${(0.18 + 0.5 * hudFx.t / 0.9).toFixed(2)})"` : '';
    rows += `<div class="brow ${r.isPlayer ? 'you' : ''}"${flash}><span class="p">${i + 1}</span><i class="dia" style="background:${esc(r.paint)}"></i><span class="n">${r.isPlayer ? 'Tú' : esc(r.name)}</span><span class="g">${gap}</span></div>`;
    prev = i;
  }
  $('board-rows').innerHTML = rows;
  // Nitro por segmentos
  const b = player.boost; const nt = b ? NITRO_TIERS[b.tier] : null;
  const full = player.nitro >= 0.999;
  const col = nt ? nt.color : full ? '#b45cff' : '#e8eef8';
  const n = Math.round(player.nitro * 12);
  [...$('nitro-segs').children].forEach((s, i) => { s.style.background = i < n ? col : '#ffffff22'; });
  $('hud-tier').textContent = nt ? `NITRO · ${nt.name}${nt.perfect && b.tier === 'blue' ? ' PERFECTO' : ''}` : full ? 'NITRO LLENO · DOBLE TOQUE' : player.nitro > 0.08 ? 'NITRO LISTO' : 'NITRO VACÍO';
  $('hud-tier').style.color = nt ? nt.color : full ? '#b45cff' : '#9aa6bb';
  $('hud-pct').textContent = `${Math.round(player.nitro * 100)}%`;
  const waiting = b && b.tier === 'yellow' && !b.upgraded;
  $('hud-timing').classList.toggle('on', !!waiting);
  if (waiting) $('hud-cursor').style.left = `${Math.min(100, (b.sweep / NITRO_SWEEP) * 100)}%`;
  $('hud-drift').classList.toggle('on', !!player.drifting);
  // Arma
  if (player.rolling > 0) {
    // ruleta: los iconos pasan rápido y frenan hasta caer en el arma
    const e = ROLL_TIME - player.rolling; const step = Math.floor(16 * e - 4 * e * e);
    if (step !== rollStep) { rollStep = step; $('weapon-img').src = iconSrc(WEAPONS[WEAPON_KINDS[step % WEAPON_KINDS.length]].img); sfx.click(); }
    $('weapon').classList.add('on', 'rolling'); lastWeapon = '__roll';
  } else if (rollStep !== -1) { rollStep = -1; $('weapon').classList.remove('rolling'); }
  if (player.weapon !== lastWeapon && !(player.rolling > 0)) {
    lastWeapon = player.weapon;
    $('weapon').classList.toggle('on', !!player.weapon);
    if (player.weapon) $('weapon-img').src = iconSrc(WEAPONS[player.weapon].img);
    $('weapon').setAttribute('aria-label', player.weapon ? `Arma: ${WEAPONS[player.weapon].name}, tecla E` : 'Sin arma');
  }
  $('weapon').style.display = weaponsOn ? '' : 'none';
  const danger = hazards.some((h) => h.kind === 'missile' && h.target === player);
  $('hud-warn').classList.toggle('on', danger);
  if (danger && Math.floor(raceTime * 4) !== warnBeat) { warnBeat = Math.floor(raceTime * 4); if (warnBeat % 2 === 0) sfx.warn(); }
  // Minimapa
  const mm = $('minimap'); const g = mm.getContext('2d');
  g.clearRect(0, 0, mm.width, mm.height); g.drawImage(minimapBg, 0, 0);
  for (const r of racers) {
    if (r.isPlayer) continue;
    const [x, y] = minimapMap(r.x, r.z);
    g.fillStyle = r.paint; g.strokeStyle = '#0b0f1a'; g.lineWidth = 1.5;
    g.beginPath(); g.arc(x, y, 3.4, 0, Math.PI * 2); g.fill(); g.stroke();
  }
  const [px, py] = minimapMap(player.x, player.z);
  g.fillStyle = '#ff7a1a'; g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.arc(px, py, 5.5, 0, Math.PI * 2); g.fill(); g.stroke();
  updateTags(order);
}

function showResults() {
  const rows = standings();
  const pos = rows.indexOf(player) + 1;
  $('res-sub').textContent = `Costa Dorada · ${LAPS} ${LAPS === 1 ? 'vuelta' : 'vueltas'}`;
  $('res-title').innerHTML = `Terminaste <span style="color:var(--amber)">${pos}º</span>`;
  const step = (r, p, h, bg) => (r ? `<div><i class="dia" style="background:${esc(r.paint)}"></i><b class="nm">${r.isPlayer ? 'Tú' : esc(r.name)}</b><small>${r.def.name}</small>
    <div class="step" style="height:${h}px;background:${bg}"><b>${p}</b></div></div>` : '<div></div>');
  $('podium').innerHTML = step(rows[1], 2, 170, '#c9ced8') + step(rows[0], 1, 220, '#ffb347') + step(rows[2], 3, 130, '#e08a52');
  $('res-stats').innerHTML = `<div><small>DERRIBOS</small><b>${player.kills}</b></div><div><small>MEJOR VUELTA</small><b>${fmtTime(player.bestLap)}</b></div><div><small>DERRAPE</small><b>${Math.round(player.driftTime)} s</b></div>`;
  $('res-rows').innerHTML = rows.map((r, i) => `<div class="res-row ${r.isPlayer ? 'you' : ''}"><span class="p">${i + 1}</span>
    <span class="nm"><i class="dia" style="background:${esc(r.paint)}"></i>${r.isPlayer ? 'Tú' : esc(r.name)}</span><span class="c">${r.def.name}</span>
    <span class="t">${r.finished ? fmtTime(r.finishTime) : 'En carrera'}</span><span class="t">${fmtTime(r.bestLap)}</span><span class="t">${r.kills}</span></div>`).join('');
  const host = amHost();
  $('again').disabled = !host; $('again').querySelector('span').textContent = host ? 'Revancha' : 'Espera al anfitrión';
  for (const r of racers) removeTag(r);
  show('results');
}

// ───────────────────────── Cámara ─────────────────────────
const camPos = new THREE.Vector3();
let camBlend = 0.12;
const CAM_NEAR = 6.0; const CAM_FAR = 7.2;   // distancia de la cámara: parado / a tope
let camYaw = 0; let camDist = CAM_NEAR;
function snapCamera() {
  camYaw = player.yaw; camDist = CAM_NEAR;
  camPos.set(player.x - Math.sin(camYaw) * camDist, 2.15, player.z - Math.cos(camYaw) * camDist);
  camera.position.copy(camPos);
}
function updateCamera(dt) {
  const sp = Math.hypot(player.vx, player.vz);
  // En derrape la cámara sigue a la dirección de la velocidad, no al morro
  const velYaw = sp > 3 ? Math.atan2(player.vx, player.vz) : player.yaw;
  camBlend = lerp(camBlend, player.drifting ? 0.5 : 0.12, 1 - Math.exp(-3 * dt));
  let diff = velYaw - player.yaw; diff = Math.atan2(Math.sin(diff), Math.cos(diff));
  const wantYaw = player.yaw + diff * camBlend;
  // Solo se suaviza el ángulo; la distancia es fija respecto al auto (antes el retraso la alejaba a alta velocidad)
  let dy = wantYaw - camYaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  camYaw += dy * (1 - Math.exp(-6 * dt));
  camDist = lerp(camDist, CAM_NEAR + Math.min(CAM_FAR - CAM_NEAR, sp * 0.018), 1 - Math.exp(-2 * dt));   // parado 6 m; a tope 7,2 m
  const dx = Math.sin(camYaw); const dz = Math.cos(camYaw);
  camPos.set(player.x - dx * camDist, 2.15 + Math.min(0.35, sp * 0.005) + player.y * 0.8, player.z - dz * camDist);
  camera.position.copy(camPos);
  player.shake = Math.max(0, player.shake - dt * 2.5);
  if (player.shake > 0 || player.boosting) {
    const level = { yellow: 1, orange: 2, blue: 2, purple: 3 }[player.tier] || 1;   // tier es un nombre, no un número
    const k = player.shake * 0.35 + (player.boosting ? 0.03 * level : 0);
    camera.position.x += (Math.random() - 0.5) * k; camera.position.y += (Math.random() - 0.5) * k;
  }
  camera.lookAt(player.x + dx * 4, 1.0 + player.y * 0.8, player.z + dz * 4);
  camera.fov = lerp(camera.fov, player.boosting ? NITRO_TIERS[player.tier || 'yellow'].fov : 66 + Math.min(3, sp * 0.04), 1 - Math.exp(-4 * dt));
  camera.updateProjectionMatrix();
  const sun = world.userData.sun;
  sun.target.position.set(player.x, 0, player.z);
  sun.position.set(player.x, 0, player.z).addScaledVector(SUN_DIR, 220);
}

// ───────────────────────── Entrada ─────────────────────────
const GAME_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyR', 'KeyE']);
// El navegador solo deja sonar el audio tras un gesto del usuario
addEventListener('pointerdown', () => initAudio());
addEventListener('click', (e) => { if (e.target.closest('button')) sfx.click(); });
addEventListener('keydown', (e) => {
  initAudio();
  if (state === 'intro') { e.preventDefault(); enterMenu(); return; }
  if (e.target.tagName === 'INPUT') { if (e.code === 'Enter' && e.target.id === 'nick') $('create').focus(); return; }
  if (e.code === 'KeyM') { flashMute(toggleMute()); return; }
  if (state === 'hud') {
    if (GAME_KEYS.has(e.code) || e.ctrlKey) e.preventDefault();   // evita Ctrl+D, Ctrl+S… mientras frenas
    if (!e.repeat && /^(Control|Shift)/.test(e.code)) taps.hb = true;
    if (!e.repeat && e.code === 'Space') taps.nitro = true;
    if (!e.repeat && e.code === 'KeyE') taps.weapon = true;
    keys[e.code] = true;
    if (e.code === 'KeyR' && countdown <= 0 && !player.finished && !player.wrecked) respawn(player);
    return;
  }
  if (state === 'garage') {
    if (e.code === 'KeyA' || e.code === 'ArrowLeft') pickCar(selected - 1);
    if (e.code === 'KeyD' || e.code === 'ArrowRight') pickCar(selected + 1);
    if (e.code === 'Enter') confirmCar();
  }
});
addEventListener('keyup', (e) => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

function flashMute(muted) {
  $('mute').textContent = muted ? 'Sin sonido (M)' : 'Sonido (M)';
  if (state === 'hud') toast(muted ? 'SONIDO DESACTIVADO' : 'SONIDO ACTIVADO', '#9aa6bb', null, 1);
}

async function lockKeyboard() {
  // Ctrl+W cierra la pestaña en Chrome; en pantalla completa con Keyboard Lock el juego sí la recibe.
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    await navigator.keyboard?.lock?.([...GAME_KEYS]);
  } catch { /* sin pantalla completa: Shift sigue sirviendo de freno */ }
}
function unlockKeyboard() { navigator.keyboard?.unlock?.(); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); }

// Botones
$('intro').onclick = () => enterMenu();
$('create').onclick = () => { saveNick(); send({ t: 'create', name: nick(), room: `Sala de ${nick()}`, max: 20 }); };
$('rooms').onclick = (e) => { const b = e.target.closest('[data-room]'); if (b) { saveNick(); send({ t: 'join', name: nick(), roomId: b.dataset.room }); } };
$('room').addEventListener('click', (e) => {
  const b = e.target.closest('[data-set]'); if (!b || !amHost() || !net.room) return;
  const k = b.dataset.set; send({ t: 'settings', [k]: net.room[k] + Number(b.dataset.d) });
});
$('set-weapons').onclick = () => { if (amHost()) send({ t: 'settings', weapons: !net.room.weapons }); };
$('open-maps').onclick = () => enterMaps();
$('maps-ok').onclick = () => { if (amHost()) send({ t: 'settings', map: 'costa' }); show('room'); renderRoom(); };
$('maps-back').onclick = () => { show('room'); renderRoom(); };
$('start').onclick = () => { if (!AUTOPILOT) lockKeyboard(); send({ t: 'start' }); };
$('change-car').onclick = () => { send({ t: 'ready', ready: false }); enterGarage(); };
$('leave').onclick = () => { send({ t: 'leave' }); net.room = null; enterMenu(); };
$('prev').onclick = () => pickCar(selected - 1);
$('next').onclick = () => pickCar(selected + 1);
$('car-pills').onclick = (e) => { const b = e.target.closest('[data-car]'); if (b) pickCar(Number(b.dataset.car)); };
$('look-tabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) { lookTab = b.dataset.tab; renderLookPanel(CARS[selected]); } };
$('look-body').onclick = (e) => {
  const n = e.target.closest('[data-num]');
  if (n) { look.num = look.num + Number(n.dataset.num); if (look.num > 99) look.num = -1; if (look.num < -1) look.num = 99; showGarageCar(); return; }
  const b = e.target.closest('[data-k]'); if (!b) return;
  const { k, v } = b.dataset;
  if (k === 'paint') paint = v; else if (k === 'stripe') stripe = v === stripe ? null : v; else look[k] = v;
  showGarageCar();
};
$('choose').onclick = () => confirmCar();
// Garaje: arrastra con el ratón (o el dedo) para girar el auto a tu gusto
addEventListener('pointerdown', (e) => {
  if (state !== 'garage' || e.target.closest('aside, nav, header, button')) return;
  garageDrag.on = true; garageDrag.x = e.clientX; garageDrag.last = performance.now(); document.body.classList.add('dragging');
});
addEventListener('pointermove', (e) => {
  if (!garageDrag.on) return;
  garageAngle += (e.clientX - garageDrag.x) * 0.012; garageDrag.x = e.clientX; garageDrag.last = performance.now();
});
addEventListener('pointerup', () => { if (garageDrag.on) { garageDrag.on = false; garageDrag.last = performance.now(); document.body.classList.remove('dragging'); } });
$('mute').onclick = () => { initAudio(); flashMute(toggleMute()); };
$('again').onclick = () => { if (!amHost()) return; send({ t: 'end' }); setTimeout(() => send({ t: 'start' }), 150); };
$('to-room').onclick = () => { unlockKeyboard(); if (amHost()) send({ t: 'end' }); show('room'); renderRoom(); };

// ───────────────────────── Bucle principal ─────────────────────────
let last = performance.now();
const racingView = () => state === 'hud' || (state === 'results' && racers.length) || state === 'intro';
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000) * TIME_SCALE;
  last = now;
  if (racingView()) {
    if (state === 'intro' && attract.on) {
      const steps = Math.ceil(dt / 0.02);
      for (let i = 0; i < steps; i += 1) updateAttract(dt / steps);
    } else if (state === 'hud') {
      // subpasos para que la física sea estable aunque se acelere la simulación
      const steps = Math.ceil(dt / 0.02);
      for (let i = 0; i < steps; i += 1) updateRace(dt / steps);
      updateCamera(dt);
    }
    renderer.toneMappingExposure = 1.05;
    composer.render();
  } else if (state === 'garage' || state === 'room' || state === 'maps') {
    if (performance.now() - garageDrag.last > 2500) garageAngle += dt * 0.35;   // gira solo si no lo estás moviendo
    const wide = innerWidth > 900;
    garageCam.position.set(wide ? 5.6 : 1.2, 3.1, wide ? 5.4 : 8.2);    // de lado y algo elevada: se ven el costado y el capó
    garageCam.lookAt(wide ? 1.9 : 0, 0.55, 0);   // deja sitio al panel de la derecha
    if (garageCar) {
      garageFx.enter = Math.min(1, garageFx.enter + dt / 0.6); garageFx.pulse = Math.min(1, garageFx.pulse + dt / 0.35);
      const e = garageFx.enter; const back = 1 + 2.2 * (e - 1) ** 3 + 1.2 * (e - 1) ** 2;   // sale de arriba y rebota al posarse
      garageCar.position.y = 0.38 + (1 - back) * 1.4;
      garageCar.scale.setScalar(0.98 * (0.9 + 0.1 * Math.min(1, back)) * (1 + 0.035 * Math.sin(Math.PI * garageFx.pulse)));
      garageCar.rotation.y = garageAngle + (1 - e) ** 2 * 2.4;          // entra girando
    }
    renderer.toneMappingExposure = 0.78;   // el estudio refleja mucho: sin esto la pintura se ve lavada
    renderer.render(garage, garageCam);
  }
  requestAnimationFrame(frame);
}

// ───────────────────────── Arranque ─────────────────────────
(async () => {
  buildGarage();
  const online = connect();
  await loadCars((p) => { $('loading-bar').style.width = `${Math.round(p * 60)}%`; });
  $('loading-text').textContent = 'Cargando objetos de la pista…';
  await loadProps();
  $('loading-bar').style.width = '75%';
  $('loading-text').textContent = 'Construyendo Costa Dorada…';
  await new Promise((r) => setTimeout(r, 30));
  buildWorld();
  $('loading-bar').style.width = '100%';
  renderer.compile(world, camera);
  await online;
  selected = clamp(Number(store.get('tc-car') ?? 3) || 0, 0, CARS.length - 1);
  paint = store.get('tc-paint') || paint;
  stripe = store.get('tc-stripe') || null;
  try { look = sanitizeLook(JSON.parse(store.get('tc-look') || 'null')); } catch { look = sanitizeLook(null); }
  if (AUTOPILOT) {                                                          // prueba: carrera directa contra bots
    $('nick').value = 'Piloto';
    send({ t: 'create', name: 'Piloto', room: 'Prueba', max: 8 });
    store.set('tc-stripe', stripe || '');
  sendCar(); send({ t: 'ready', ready: true });
    send({ t: 'settings', bots: 5 });
    setTimeout(() => send({ t: 'start' }), 300);
  } else { startAttract(); show('intro'); }
  window.__game = { get state() { return state; }, get racers() { return racers; }, get player() { return player; }, main, secrets, CHECKPOINTS, net, send,
    standings, get raceTime() { return raceTime; }, enterMenu, enterGarage, confirmCar,
    tick(seconds, input) {   // prueba: simula sin depender de que la pestaña esté visible
      for (let t = 0; t < seconds; t += 0.02) { if (input) input(t); if (state === 'intro') { updateAttract(0.02); continue; } updateRace(0.02); updateCamera(0.02); }
    },
    camera, world, renderer, composer, tornadoes, spawnTornado, keys, taps, CARS, hazards, boxes, solids, barrelGroups, get ramp() { return ramp; }, ramps, useWeapon,
    shot(view = 'world') { if (view === 'garage') renderer.render(garage, garageCam); else renderer.render(world, camera); return renderer.domElement.toDataURL('image/jpeg', 0.8); } };
  requestAnimationFrame(frame);
})();
