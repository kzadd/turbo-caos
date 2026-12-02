// Conexión con el servidor de la red local (server.js).
// Sin servidor (por ejemplo abriendo el juego con otro servidor estático) funciona en modo solo:
// la "sala" vive en este navegador y la carrera es contra bots.
const listeners = {};
let ws = null;
export const net = { id: 'solo', online: false, room: null, rooms: [], addrs: [] };
export const on = (type, fn) => { (listeners[type] ||= []).push(fn); };
const emit = (m) => { for (const fn of listeners[m.t] || []) fn(m); for (const fn of listeners['*'] || []) fn(m); };

export function connect() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
    try {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
    } catch { finish(false); return; }
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'hello') { net.id = m.id; net.online = true; net.rooms = m.rooms; net.addrs = m.addrs || []; finish(true); }
      if (m.t === 'rooms') net.rooms = m.rooms;
      if (m.t === 'room') net.room = m.room;
      emit(m);
    };
    ws.onerror = () => finish(false);
    ws.onclose = () => { if (net.online) { net.online = false; emit({ t: 'disconnected' }); } finish(false); };
    setTimeout(() => finish(false), 2500);
  });
}

export function send(m) {
  if (net.online) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); return; }
  solo(m);
}

// ── Modo solo: imita al servidor para un único jugador ──
function soloRoom() { return net.room; }
function soloSync() { emit({ t: 'room', room: (net.room = { ...net.room, players: net.room.players.map((p) => ({ ...p })) }) }); }
function solo(m) {
  const r = soloRoom();
  switch (m.t) {
    case 'create':
      net.room = { id: 'solo', name: m.room || 'Sala', max: m.max || 20, hostId: net.id, map: 'costa', laps: 3, bots: 0, weapons: true, state: 'lobby',
        players: [{ id: net.id, name: m.name, car: 'vendetta', paint: '#d8322b', ready: false }] };
      emit({ t: 'joined', roomId: 'solo' }); soloSync(); break;
    case 'car': Object.assign(r.players[0], { car: m.car, paint: m.paint, stripe: m.stripe, look: m.look }); soloSync(); break;
    case 'ready': r.players[0].ready = !!m.ready; soloSync(); break;
    case 'settings':
      if (m.bots != null) r.bots = Math.max(0, Math.min(r.max - 1, m.bots));
      if (m.laps != null) r.laps = Math.max(1, Math.min(9, m.laps));
      if (m.max != null) r.max = Math.max(r.bots + 1, Math.min(20, m.max));
      if (m.weapons != null) r.weapons = !!m.weapons;
      soloSync(); break;
    case 'start': {
      if (r.bots < 1) { emit({ t: 'error', text: 'Hacen falta al menos 2 pilotos (añade un bot).' }); break; }
      const grid = [net.id, ...Array.from({ length: r.bots }, (_, k) => `bot${k}`)].sort(() => Math.random() - 0.5);
      r.state = 'race'; emit({ t: 'start', grid, room: r, seed: Math.floor(Math.random() * 1e9) }); break;
    }
    case 'end': r.state = 'lobby'; emit({ t: 'back' }); soloSync(); break;
    case 'leave': net.room = null; emit({ t: 'rooms', rooms: [] }); break;
    default: break;   // 's' y 'ev' no van a ningún sitio
  }
}
