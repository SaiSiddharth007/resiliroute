// GET    /api/ops         — {configured, signedIn}
// POST   /api/ops {pin}   — sign in to the control room
// DELETE /api/ops         — sign out
import { pinConfigured, sessionExpiry, startSession, endSession, tryPin } from '../opsauth.js';
import { send, readJson } from '../http.js';

export default async function handler(req, res) {
  if (req.method === 'DELETE') { endSession(res); return send(res, 200, { signedIn: false }); }
  if (req.method !== 'POST') return send(res, 200, { configured: pinConfigured(), signedIn: sessionExpiry(req) > 0 });
  if (!pinConfigured()) return send(res, 503, { error: 'No control-room PIN has been set yet.' });
  let body;
  try { body = await readJson(req); } catch { return send(res, 400, { error: 'Bad request' }); }
  const result = await tryPin(req, body?.pin);
  if (result === 'limited') return send(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
  if (result === 'wrong') return send(res, 401, { error: 'Wrong PIN.' });
  startSession(res);
  send(res, 200, { signedIn: true });
}
