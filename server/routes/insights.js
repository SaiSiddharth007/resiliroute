// GET /api/insights?kind=history|quakes|events|rain&link=ID — historical intelligence.
import { recordedHistory, quakeHistory, eventHistory, rainHistory } from '../insights.js';
import { send, handleOptions, queryOf } from '../http.js';

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  const q = queryOf(req);
  try {
    switch (q.kind) {
      case 'history': return send(res, 200, await recordedHistory(), { maxAge: 120, sMaxAge: 600 });
      case 'quakes': return send(res, 200, { quakes: await quakeHistory() }, { maxAge: 3600, sMaxAge: 43200 });
      case 'events': return send(res, 200, { events: await eventHistory() }, { maxAge: 3600, sMaxAge: 43200 });
      case 'rain': {
        const d = await rainHistory(q.link);
        return d ? send(res, 200, d, { maxAge: 3600, sMaxAge: 21600 }) : send(res, 404, { error: 'Unknown corridor' });
      }
      default: return send(res, 400, { error: 'kind must be history, quakes, events or rain' });
    }
  } catch (e) {
    console.error(e);
    send(res, 502, { error: 'Historical source temporarily unavailable.' });
  }
}
