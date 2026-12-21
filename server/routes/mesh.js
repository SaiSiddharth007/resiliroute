// GET  /api/mesh?channel=reports|fleet&since=<ms>  — messages since a time
// POST /api/mesh {channel, messages:[...]}           — publish (validated, rate-limited)
import { put, list, storageStatus } from '../meshstore.js';
import { send, readJson, handleOptions, queryOf } from '../http.js';

const CHANNELS = new Set(['reports', 'fleet']);
const hits = new Map(); // ip → {n, reset}

function limited(req) {
  const ip = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'x').split(',')[0].trim();
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || h.reset < now) { hits.set(ip, { n: 1, reset: now + 60e3 }); if (hits.size > 5000) hits.clear(); return false; }
  h.n++;
  return h.n > 120;
}

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  try {
    if (req.method === 'POST') {
      if (limited(req)) return send(res, 429, { error: 'Too many messages — slow down.' });
      const body = await readJson(req);
      if (!CHANNELS.has(body.channel) || !Array.isArray(body.messages)) return send(res, 400, { error: 'channel and messages[] required' });
      const stored = await put(body.channel, body.messages.slice(0, 40));
      return send(res, 200, { ok: true, stored, mode: storageStatus() });
    }
    const q = queryOf(req);
    if (!CHANNELS.has(q.channel)) return send(res, 400, { error: 'channel must be reports or fleet' });
    const messages = await list(q.channel, Number(q.since) || 0);
    send(res, 200, { now: Date.now(), mode: storageStatus(), messages });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'Mesh temporarily unavailable.' });
  }
}
