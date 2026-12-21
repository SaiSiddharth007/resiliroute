// POST /api/route — plan, score and rank resilient routes.
import { planRoutes, RouteError } from '../engine.js';
import { send, readJson, handleOptions } from '../http.js';

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' });
  try {
    const body = await readJson(req);
    const result = await planRoutes(body);
    send(res, 200, result);
  } catch (e) {
    const status = e instanceof RouteError ? e.status : 500;
    if (status === 500) console.error(e);
    send(res, status, { error: e instanceof RouteError ? e.message : 'Route planning failed. Please retry.' });
  }
}
