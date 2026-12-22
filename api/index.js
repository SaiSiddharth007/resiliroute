// Single entry point for every /api/* endpoint. One function = shared warm state (mesh soft state,
// weather and terrain caches) and fewer cold starts.
import route from '../server/routes/route.js';
import corridors from '../server/routes/corridors.js';
import hazards from '../server/routes/hazards.js';
import traffic from '../server/routes/traffic.js';
import health from '../server/routes/health.js';
import insights from '../server/routes/insights.js';
import mesh from '../server/routes/mesh.js';
import ops from '../server/routes/ops.js';
import { send } from '../server/http.js';

const ROUTES = { route, corridors, hazards, traffic, health, insights, mesh, ops };

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const name = (url.searchParams.get('__p') || url.pathname.replace(/^\/api\/?/, '')).split('/')[0];
  const fn = ROUTES[name];
  if (!fn) return send(res, 404, { error: 'Unknown endpoint', endpoints: Object.keys(ROUTES) });
  return fn(req, res);
}
