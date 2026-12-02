// Sonido 100 % sintetizado con Web Audio: sin archivos externos.

// ───────── Niveles (ganancia lineal). Pensados para que explosión + motor + música no saturen ─────────
const MASTER_VOL = 0.75;   // salida general, antes del compresor
const SFX_VOL = 0.75;      // efectos sueltos (con envío a reverb)
const CAR_VOL = 0.8;       // motor y derrape (secos, sin reverb)
const MUSIC_VOL = 0.3;     // música, por debajo de los efectos
const REVERB_VOL = 0.35;   // retorno de la reverb
const ENGINE_ON = 0.2;     // motor acelerando
const ENGINE_OFF = 0.13;   // retención (sin gas)
const ENGINE_IDLE = 0.09;  // ralentí parado
const SKID_VOL = 0.09;     // derrape a velocidad máxima

let ctx = null;
let master; let sfxBus; let carBus; let musicBus; let padBus; let revIn; let delayIn; let delay; let noiseBuf;
let muted = false;
const engine = {};
const skid = {};
const music = { timer: null, step: 0, next: 0, track: null };

export function initAudio() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = new AC();
  master = gainNode(muted ? 0 : MASTER_VOL);
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -12; comp.knee.value = 6; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.2;
  master.connect(comp).connect(ctx.destination);
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i += 1) d[i] = Math.random() * 2 - 1;
  // reverb de convolución con respuesta generada (ruido estéreo que decae)
  const conv = ctx.createConvolver(); conv.buffer = impulse(1.2);
  revIn = ctx.createGain();
  revIn.connect(conv).connect(gainNode(REVERB_VOL)).connect(master);
  sfxBus = gainNode(SFX_VOL); sfxBus.connect(master);
  carBus = gainNode(CAR_VOL); carBus.connect(master);
  musicBus = gainNode(MUSIC_VOL); musicBus.connect(master);
  musicBus.connect(gainNode(0.25)).connect(revIn);
  padBus = gainNode(1); padBus.connect(musicBus);
  // delay con realimentación filtrada para el arpegio
  delayIn = gainNode(0.3); delay = ctx.createDelay(1);
  const dl = filt('lowpass', 2500);
  delayIn.connect(delay).connect(dl).connect(gainNode(0.35)).connect(delay);
  dl.connect(musicBus);
  buildEngine();
  buildSkid();
  // lluvia de fondo: ruido rosa suave, filtrado, siempre sonando por debajo de todo
  const rainSrc = ctx.createBufferSource(); rainSrc.buffer = noiseBuf; rainSrc.loop = true;
  rainSrc.connect(filt('highpass', 400)).connect(filt('lowpass', 5200)).connect(gainNode(0.05)).connect(master);
  rainSrc.start();
  if (music.track) startMusic(music.track);
}

export function toggleMute() {
  muted = !muted;
  if (ctx) master.gain.setTargetAtTime(muted ? 0 : MASTER_VOL, ctx.currentTime, 0.05);
  return muted;
}

// ───────── Utilidades ─────────
function gainNode(v) { const g = ctx.createGain(); g.gain.value = v; return g; }
function filt(type, freq, q = 0.7, gain = 0) { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; f.gain.value = gain; return f; }
const noise = () => { const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true; return s; };
function impulse(sec) {
  const len = Math.floor(ctx.sampleRate * sec); const b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c += 1) { const d = b.getChannelData(c); for (let i = 0; i < len; i += 1) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3; }
  return b;
}
// envolvente: ataque lineal, caída exponencial
function env(g, t, peak, a, dur) { g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); }
// salida de un efecto: seco + envío a reverb
function out(node, rev = 0.15) { node.connect(sfxBus); if (rev) node.connect(gainNode(rev)).connect(revIn); }

