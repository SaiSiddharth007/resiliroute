// GET  /api/mesh?channel=reports&since=<ms>  — driver hazard reports (public)
// GET  /api/mesh?channel=fleet&since=<ms>    — trips and SOS (control room only)
// GET  /api/mesh?ack=<sosId>                 — has this SOS been acknowledged? (for the driver who sent it)
// POST /api/mesh {channel, messages:[...]}           — publish (validated, rate-limited)
import { put, list, storageStatus } from '../meshstore.js';
import { authorised } from '../opsauth.js';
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
      // Drivers publish without signing in; only the control room can acknowledge an SOS.
      let messages = body.messages.slice(0, 40), denied = 0;
      if (messages.some((m) => m?.kind === 'ack') && !authorised(req, res)) {
        const allowed = messages.filter((m) => m?.kind !== 'ack');
        denied = messages.length - allowed.length;
        messages = allowed;
        if (!messages.length) return send(res, 401, { error: 'Control-room PIN required.' });
      }
      const stored = await put(body.channel, messages);
      return send(res, 200, { ok: true, stored, denied, mode: storageStatus() });
    }
    const q = queryOf(req);
    if (q.ack) {
      const hit = (await list('fleet')).find((m) => m.kind === 'ack' && m.ref === q.ack);
      return send(res, 200, { acknowledged: hit ? hit.t : null });
    }
    if (!CHANNELS.has(q.channel)) return send(res, 400, { error: 'channel must be reports or fleet' });
    if (q.channel === 'fleet' && !authorised(req, res)) return send(res, 401, { error: 'Control-room PIN required.' });
    const messages = await list(q.channel, Number(q.since) || 0);
    send(res, 200, { now: Date.now(), mode: storageStatus(), messages });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'Mesh temporarily unavailable.' });
  }
}
