// GET /api/traffic?z=&x=&y= — live traffic road lines as vector tiles (TomTom; the key stays server-side)
// GET /api/traffic          — which traffic provider is active
import { tomtomFlowTile, trafficProvider } from '../sources/traffic.js';
import { send, queryOf } from '../http.js';

export default async function handler(req, res) {
  const q = queryOf(req);
  if (q.z == null) return send(res, 200, { provider: trafficProvider() }, { maxAge: 60, sMaxAge: 60 });
  const z = Number(q.z), x = Number(q.x), y = Number(q.y), n = 2 ** z;
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 16 || x < 0 || y < 0 || x >= n || y >= n) return send(res, 400, { error: 'bad tile' });
  // only the region the app covers, so nobody else can spend the traffic quota through this address
  const lon = (v) => (v / n) * 360 - 180, lat = (v) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / n))) * 180) / Math.PI;
  const outside = lon(x + 1) < 86 || lon(x) > 99 || lat(y) < 20 || lat(y + 1) > 31;
  let tile = null;
  if (!outside) {
    // a failure must not look like an empty road
    try { tile = await tomtomFlowTile(z, x, y); } catch (e) { console.error(e.message); return send(res, 502, { error: 'traffic unavailable' }); }
    if (!tile) return send(res, 503, { error: 'traffic not set up' });
  }
  res.setHeader('Access-Control-Allow-Origin', '*');
  // no measured roads here
  if (!tile?.length) { res.statusCode = 204; res.setHeader('Cache-Control', outside ? 'public, max-age=86400' : 'public, max-age=60, s-maxage=60'); return res.end(); }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/x-protobuf');
  res.setHeader('Cache-Control', 'public, max-age=240, s-maxage=240, stale-while-revalidate=60');
  res.end(tile);
}