function tone(freq, when, dur, { type = 'sine', vol = 0.2, to = 0, detune = 0, a = 0.005, rev = 0.15, lp = 0 } = {}) {
  const t = ctx.currentTime + when;
  const o = ctx.createOscillator(); o.type = type; o.detune.value = detune; o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain(); env(g, t, vol, a, dur);
  (lp ? o.connect(filt('lowpass', lp)) : o).connect(g); out(g, rev);
  o.start(t); o.stop(t + dur + 0.05);
}

function nz(when, dur, { type = 'lowpass', f = 1000, to = 0, q = 0.7, vol = 0.2, a = 0.003, rev = 0.15 } = {}) {
  const t = ctx.currentTime + when;
  const s = noise(); const fl = filt(type, f, q); fl.frequency.setValueAtTime(f, t);
  if (to) fl.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain(); env(g, t, vol, a, dur);
  s.connect(fl).connect(g); out(g, rev);
  s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.05);
}

// campana FM suave: dos portadoras algo desafinadas + moduladora que se apaga
function bell(freq, when, dur = 0.6, vol = 0.14, ratio = 2) {
  const t = ctx.currentTime + when;
  const g = ctx.createGain(); env(g, t, vol * 0.5, 0.004, dur); out(g, 0.3);
  const m = ctx.createOscillator(); m.frequency.value = freq * ratio;
  const mg = ctx.createGain(); mg.gain.setValueAtTime(freq * 1.2, t); mg.gain.exponentialRampToValueAtTime(freq * 0.02, t + dur * 0.6);
  m.connect(mg); m.start(t); m.stop(t + dur + 0.05);
  [0, 7].forEach((cents) => {
    const c = ctx.createOscillator(); c.frequency.value = freq; c.detune.value = cents;
    mg.connect(c.frequency); c.connect(g); c.start(t); c.stop(t + dur + 0.05);
  });
}

// ───────── Motor: armónicos desafinados -> saturación -> filtro resonante + capas de ruido y turbo ─────────
function shaperCurve(k) {
  const n = 1024; const c = new Float32Array(n);
  for (let i = 0; i < n; i += 1) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(k * x) / Math.tanh(k); }
  return c;
}

function buildEngine() {
  const e = engine;
  e.out = gainNode(0); e.out.connect(carBus);
  e.lp = filt('lowpass', 600, 5); e.lp.connect(e.out);
  const shaper = ctx.createWaveShaper(); shaper.curve = shaperCurve(2.5); shaper.oversample = '2x'; shaper.connect(e.lp);
  e.drive = gainNode(0.6); e.drive.connect(shaper);
  // [múltiplo de la frecuencia de encendido, forma, nivel, desafinado en cents]
  e.oscs = [[1, 'sawtooth', 0.5, 0], [1, 'sawtooth', 0.4, 9], [0.5, 'square', 0.35, 0], [2, 'sawtooth', 0.18, -6], [3, 'square', 0.08, 4]]
    .map(([m, type, v, det]) => {
      const o = ctx.createOscillator(); o.type = type; o.detune.value = det;
      o.connect(gainNode(v)).connect(e.drive); o.start();
      return { o, m };
    });
  // escape: ruido grave pulsado al ritmo del motor (borboteo en retención)
  e.exF = filt('bandpass', 200, 1.2); e.exAM = gainNode(0.5); e.exG = gainNode(0);
  e.lfo = ctx.createOscillator(); e.lfo.type = 'square'; e.lfo.connect(gainNode(0.5)).connect(e.exAM.gain);
  const ex = noise(); ex.connect(e.exF).connect(e.exAM).connect(e.exG).connect(e.out);
  // admisión: ruido medio que sube con las vueltas
  e.inF = filt('bandpass', 1000, 2); e.inG = gainNode(0);
  const inn = noise(); inn.connect(e.inF).connect(e.inG).connect(e.out);
  // turbo / nitro: soplido en banda + silbido agudo
  e.tbF = filt('bandpass', 2000, 2); e.tbG = gainNode(0);
  const tb = noise(); tb.connect(e.tbF).connect(e.tbG).connect(carBus);
  e.whine = ctx.createOscillator(); e.whine.type = 'triangle'; e.whG = gainNode(0); e.whine.connect(e.whG).connect(carBus);
  e.lfo.start(); ex.start(); inn.start(0, 0.7); tb.start(0, 1.3); e.whine.start();
}

