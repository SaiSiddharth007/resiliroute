// Elevation from AWS Open Data terrain tiles (Mapzen "terrarium" encoding; SRTM/GMTED/ETOPO blend).
// No API key or quota. Tiles are decoded in-process with a minimal PNG reader.
import zlib from 'node:zlib';
import { fetchWithTimeout } from '../http.js';

const TILE_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const tiles = new Map(); // key → Promise<Float32Array|null>

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a png');
  let off = 8, width = 0, height = 0, colorType = 0, bitDepth = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) throw new Error(`unsupported png ${colorType}/${bitDepth}`);
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1, dst = y * stride, up = dst - stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? px[dst + i - bpp] : 0;
      const b = y > 0 ? px[up + i] : 0;
      const c = y > 0 && i >= bpp ? px[up + i - bpp] : 0;
      let v = raw[src + i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[dst + i] = v & 255;
    }
  }
  const out = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) out[i] = px[i * bpp] * 256 + px[i * bpp + 1] + px[i * bpp + 2] / 256 - 32768;
  return out;
}

function loadTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (!tiles.has(key)) {
    tiles.set(key, (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetchWithTimeout(TILE_URL(z, x, y), {}, 15000);
          if (!res.ok) throw new Error(`${res.status}`);
          return decodePng(Buffer.from(await res.arrayBuffer()));
        } catch (e) {
          if (attempt === 2) return null;
          await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
        }
      }
    })());
    if (tiles.size > 600) tiles.delete(tiles.keys().next().value);
  }
  return tiles.get(key);
}

function lonLatToPixel(lon, lat, z) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n * 256;
  const latR = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n * 256;
  return [x, y];
}

/** Elevations (m) for [lon,lat] points. zoom 10 ≈ 150 m pixels in the NE; 9 ≈ 300 m. */
export async function terrainElevations(points, zoom = 10) {
  const px = points.map(([lon, lat]) => lonLatToPixel(lon, lat, zoom));
  const need = new Set(px.map(([x, y]) => `${Math.floor(x / 256)}/${Math.floor(y / 256)}`));
  const loaded = new Map();
  const list = [...need];
  // fetch with modest concurrency
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(12, list.length) }, async () => {
    while (i < list.length) {
      const k = list[i++];
      const [tx, ty] = k.split('/').map(Number);
      loaded.set(k, await loadTile(zoom, tx, ty));
    }
  }));
  return px.map(([x, y]) => {
    const tx = Math.floor(x / 256), ty = Math.floor(y / 256);
    const t = loaded.get(`${tx}/${ty}`);
    if (!t) return null;
    const lx = Math.min(254, Math.max(0, x - tx * 256 - 0.5)), ly = Math.min(254, Math.max(0, y - ty * 256 - 0.5));
    const x0 = Math.floor(lx), y0 = Math.floor(ly), fx = lx - x0, fy = ly - y0;
    const v = (xx, yy) => t[yy * 256 + xx];
    const e = v(x0, y0) * (1 - fx) * (1 - fy) + v(x0 + 1, y0) * fx * (1 - fy) + v(x0, y0 + 1) * (1 - fx) * fy + v(x0 + 1, y0 + 1) * fx * fy;
    return Math.round(e);
  });
}
