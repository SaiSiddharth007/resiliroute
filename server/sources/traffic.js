// Traffic: live TomTom data when TOMTOM_API_KEY is configured, otherwise the pattern model.
import { fetchWithTimeout, cached } from '../http.js';
import { TOMTOM_KEY } from '../config.js';
import { cumulativeKm, nearestOnLine } from '../../shared/geo.js';

export function trafficProvider() {
  return TOMTOM_KEY() ? 'tomtom' : 'pattern';
}

/**
 * Live + historic traffic for a route we already have geometry for.
 * Returns { liveMin, historicMin, freeMin, delayMin, sections:[{fromKm,toKm,speed,delayMin,magnitude}] } or null.
 */
export async function tomtomRouteTraffic(coords, { departAt, vehicle } = {}) {
  const key = TOMTOM_KEY();
  if (!key) return null;
  const step = Math.max(1, Math.ceil(coords.length / 140));
  const pts = [];
  for (let i = 0; i < coords.length; i += step) pts.push(coords[i]);
  if (pts.at(-1) !== coords.at(-1)) pts.push(coords.at(-1));
  const a = pts[0], b = pts.at(-1);
  const params = new URLSearchParams({
    key, traffic: 'true', computeTravelTimeFor: 'all', sectionType: 'traffic', routeType: 'fastest',
    routeRepresentation: 'polyline',
  });
  if (vehicle && vehicle.gvw > 3.5) {
    params.set('travelMode', 'truck');
    params.set('vehicleWeight', String(Math.round(vehicle.gvw * 1000)));
    params.set('vehicleCommercial', 'true');
  }
  if (departAt && Date.parse(departAt) > Date.now() + 5 * 60e3) params.set('departAt', new Date(departAt).toISOString().slice(0, 19));
  // one TomTom request per road, vehicle and 5 minutes, to stay inside the free monthly allowance
  const id = [pts.length, ...[0.2, 0.4, 0.6, 0.8].map((f) => pts[Math.floor(pts.length * f)].map((v) => v.toFixed(3))), a, b, params.get('vehicleWeight'), Math.floor((Date.parse(departAt) || Date.now()) / 300e3)].join('|');
  return cached(`tt:${id}`, 5 * 60e3, async () => {
  const url = `https://api.tomtom.com/routing/1/calculateRoute/${a[1]},${a[0]}:${b[1]},${b[0]}/json?${params}`;
  const res = await fetchWithTimeout(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ supportingPoints: pts.map(([lon, lat]) => ({ latitude: lat, longitude: lon })) }),
  }, 12000);
  if (!res.ok) throw new Error(`TomTom ${res.status}`);
  const d = await res.json();
  const r = d.routes?.[0];
  if (!r) return null;
  const s = r.summary;
  const tPts = r.legs.flatMap((l) => l.points.map((p) => [p.longitude, p.latitude]));
  const cum = cumulativeKm(coords);
  const sections = (r.sections || []).filter((x) => x.sectionType === 'TRAFFIC').map((x) => ({
    fromKm: nearestOnLine(tPts[x.startPointIndex], coords, cum).along,
    toKm: nearestOnLine(tPts[x.endPointIndex], coords, cum).along,
    speed: x.effectiveSpeedInKmh ?? null,
    delayMin: Math.round((x.delayInSeconds || 0) / 6) / 10,
    magnitude: x.magnitudeOfDelay ?? 0,
    category: x.simpleCategory || 'JAM',
  }));
  return {
    liveMin: s.travelTimeInSeconds / 60,
    historicMin: (s.historicTrafficTravelTimeInSeconds ?? s.travelTimeInSeconds) / 60,
    freeMin: (s.noTrafficTravelTimeInSeconds ?? s.travelTimeInSeconds) / 60,
    delayMin: (s.trafficDelayInSeconds || 0) / 60,
    sections,
  };
  });
}

/** Proxy a TomTom raster traffic tile so the key never reaches the browser. */
export async function tomtomTile(layer, z, x, y) {
  const key = TOMTOM_KEY();
  if (!key) return null;
  const path = layer === 'incidents' ? `incidents/s3` : `flow/relative0`;
  const res = await fetchWithTimeout(`https://api.tomtom.com/traffic/map/4/tile/${path}/${z}/${x}/${y}.png?key=${key}&tileSize=256`, {}, 8000);
  if (!res.ok) return null;
  return Buffer.from(await res.arrayBuffer());
}