// petardeo suelto al soltar gas
function pop() {
  const t = ctx.currentTime; const s = noise(); const g = ctx.createGain();
  env(g, t, 0.3 + Math.random() * 0.2, 0.002, 0.04 + Math.random() * 0.05);
  s.connect(filt('lowpass', 500 + Math.random() * 700, 2)).connect(g).connect(carBus);
  s.start(t, Math.random()); s.stop(t + 0.15);
}

const GEARS = [0, 40, 75, 110, 150, 195, 999];   // km/h al que cambia de marcha
export function updateEngine({ speed, throttle, boosting, active }) {
  if (!ctx || !engine.out) return;
  const e = engine; const t = ctx.currentTime;
  const boost = Number(boosting) || 0;   // nivel de nitro 0..3 (puede llegar false)
  const kmh = Math.abs(speed || 0) * 3.6;
  let g = 1; while (kmh > GEARS[g]) g += 1;
  const lo = GEARS[g - 1]; const hi = Math.min(GEARS[g], 260);
  if (g > (e.gear || 1) && throttle) e.shiftUntil = t + 0.14;   // subida de marcha: hueco breve
  e.gear = g;
  const shifting = t < (e.shiftUntil || 0);
  e.jit = (e.jit || 0) * 0.9 + (Math.random() - 0.5) * 0.02;
  const rpm = Math.min(1.1, 0.2 + 0.8 * Math.min(1, (kmh - lo) / (hi - lo)) + boost * 0.03 + e.jit + (throttle && kmh < 3 ? 0.15 : 0));
  const f = 32 + rpm * 120 + g * 3;   // frecuencia de encendido en Hz
  e.oscs.forEach(({ o, m }) => o.frequency.setTargetAtTime(f * m, t, shifting ? 0.03 : 0.06));
  e.lfo.frequency.setTargetAtTime(f * (throttle ? 0.5 : 0.25), t, 0.06);
  e.drive.gain.setTargetAtTime(throttle ? 0.9 : 0.45, t, 0.1);
  e.lp.frequency.setTargetAtTime((throttle ? 700 + rpm * 2600 : 300 + rpm * 500) * (shifting ? 0.5 : 1), t, 0.07);
  e.lp.Q.setTargetAtTime(throttle ? 6 : 3, t, 0.1);
  const base = !active ? 0 : throttle ? ENGINE_ON : kmh < 3 ? ENGINE_IDLE : ENGINE_OFF;
  e.out.gain.setTargetAtTime(base * (shifting ? 0.5 : 1), t, shifting ? 0.02 : 0.08);
  e.exF.frequency.setTargetAtTime(120 + rpm * 260, t, 0.08);
  e.exG.gain.setTargetAtTime(throttle ? 0.8 : 1.6, t, 0.1);
  e.inF.frequency.setTargetAtTime(600 + rpm * 1800, t, 0.08);
  e.inG.gain.setTargetAtTime(throttle ? 0.35 * rpm : 0.05, t, 0.1);
  const on = active && boost > 0;
  e.tbG.gain.setTargetAtTime(on ? 0.12 + boost * 0.08 : 0, t, on ? 0.05 : 0.15);
  e.tbF.frequency.setTargetAtTime(1500 + boost * 700 + rpm * 800, t, 0.1);
  e.whG.gain.setTargetAtTime(on ? 0.012 + boost * 0.008 : 0, t, 0.08);
  e.whine.frequency.setTargetAtTime(f * 12 + boost * 300, t, 0.1);
  if (active && !throttle && rpm > 0.5 && kmh > 30 && Math.random() < 0.06) pop();
}

