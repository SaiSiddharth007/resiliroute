// GET /api/hazards — merged live hazard feed (official alerts, events, quakes, driver reports).
import { allHazards } from '../sources/hazards.js';
import { send, handleOptions, queryOf } from '../http.js';

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  try {
    const q = queryOf(req);
    const hz = await allHazards();
    if (q.fresh === '1') return send(res, 200, hz); // driver reports just posted
    send(res, 200, hz, { maxAge: 30, sMaxAge: 90, swr: 600 });
  } catch (e) {
    console.error(e);
    send(res, 502, { error: 'Hazard feed temporarily unavailable.' });
  }
}
