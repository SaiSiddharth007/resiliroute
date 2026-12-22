// Builds the 3D relief models on the home page: real elevation grids around three corridors.
// Source: AWS Open Data terrain tiles (same as the router). Output: public/data/relief/<link>.json
// Usage: node scripts/build-relief.js
import fs from 'node:fs/promises';
import network from '../server/data/network.js';
import { terrainElevations } from '../server/sources/terrain.js';

const LINKS = ['BML-TWG', 'SLG-GTK', 'DMP-KOH'];
const MAX_CELLS = 230, PAD_KM = 6, MIN_ASPECT = 0.62;
const out = new URL('../public/data/relief/', import.meta.url);
await fs.mkdir(out, { recursive: true });

for (const id of LINKS) {
  const link = network.links.find((l) => l.id === id);
  const xs = link.geom.map((p) => p[0]), ys = link.geom.map((p) => p[1]);
  const midLat = (Math.min(...ys) + Math.max(...ys)) / 2, midLon = (Math.min(...xs) + Math.max(...xs)) / 2;
  const kx = 111.32 * Math.cos((midLat * Math.PI) / 180), ky = 110.574;
  let w = (Math.max(...xs) - Math.min(...xs)) * kx + 2 * PAD_KM, h = (Math.max(...ys) - Math.min(...ys)) * ky + 2 * PAD_KM;
  w = Math.max(w, h * MIN_ASPECT); h = Math.max(h, w * MIN_ASPECT);
  const step = Math.max(w, h) / (MAX_CELLS - 1);
  const nx = Math.round(w / step) + 1, ny = Math.round(h / step) + 1;
  const west = midLon - w / 2 / kx, north = midLat + h / 2 / ky, dLon = w / kx / (nx - 1), dLat = h / ky / (ny - 1);
  const pts = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) pts.push([west + i * dLon, north - j * dLat]);
  const e = await terrainElevations(pts, 10);
  if (e.some((v) => v == null)) throw new Error(`missing tiles for ${id}`);
  // delta-encoded rows compress to roughly a third of the raw size
  const d = e.map((v, k) => (k % nx ? v - e[k - 1] : k >= nx ? v - e[k - nx] : v));
  await fs.writeFile(new URL(`${id}.json`, out), JSON.stringify({ id, west, north, dLon, dLat, nx, ny, wKm: +w.toFixed(2), hKm: +h.toFixed(2), d }));
  console.log(id, `${nx}x${ny}`, `${w.toFixed(0)}x${h.toFixed(0)} km`, `${Math.min(...e)}–${Math.max(...e)} m`);
}