// ───────── Derrape: ruido en banda con dos formantes de chirrido ─────────
function buildSkid() {
  skid.src = noise(); skid.bp = filt('bandpass', 1500, 0.6);
  skid.p1 = filt('peaking', 950, 6, 16); skid.p2 = filt('peaking', 2100, 8, 14);
  skid.g = gainNode(0);
  skid.src.connect(skid.bp).connect(skid.p1).connect(skid.p2).connect(skid.g).connect(carBus);
  skid.src.start(0, 0.4);
}
export function updateSkid(drifting, speed) {
  if (!ctx || !skid.g) return;
  const t = ctx.currentTime; const s = Math.min(1, Math.abs(speed || 0) / 60);
  skid.g.gain.setTargetAtTime(drifting ? SKID_VOL * (0.5 + 0.5 * s) : 0, t, drifting ? 0.06 : 0.12);
  skid.p1.frequency.setTargetAtTime(800 + s * 450 + Math.random() * 120, t, 0.05);
  skid.p2.frequency.setTargetAtTime(1900 + s * 600 + Math.random() * 200, t, 0.05);
}

// ───────── Efectos sueltos ─────────
export const sfx = {
  countdown(n) {
    if (!ctx) return;
    const go = n <= 0; const f = go ? 1175 : 587; const dur = go ? 0.75 : 0.22;
    tone(f, 0, dur, { vol: 0.2, a: 0.004, rev: 0.12 });
    tone(f, 0, dur, { type: 'triangle', vol: 0.08, detune: 5, rev: 0.12 });
  },
  crash(power) {
    if (!ctx) return;
    const p = Math.min(1, Math.max(0.15, (power || 0) / 20));
    const r = 0.85 + Math.random() * 0.3;
    nz(0, 0.25 + p * 0.2, { type: 'bandpass', f: 450 * r, q: 4, vol: 0.9 * p, rev: 0.12 });   // chapa
    nz(0, 0.18 + p * 0.15, { type: 'bandpass', f: 1250 * r, q: 5, vol: 0.7 * p, rev: 0.12 });
    nz(0, 0.2, { f: 900, to: 200, vol: 0.3 * p, rev: 0.1 });
    tone(90, 0, 0.25, { to: 40, vol: 0.45 * p, rev: 0 });   // golpe grave
  },
  nitroStart(tier = 1) {
    if (!ctx) return;
    const d = 0.45 + tier * 0.12;
    nz(0, d, { type: 'bandpass', f: 400, to: 2500 + tier * 600, q: 1.5, vol: 0.3 + tier * 0.06, a: 0.04, rev: 0.2 });
    nz(0, 0.3, { f: 200, to: 1200, vol: 0.25, a: 0.01, rev: 0.1 });
    tone(70, 0, 0.3, { to: 45, vol: 0.3, rev: 0 });
    if (tier >= 2) tone(600, 0.05, d, { type: 'sawtooth', to: 1800 + tier * 300, vol: 0.04, lp: 3000, a: 0.05, rev: 0.25 });
  },
  wood() {
    if (!ctx) return;
    for (let i = 0; i < 6; i += 1) {
      const w = i * 0.035 + Math.random() * 0.02;
      nz(w, 0.05, { type: 'bandpass', f: 1800 + Math.random() * 1700, q: 3, vol: 0.45, a: 0.001, rev: 0.1 });
      tone(160 + Math.random() * 120, w, 0.07, { type: 'triangle', vol: 0.18, rev: 0 });
    }
    nz(0.05, 0.35, { f: 1500, to: 300, vol: 0.2, rev: 0.15 });
  },
  secret() { if (ctx) [880, 1109, 1319, 1760].forEach((f, i) => bell(f, i * 0.08, 0.8, 0.13)); },
  lap() { if (ctx) [988, 1319].forEach((f, i) => bell(f, i * 0.12, 0.6, 0.15)); },
  click() { if (ctx) { tone(1800, 0, 0.03, { vol: 0.05, a: 0.001, rev: 0 }); nz(0, 0.015, { type: 'highpass', f: 4000, vol: 0.04, a: 0.001, rev: 0 }); } },
  explosion() {
    if (!ctx) return;
    tone(120, 0, 0.9, { to: 30, vol: 0.55, a: 0.003, rev: 0.1 });            // golpe grave
    nz(0, 1.2, { f: 3000, to: 150, vol: 0.45, a: 0.005, rev: 0.3 });         // cuerpo
    for (let i = 0; i < 12; i += 1) {                                          // escombros
      nz(0.05 + Math.random() * 0.75, 0.02 + Math.random() * 0.04, { type: 'highpass', f: 2000 + Math.random() * 3000, vol: 0.08 + Math.random() * 0.1, a: 0.001, rev: 0.2 });
    }
  },
  missile() {
    if (!ctx) return;
    nz(0, 0.08, { f: 1200, vol: 0.25, a: 0.001, rev: 0.1 });   // disparo
    nz(0, 0.75, { type: 'bandpass', f: 600, to: 2500, q: 1.2, vol: 0.35, a: 0.05, rev: 0.2 });
    tone(180, 0, 0.7, { type: 'sawtooth', to: 700, vol: 0.05, lp: 1200, a: 0.05, rev: 0.2 });
  },
  drop() { if (ctx) { tone(160, 0, 0.25, { to: 60, vol: 0.4, rev: 0.05 }); nz(0, 0.12, { f: 400, vol: 0.2, rev: 0.05 }); } },
  shield() {
    if (!ctx) return;
    [523, 659, 784, 1047].forEach((f, i) => {
      tone(f, i * 0.05, 0.6, { to: f * 1.03, vol: 0.06, a: 0.03, rev: 0.35 });
      tone(f * 2, i * 0.05, 0.5, { type: 'triangle', to: f * 2.06, detune: 8, vol: 0.02, a: 0.03, rev: 0.35 });
    });
    nz(0, 0.6, { type: 'highpass', f: 4000, to: 9000, vol: 0.05, a: 0.1, rev: 0.3 });
  },
  warn() {
    if (!ctx) return;
    tone(988, 0, 0.1, { vol: 0.1, a: 0.005, rev: 0.05 });
    tone(988, 0, 0.1, { type: 'triangle', vol: 0.05, detune: 6, a: 0.005, rev: 0.05 });
  },
  pickup() { if (ctx) [1047, 1568].forEach((f, i) => bell(f, i * 0.06, 0.4, 0.15, 3)); },
  finish(pos) {
    if (!ctx) return;
    if (pos <= 3) {
      [523, 659, 784, 1047].forEach((f, i) => bell(f, i * 0.13, 0.6, 0.15));
      [1047, 1319, 1568].forEach((f) => bell(f, 0.6, 1.6, 0.11));
    } else {
      [440, 392, 349, 330].forEach((f, i) => bell(f, i * 0.2, 0.8, 0.12));
    }
  },
};

