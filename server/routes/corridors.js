// GET /api/corridors — live status of every NER corridor link.
import { corridorsCached } from '../corridors.js';
import { send, handleOptions } from '../http.js';

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  try {
    send(res, 200, await corridorsCached(), { maxAge: 60, sMaxAge: 600, swr: 1800 });
  } catch (e) {
    console.error(e);
    send(res, 502, { error: 'Corridor status temporarily unavailable.' });
  }
}
