// GET /api/health — upstream source status.
import { allHazards } from '../sources/hazards.js';
import { trafficProvider } from '../sources/traffic.js';
import { storageStatus, list } from '../meshstore.js';
import { send } from '../http.js';

export default async function handler(req, res) {
  const hz = await allHazards().catch((e) => ({ status: { error: e.message } }));
  await list('fleet').catch(() => {}); // exercises the store so its status is current
  send(res, 200, { ok: true, storage: storageStatus(), time: Date.now(), traffic: trafficProvider(), sources: hz.status, region: process.env.VERCEL_REGION || 'local' });
}