// ───────── Música: synthwave con secuenciador por pasos (dieciseisavos) ─────────
const N = (semi) => 110 * 2 ** (semi / 12);   // semitonos sobre La 110 Hz
const ARP = [0, 1, 2, 3, 2, 1, 0, 2];          // índices sobre el acorde + octava
const TRACKS = {
  menu: {
    bpm: 100, arpEvery: 2, arpVol: 0.05, cutoff: 1500, bassLen: 3,
    chords: [[12, 15, 19], [7, 10, 14], [8, 12, 15], [10, 14, 17]],   // Lam Mim Fa Sol
    kick: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0],
    snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
    hat: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0],
    open: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    bass: [1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 2, 0],   // 1 = raíz, 2 = octava
  },
  race: {
    bpm: 128, arpEvery: 1, arpVol: 0.05, cutoff: 2800, bassLen: 0.9,
    chords: [[12, 15, 19], [8, 12, 15], [15, 19, 22], [10, 14, 17]],   // Lam Fa Do Sol
    kick: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
    snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1],
    hat: [1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1],
    open: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0],
    bass: [0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 2],
  },
};

// nota de sintetizador: sierras desafinadas -> filtro con envolvente -> volumen
function synth(freq, t, dur, { vol = 0.05, det = [-8, 8], a = 0.005, sus = 0, f0 = 2000, f1 = 600, fdec = dur, q = 1, dest = musicBus, send = null }) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + a);
  g.gain.setValueAtTime(vol, t + Math.max(a, dur * sus)); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  const f = filt('lowpass', f0, q); f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + Math.min(dur, fdec));
  f.connect(g).connect(dest); if (send) g.connect(send);
  det.forEach((c) => {
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = freq; o.detune.value = c;
    o.connect(gainNode(1 / det.length)).connect(f); o.start(t); o.stop(t + dur + 0.05);
  });
}

