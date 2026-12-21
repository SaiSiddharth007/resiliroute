// GET /api/traffic?z=&x=&y=&layer=flow|incidents — live traffic raster tiles (TomTom, key stays server-side)
// GET /api/traffic — which traffic provider is active.
import { tomtomTile, trafficProvider } from '../sources/traffic.js';
import { send, queryOf } from '../http.js';

const EMPTY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

export default async function handler(req, res) {
  const q = queryOf(req);
  if (q.z == null) return send(res, 200, { provider: trafficProvider() }, { maxAge: 300, sMaxAge: 300 });
  const z = Number(q.z), x = Number(q.x), y = Number(q.y);
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 18) return send(res, 400, { error: 'bad tile' });
  let png = null;
  try { png = await tomtomTile(q.layer === 'incidents' ? 'incidents' : 'flow', z, x, y); } catch {}
  res.statusCode = 200;
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', png ? 'public, max-age=60, s-maxage=120' : 'public, max-age=3600, s-maxage=3600');
  res.end(png || EMPTY_PNG);
}
