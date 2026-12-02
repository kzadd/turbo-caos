// Servidor de Turbo Caos para red local.
// Sirve el juego por HTTP y sincroniza salas por WebSocket. Uso: npm start (puerto 8080 o PORT).
// Cada cliente manda el estado de SU auto; el anfitrión de la sala además simula los bots.
// El servidor solo reparte mensajes y lleva salas, listos y el orden de salida.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT || 8080);
const ROOT = path.dirname(fileURLToPath(import.meta.url));   // carpeta del juego (incluye export/ con los modelos)
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.svg': 'image/svg+xml' };

const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.normalize(path.join(ROOT, url.endsWith('/') ? url + 'index.html' : url));
  if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }   // nada fuera de la carpeta del juego
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('No encontrado'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const lanAddrs = () => Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
const wss = new WebSocketServer({ server });
const rooms = new Map();          // id → sala
let nextId = 1;
const clean = (s, n) => String(s ?? '').replace(/[<>]/g, '').trim().slice(0, n);
// Personalización: solo campos conocidos y cortos (cada cliente la vuelve a validar al dibujar)
const cleanLook = (l) => {
  if (!l || typeof l !== 'object') return null;
  const o = {}; for (const k of ['fin', 'rim', 'head', 'neon', 'hood', 'side', 'vin']) o[k] = clean(l[k], 9);
  o.num = Math.max(-1, Math.min(99, Math.round(Number(l.num)) || 0)); return o;
};

function roomView(r) {
  return { id: r.id, name: r.name, max: r.max, hostId: r.hostId, map: r.map, laps: r.laps, bots: r.bots, weapons: r.weapons, state: r.state,
    players: [...r.players.values()].map((p) => ({ id: p.id, name: p.name, car: p.car, paint: p.paint, stripe: p.stripe, look: p.look, ready: p.ready })) };
}
function roomList() {
  return [...rooms.values()].map((r) => ({ id: r.id, name: r.name, max: r.max, count: r.players.size, map: r.map, laps: r.laps, state: r.state }));
}
const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
function toRoom(r, msg, except) { const s = JSON.stringify(msg); for (const p of r.players.values()) if (p.ws !== except && p.ws.readyState === 1) p.ws.send(s); }
function toLobby() { const s = JSON.stringify({ t: 'rooms', rooms: roomList() }); for (const c of wss.clients) if (!c.roomId && c.readyState === 1) c.send(s); }
function syncRoom(r) { toRoom(r, { t: 'room', room: roomView(r) }); toLobby(); }

function leave(ws) {
  const r = rooms.get(ws.roomId); if (!r) return;
  r.players.delete(ws.id); ws.roomId = null;
  if (!r.players.size) { rooms.delete(r.id); toLobby(); return; }
  if (r.hostId === ws.id) r.hostId = r.players.keys().next().value;   // pasa a ser anfitrión el siguiente
  toRoom(r, { t: 'left', id: ws.id });
  syncRoom(r);
}

wss.on('connection', (ws) => {
  ws.id = `p${nextId++}`; ws.roomId = null; ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  send(ws, { t: 'hello', id: ws.id, rooms: roomList(), addrs: lanAddrs().map((ip) => `${ip}:${PORT}`) });
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const r = rooms.get(ws.roomId);
    const isHost = r && r.hostId === ws.id;
    switch (m.t) {
      case 'create': {
        if (r) leave(ws);
        const room = { id: `r${nextId++}`, name: clean(m.room, 24) || 'Sala', max: Math.min(20, Math.max(2, m.max | 0 || 20)), hostId: ws.id,
          map: 'costa', laps: 3, bots: 0, weapons: true, state: 'lobby', players: new Map() };
        rooms.set(room.id, room);
        room.players.set(ws.id, { id: ws.id, ws, name: clean(m.name, 14) || 'Piloto', car: 'vendetta', paint: '#d8322b', ready: false });
        ws.roomId = room.id;
        send(ws, { t: 'joined', roomId: room.id }); syncRoom(room);
        break;
      }
      case 'join': {
        const room = rooms.get(m.roomId);
        if (!room) { send(ws, { t: 'error', text: 'Esa sala ya no existe.' }); break; }
        if (room.state !== 'lobby') { send(ws, { t: 'error', text: 'La carrera ya empezó. Espera a la siguiente.' }); break; }
        if (room.players.size + room.bots >= room.max) { send(ws, { t: 'error', text: 'La sala está llena.' }); break; }
        if (r) leave(ws);
        room.players.set(ws.id, { id: ws.id, ws, name: clean(m.name, 14) || 'Piloto', car: 'interceptor', paint: '#39c2ff', ready: false });
        ws.roomId = room.id;
        send(ws, { t: 'joined', roomId: room.id }); syncRoom(room);
        break;
      }
      case 'leave': leave(ws); send(ws, { t: 'rooms', rooms: roomList() }); break;
      case 'car': { const p = r?.players.get(ws.id); if (!p) break; p.car = clean(m.car, 16); p.paint = clean(m.paint, 9); p.stripe = m.stripe ? clean(m.stripe, 9) : null; p.look = cleanLook(m.look); syncRoom(r); break; }
      case 'ready': { const p = r?.players.get(ws.id); if (!p) break; p.ready = !!m.ready; syncRoom(r); break; }
      case 'settings': {
        if (!isHost || r.state !== 'lobby') break;
        if (m.bots != null) r.bots = Math.max(0, Math.min(r.max - r.players.size, m.bots | 0));
        if (m.laps != null) r.laps = Math.max(1, Math.min(9, m.laps | 0));
        if (m.max != null) r.max = Math.max(Math.max(2, r.players.size + r.bots), Math.min(20, m.max | 0));
        if (m.weapons != null) r.weapons = !!m.weapons;
        if (m.map) r.map = clean(m.map, 16);
        syncRoom(r);
        break;
      }
      case 'start': {
        if (!isHost || r.state !== 'lobby') break;
        if (r.players.size + r.bots < 2) { send(ws, { t: 'error', text: 'Hacen falta al menos 2 pilotos (añade un bot).' }); break; }
        if (![...r.players.values()].every((p) => p.ready)) { send(ws, { t: 'error', text: 'Aún hay pilotos sin marcar «Listo».' }); break; }
        r.state = 'race';
        const ids = [...r.players.keys()].concat(Array.from({ length: r.bots }, (_, k) => `bot${k}`));
        for (let i = ids.length - 1; i > 0; i -= 1) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }   // parrilla al azar
        toRoom(r, { t: 'start', grid: ids, room: roomView(r), seed: Math.floor(Math.random() * 1e9) });
        toLobby();
        break;
      }
      case 'end': {   // el anfitrión vuelve a la sala tras los resultados
        if (!isHost) break;
        r.state = 'lobby';   // se mantienen los «Listo»: revancha directa si nadie cambia de auto
        toRoom(r, { t: 'back' }); syncRoom(r);
        break;
      }
      // En carrera: estado de autos y eventos (armas, derribos, cajas…) se reenvían tal cual al resto de la sala
      case 's': case 'ev': if (r) { m.from = ws.id; toRoom(r, m, ws); } break;
      default: break;
    }
  });
  ws.on('close', () => leave(ws));
});

// Pestañas cerradas sin despedirse: se detectan con ping y se sacan de su sala
setInterval(() => { for (const c of wss.clients) { if (!c.alive) { c.terminate(); continue; } c.alive = false; c.ping(); } }, 10000);

server.listen(PORT, '0.0.0.0', () => {
  const ips = lanAddrs();
  console.log('Turbo Caos listo.');
  console.log(`  En este equipo:   http://localhost:${PORT}/`);
  for (const ip of ips) console.log(`  Para los demás:   http://${ip}:${PORT}/`);
});