function hit(t, dur, type, f, vol) {
  const s = noise(); const g = ctx.createGain(); env(g, t, vol, 0.001, dur);
  s.connect(filt(type, f)).connect(g).connect(musicBus); s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.02);
}

function drumTone(t, f0, f1, dur, vol, type = 'sine') {
  const o = ctx.createOscillator(); o.type = type; const g = ctx.createGain();
  o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.3);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(musicBus); o.start(t); o.stop(t + dur + 0.05);
}

function schedule() {
  const tr = TRACKS[music.track]; if (!tr) return;
  const sd = 60 / tr.bpm / 4;
  while (music.next < ctx.currentTime + 0.12) {
    const i = music.step % 16; const bar = Math.floor(music.step / 16) % 4; const t = music.next;
    const ch = tr.chords[bar];
    // pad: ataque lento y filtro que se abre durante el compás
    if (i === 0) ch.forEach((c) => synth(N(c), t, sd * 17, { vol: 0.045, det: [-12, 12], a: 0.35, sus: 0.75, f0: 500, f1: 1500, dest: padBus }));
    const b = tr.bass[i];
    if (b) synth(N(ch[0] - 24 + (b === 2 ? 12 : 0)), t, sd * tr.bassLen, { vol: 0.16, det: [-7, 7], f0: 1100, f1: 160, fdec: 0.18, q: 5 });
    if (i % tr.arpEvery === 0) {
      const tones = [...ch, ch[0] + 12];
      const n = tones[ARP[(music.step / tr.arpEvery) % ARP.length | 0]];
      synth(N(n + 12), t, sd * 1.5 * tr.arpEvery, { vol: tr.arpVol, det: [-5, 5], f0: tr.cutoff, f1: 500, fdec: 0.15, q: 3, send: delayIn });
    }
    if (tr.kick[i]) {
      drumTone(t, 160, 48, 0.4, 0.9); hit(t, 0.012, 'highpass', 3000, 0.25);
      padBus.gain.setValueAtTime(0.4, t); padBus.gain.setTargetAtTime(1, t + 0.02, 0.08);   // bombeo tipo sidechain
    }
    if (tr.snare[i]) { hit(t, 0.18, 'highpass', 1200, 0.35); drumTone(t, 220, 160, 0.12, 0.25, 'triangle'); }
    if (tr.hat[i]) hit(t, 0.035, 'highpass', 8000, i % 2 ? 0.07 : 0.12);
    if (tr.open[i]) hit(t, 0.22, 'highpass', 7000, 0.08);
    music.step += 1; music.next += sd;
  }
}

export function startMusic(track) {
  music.track = track;
  if (!ctx || !TRACKS[track]) return;
  clearInterval(music.timer);
  music.step = 0; music.next = ctx.currentTime + 0.05;
  delay.delayTime.setValueAtTime((60 / TRACKS[track].bpm) * 0.75, ctx.currentTime);   // corchea con puntillo
  musicBus.gain.cancelScheduledValues(ctx.currentTime);
  musicBus.gain.setTargetAtTime(MUSIC_VOL, ctx.currentTime, 0.2);
  music.timer = setInterval(schedule, 40);
}

export function stopMusic() {
  music.track = null;
  if (!ctx) return;
  musicBus.gain.setTargetAtTime(0, ctx.currentTime, 0.15);
  setTimeout(() => { if (!music.track) clearInterval(music.timer); }, 600);
}
