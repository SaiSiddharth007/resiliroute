// OSRM (OpenStreetMap) road routing — public servers, with failover.
import { fetchJSON } from '../http.js';

const SERVERS = ['https://router.project-osrm.org', 'https://routing.openstreetmap.de/routed-car'];

/**
 * Route through waypoints ([lon,lat]...). Returns OSRM routes (GeoJSON geometry, steps) or [].
 */
export async function osrmRoutes(points, { alternatives = false } = {}) {
  const coords = points.map((p) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`).join(';');
  const qs = `overview=full&geometries=geojson&steps=true&alternatives=${alternatives ? 'true' : 'false'}`;
  let lastErr;
  for (const base of SERVERS) {
    try {
      const d = await fetchJSON(`${base}/route/v1/driving/${coords}?${qs}`, { timeout: 15000, retries: 0 });
      if (d.code === 'Ok') return d.routes || [];
      if (d.code === 'NoRoute') return [];
      lastErr = new Error(d.code);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('routing unavailable');
}

/** Compact turn-by-turn steps across legs, dropping intermediate waypoint arrive/depart. */
export function compactSteps(route) {
  const out = [];
  const legs = route.legs || [];
  legs.forEach((leg, li) => {
    for (const s of leg.steps) {
      const t = s.maneuver.type;
      if (t === 'depart' && li > 0) continue;
      if (t === 'arrive' && li < legs.length - 1) continue;
      out.push({
        loc: s.maneuver.location.map((v) => Math.round(v * 1e5) / 1e5),
        type: t,
        mod: s.maneuver.modifier || '',
        exit: s.maneuver.exit || null,
        name: s.name || '',
        ref: s.ref || '',
        dist: Math.round(s.distance),
      });
    }
  });
  // merge consecutive zero-length "new name"/"continue" noise
  return out.filter((s, i) => !(s.dist < 15 && (s.type === 'new name' || s.type === 'continue') && i > 0 && i < out.length - 1));
}

export function routeRefs(route) {
  const w = new Map();
  for (const leg of route.legs || []) for (const s of leg.steps) {
    for (const r of (s.ref || '').split(';').map((x) => x.trim()).filter(Boolean)) w.set(r, (w.get(r) || 0) + s.distance);
  }
  const total = route.distance || 1;
  return [...w.entries()].sort((a, b) => b[1] - a[1]).filter(([, d]) => d / total > 0.08).slice(0, 3)
    .map(([r]) => r.replace(/^NH\s*-?\s*/i, 'NH ').replace(/^AH\s*/i, 'AH ').replace(/^SH\s*-?\s*/i, 'SH ')).filter((r, i, a) => a.indexOf(r) === i);
}
