// GET /api/health — upstream source status.
import { allHazards } from '../sources/hazards.js';
import { trafficProvider } from '../sources/traffic.js';
import { send } from '../http.js';

export default async function handler(req, res) {
  const hz = await allHazards().catch((e) => ({ status: { error: e.message } }));
  send(res, 200, { ok: true, time: Date.now(), traffic: trafficProvider(), sources: hz.status, region: process.env.VERCEL_REGION || 'local' });
}
