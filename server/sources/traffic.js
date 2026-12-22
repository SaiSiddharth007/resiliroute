// Traffic: live TomTom data when TOMTOM_API_KEY is configured, otherwise the pattern model.
//
// TomTom runs two generations of its API. The earlier one ("TomTom Maps") returns historic travel times
// and understands truck weight, so it is used first. If a key is not enabled for it, the newer "Orbis"
// API takes over: there the typical time for the hour comes from a second, historical-traffic request.
import { fetchWithTimeout, cached } from '../http.js';
import { TOMTOM_KEY } from '../config.js';
import { cumulativeKm, nearestOnLine } from '../../shared/geo.js';

const HOST = 'https://api.tomtom.com';
let api = 'maps'; // switches to 'orbis' for the life of the instance if the key is refused
const refused = (status) => [401, 403, 404, 410].includes(status);

export function trafficProvider() {
  return TOMTOM_KEY() ? 'tomtom' : 'pattern';
}

/** The free plan allows only a few requests a second, so a busy moment gets a second try. */
async function patient(get) {
  const res = await get();
  if (res.status !== 429) return res;
  await new Promise((r) => setTimeout(r, 700 + Math.random() * 800));
  return get();
}

async function route(url, supportingPoints) {
  const res = await patient(() => fetchWithTimeout(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ supportingPoints }) }, 12000));
  if (!res.ok) throw Object.assign(new Error(`TomTom ${api} ${res.status}`), { status: res.status });
  return (await res.json()).routes?.[0] || null;
}

/**
 * Live + historic traffic for a route we already have geometry for.
 * Returns { liveMin, historicMin, freeMin, delayMin, sections:[{fromKm,toKm,speed,delayMin,magnitude}] } or null.
 */
export async function tomtomRouteTraffic(coords, { departAt, vehicle } = {}) {
  const key = TOMTOM_KEY();
  if (!key) return null;
  const step = Math.max(1, Math.ceil(coords.length / 140));
  const pts = coords.filter((_, i) => i % step === 0);
  if (pts.at(-1) !== coords.at(-1)) pts.push(coords.at(-1));
  const a = pts[0], b = pts.at(-1), at = Date.parse(departAt) || Date.now();
  const weight = vehicle && vehicle.gvw > 3.5 ? Math.round(vehicle.gvw * 1000) : 0;
  // one lookup per road, vehicle and 5 minutes, to stay inside the free monthly allowance
  const id = [pts.length, ...[0.2, 0.4, 0.6, 0.8].map((f) => pts[Math.floor(pts.length * f)].map((v) => v.toFixed(3))), a, b, weight, Math.floor(at / 300e3)].join('|');
  return cached(`tt:${id}`, 5 * 60e3, async () => {
    const line = pts.map(([lon, lat]) => ({ latitude: lat, longitude: lon }));
    const place = `${a[1]},${a[0]}:${b[1]},${b[0]}/json`;
    // always with a time zone: TomTom reads a bare time as local time at the origin
    const when = at > Date.now() + 5 * 60e3 ? { departAt: new Date(at).toISOString().replace(/\.\d+Z$/, 'Z') } : {};
    let r, historic, free;
    if (api === 'maps') {
      const q = new URLSearchParams({ key, traffic: 'true', computeTravelTimeFor: 'all', sectionType: 'traffic', routeType: 'fastest', routeRepresentation: 'polyline', ...when });
      if (weight) { q.set('travelMode', 'truck'); q.set('vehicleWeight', String(weight)); q.set('vehicleCommercial', 'true'); }
      try {
        r = await route(`${HOST}/routing/1/calculateRoute/${place}?${q}`, line);
        historic = r?.summary.historicTrafficTravelTimeInSeconds;
        free = r?.summary.noTrafficTravelTimeInSeconds;
      } catch (e) {
        if (!refused(e.status)) throw e;
        console.error(`${e.message}: trying the Orbis API`);
        api = 'orbis';
      }
    }
    if (api === 'orbis') {
      const q = (traffic) => new URLSearchParams({ apiVersion: '2', key, traffic, sectionType: 'traffic', routeType: 'fast', routeRepresentation: 'polyline', ...when });
      const url = `${HOST}/maps/orbis/routing/calculateRoute/${place}?`;
      const [live, typical] = await Promise.all([route(url + q('live'), line), route(url + q('historical'), line).catch(() => null)]);
      r = live;
      historic = typical?.summary.travelTimeInSeconds;
      free = r && r.summary.travelTimeInSeconds - (r.summary.trafficDelayInSeconds || 0);
    }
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
      historicMin: (historic ?? s.travelTimeInSeconds) / 60,
      freeMin: (free ?? s.travelTimeInSeconds) / 60,
      delayMin: (s.trafficDelayInSeconds || 0) / 60,
      sections,
    };
  });
}

/**
 * Live traffic as vector road lines (traffic_level: speed as a share of the free-flowing speed), fetched here
 * so the key never reaches the browser.
 */
export async function tomtomFlowTile(z, x, y) {
  const key = TOMTOM_KEY();
  if (!key) return null;
  const get = (u) => patient(() => fetchWithTimeout(u, {}, 8000));
  let res = null;
  if (api === 'maps') {
    res = await get(`${HOST}/traffic/map/4/tile/flow/relative/${z}/${x}/${y}.pbf?key=${key}`);
    if (refused(res.status)) res = null;
  }
  res ||= await get(`${HOST}/maps/orbis/traffic/tile/flow/${z}/${x}/${y}.pbf?apiVersion=1&key=${key}`);
  if (!res.ok) throw new Error(`TomTom tile ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
