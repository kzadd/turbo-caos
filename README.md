# Turbo Caos

Juego de carreras y combate low poly para red local. Cliente en Three.js (r160, desde unpkg) y servidor WebSocket en Node.

## Cómo jugar

```
npm install
npm start
```

Abre `http://localhost:8080/`. Los demás jugadores de la misma red entran con la IP que muestra la consola al arrancar.

## Estructura

- `index.html`, `style.css`, `game.js`: juego y menús.
- `custom.js`: personalización de autos. `weather.js`: suciedad y desgaste procedurales.
- `net.js`, `server.js`: red local (también funciona en solitario).
- `audio.js`: sonido.
- `export/`: modelos `.glb` de autos y objetos de pista.
- `img/`: iconos e imágenes del menú.
