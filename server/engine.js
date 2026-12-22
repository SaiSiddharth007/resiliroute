// ResiliRoute routing engine (methodology steps 4–5: route optimisation on a dynamically updated network).
//
// 1. Candidate generation — OSRM alternatives + corridor-level A* alternatives on the NER graph,
//    materialised into real road geometry through OSRM via-points.
// 2. Time-aware link-cost evaluation — every km is scored for the hour the vehicle will actually be
//    there: forecast rain (Caine intensity–duration threshold × terrain susceptibility), visibility,
//    wind, night hill-driving, NDMA/IMD alert polygons, EONET/GDACS events, recent earthquakes, driver
//    reports, bridge load limits, gradient-aware vehicle speeds and traffic.
// 3. Ranking — generalised cost = ETA × risk penalty (safety weight set by the driver).
// 4. Departure advisor — re-simulates the recommended route for later departures.

import network from './data/network.js';
import bridgesData from './data/bridges.js';
import borders from './data/borders.js';
import { CorridorGraph } from '../shared/network.js';
import { cumulativeKm, sampleLine, nearestOnLine, haversineKm, GridIndex, pointInRing, bboxOf, overlapRatio, simplify, inBbox, decodePolyline, pointAtKm } from '../shared/geo.js';
import {
  VEHICLES, CARGO, REPORT_TYPES, segmentComponents, speedMultiplier, terrainSpeed, terrainSusceptibility,
  routeScore, riskLabel, generalisedCost, fuelLitres, patternCongestion, officialScore, imdRainCategory, clamp, COMPONENT_LABELS,
} from '../shared/risk.js';
import { weatherForPoints, weatherAt, WMO } from './sources/weather.js';
import { terrainElevations } from './sources/terrain.js';
import { osrmRoutes, compactSteps, routeRefs } from './sources/osrm.js';
import { allHazards, crowdReports } from './sources/hazards.js';
import { tomtomRouteTraffic, trafficProvider } from './sources/traffic.js';

export const graph = new CorridorGraph(network);
const bridgeIdx = new GridIndex(0.02);
bridgesData.forEach((b, i) => bridgeIdx.insert(b[0], b[1], i));
const NODES = network.nodes;

const SERVICE_BBOX = [86.5, 20.5, 98.5, 30.5];

export class RouteError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

function encodePolyline(coords, precision = 5) {
  const f = 10 ** precision;
  let lastLat = 0, lastLng = 0, out = '';
  const enc = (v) => {
    v = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
    return s + String.fromCharCode(v + 63);
  };
  for (const [lng, lat] of coords) {
    const la = Math.round(lat * f), ln = Math.round(lng * f);
    out += enc(la - lastLat) + enc(ln - lastLng);
    lastLat = la; lastLng = ln;
  }
  return out;
}

function nearestPlace(coord, maxKm = 28) {
  let best = null;
  for (const n of NODES) {
    const d = haversineKm(coord, [n.lon, n.lat]);
    if (d <= maxKm && (!best || d < best.km)) best = { name: n.name, km: d };
  }
  return best?.name || null;
}

// ——— hazards prepared for fast spatial lookups ———
function prepareHazards(hz, now) {
  const official = (hz.official || []).filter((a) => a.rings?.length).map((a) => ({ ...a, bbox: bboxOf(a.rings.flat()), score: officialScore(a) }));
  const events = [...(hz.eonet || []), ...(hz.gdacs || [])].filter((e) => now - e.published < 21 * 86400e3 && e.category !== 'wildfires');
  const quakes = (hz.quakes || []).filter((q) => q.mag >= 4.5 && now - q.published < 72 * 3600e3);
  return { official, events, quakes, crowd: hz.crowd || [] };
}

function blockedLinksFrom(crowd) {
  const blocked = new Set();
  for (const r of crowd) {
    if (!REPORT_TYPES[r.type]?.blocks || r.confidence < 0.5) continue;
    for (const l of network.links) {
      const b = l._bbox || (l._bbox = bboxOf(l.geom, 0.01));
      if (!inBbox([r.lon, r.lat], b)) continue;
      if (nearestOnLine([r.lon, r.lat], l.geom).km < 0.5) blocked.add(l.id);
    }
  }
  return blocked;
}

// ——— 1. candidates ———
function viaAnchors(path, from, to) {
  const vias = [];
  path.steps.forEach((s, i) => {
    const S = graph.nodes.get(s.dir === 1 ? s.link.a : s.link.b);
    const E = graph.nodes.get(s.dir === 1 ? s.link.b : s.link.a);
    const A = s.link.anchor;
    if (i === 0 && haversineKm(from, [E.lon, E.lat]) < haversineKm(A, [E.lon, E.lat])) return;
    if (i === path.steps.length - 1 && haversineKm(to, [S.lon, S.lat]) < haversineKm(A, [S.lon, S.lat])) return;
    vias.push(A);
  });
  return vias.slice(0, 10);
}

async function generateCandidates(from, to, blocked) {
  const costFn = (link) => (blocked.has(link.id) ? Infinity : link.min * (1 + 0.6 * link.terrain.susceptibility));
  const paths = graph.alternatives(from, to, costFn, 3);
  const jobs = [osrmRoutes([from, to], { alternatives: true }).then((rs) => rs.map((r) => ({ route: r, src: 'direct' })))];
  for (const p of paths) {
    const vias = viaAnchors(p, from, to);
    if (!vias.length) continue;
    jobs.push(osrmRoutes([from, ...vias, to]).then((rs) => rs.slice(0, 1).map((r) => ({ route: r, src: 'corridor', path: p }))));
  }
  const settled = await Promise.allSettled(jobs);
  const all = settled.flatMap((s) => (s.status === 'fulfilled' ? s.value : []));
  if (!all.length) {
    const err = settled.find((s) => s.status === 'rejected');
    throw new RouteError(err ? 'Road routing service is unreachable right now — try again, or use offline mode.' : 'No drivable road found between these points.', err ? 503 : 404);
  }
  const domestic = all.filter((c) => !leavesIndia(c.route) && (c.src === 'direct' || !doublesBack(c.route.geometry.coordinates)));
  // drop long detours (>1.8× shortest) and near-duplicates
  const kept = [];
  const consider = (list, maxDetour, maxOverlap) => {
    const minDist = Math.min(...[...kept, ...list].map((c) => c.route.distance));
    for (const c of list.sort((a, b) => a.route.duration - b.route.duration)) {
      if (kept.length >= 4) break;
      if (c.route.distance > minDist * maxDetour && kept.length) continue;
      c.simple = simplify(c.route.geometry.coordinates, 0.002);
      if (kept.some((k) => overlapRatio(c.simple, k.simple, 1.2) > maxOverlap && overlapRatio(k.simple, c.simple, 1.2) > maxOverlap)) continue;
      kept.push(c);
    }
  };
  if (domestic.length) consider(domestic, 1.8, 0.88);

  // Fewer than three ways found: look for other highways between the two places. Try points on corridors
  // the current routes miss, then points to either side of the direct line.
  if (kept.length < 3) {
    const D = haversineKm(from, to);
    const lines = kept.map((k) => ({ line: k.simple, cum: cumulativeKm(k.simple) }));
    const gap = (p) => Math.min(...lines.map((l) => nearestOnLine(p, l.line, l.cum).km));
    const detour = (p) => (haversineKm(from, p) + haversineKm(p, to)) / D;
    const tries = [];
    const add = (p) => { if (tries.length < 6 && tries.every((t) => haversineKm(t, p) > D * 0.12)) tries.push(p); };
    network.links.filter((l) => !blocked.has(l.id)).flatMap((l) => l.wx).filter((p) => detour(p) < 1.4 && gap(p) > Math.max(4, D * 0.04))
      .sort((a, b) => detour(a) - detour(b)).slice(0, 40).forEach((p) => { if (tries.length < 4) add(p); });
    const k = Math.cos((from[1] * Math.PI) / 180), dx = (to[0] - from[0]) * k, dy = to[1] - from[1];
    for (const f of [0.2, -0.2]) add([(from[0] + to[0]) / 2 - (dy * f) / k, (from[1] + to[1]) / 2 + dx * f]);
    const more = (await Promise.allSettled(tries.map((p) => osrmRoutes([from, p, to])))).flatMap((s) => (s.status === 'fulfilled' ? s.value.slice(0, 1) : []));
    const found = more.filter((r) => !leavesIndia(r) && !doublesBack(r.geometry.coordinates)).map((route) => ({ route, src: 'explore' }));
    if (found.length) consider(found, 1.6, 0.8);
  }
  if (!kept.length) throw new RouteError('The only road found between these places crosses an international border, so it cannot be used.', 404);
  return kept;
}

const borderRings = Object.values(borders).flat().map((ring) => ({ ring, box: bboxOf(ring), cum: cumulativeKm(ring) }));
/**
 * True when a route really crosses into a neighbouring country. Highways here run along border rivers and
 * the border data is only good to about 2.6 km, so a crossing has to go more than 3 km deep, or use a
 * Bangladeshi road number (N2, R220, Z1202).
 */
function leavesIndia(route) {
  let abroad = 0;
  for (const s of (route.legs || []).flatMap((l) => l.steps)) if (/(^|;)\s*[NRZ]\s?\d+/.test(s.ref || '')) abroad += s.distance;
  if (abroad > 1500) return true;
  let deep = 0;
  for (const { coord } of sampleLine(simplify(route.geometry.coordinates, 0.001), 2)) {
    for (const b of borderRings) if (inBbox(coord, b.box) && pointInRing(coord, b.ring) && nearestOnLine(coord, b.ring, b.cum).km > 3) deep++;
    if (deep >= 2) return true;
  }
  return false;
}

/** True when a route drives out and comes back along the same road just to touch a via-point. */
function doublesBack(coords) {
  const step = 0.3, pts = sampleLine(simplify(coords, 0.0005), step);
  const grid = new GridIndex(0.01);
  let km = 0;
  for (const p of pts) {
    if (grid.near(p.coord[0], p.coord[1], 0.004).some((q) => p.km - q.km > 4 && haversineKm(p.coord, q.coord) < 0.22)) km += step;
    grid.insert(p.coord[0], p.coord[1], p);
  }
  return km > Math.max(3, pts.at(-1).km * 0.015);
}

// ——— 2a. static per-km analysis (terrain, alerts, reports, bridges) ———
async function analyse(cand, hz, vehicle, from, to) {
  const coords = cand.route.geometry.coordinates;
  const cum = cumulativeKm(coords);
  const totalKm = cum.at(-1);
  const stepKm = totalKm > 700 ? 2 : totalKm > 350 ? 1.5 : 1;
  const samples = sampleLine(coords, stepKm, cum);
  const elev = (await terrainElevations(samples.map((s) => s.coord), 9)).map((e) => e ?? 0);
  const engineKmh = (cand.route.distance / Math.max(1, cand.route.duration)) * 3.6;

  const segs = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i];
    const km = b.km - a.km;
    const mid = [(a.coord[0] + b.coord[0]) / 2, (a.coord[1] + b.coord[1]) / 2];
    const chord = haversineKm(a.coord, b.coord);
    const sin = km / Math.max(chord, 0.02);
    const w = Math.max(1, Math.round(2 / stepKm));
    let mn = Infinity, mx = -Infinity;
    for (let k = Math.max(0, i - w); k <= Math.min(elev.length - 1, i + w); k++) { mn = Math.min(mn, elev[k]); mx = Math.max(mx, elev[k]); }
    const relief = mx - mn;
    const grade = ((elev[i] - elev[i - 1]) / (km * 1000)) * 100;
    const sus = terrainSusceptibility(elev[i], relief, grade);
    const vCar = terrainSpeed(sin, relief, grade, engineKmh);
    const vVeh = Math.min(vCar * vehicle.speedFactor, vehicle.vmax);
    // official alert polygons covering this point
    const alerts = [];
    for (const al of hz.official) if (inBbox(mid, al.bbox) && al.rings.some((r) => pointInRing(mid, r))) alerts.push(al);
    let eventScore = 0;
    for (const e of hz.events) {
      const d = haversineKm(mid, [e.lon, e.lat]);
      if (d < 25) eventScore = Math.max(eventScore, (e.event?.toLowerCase().includes('flood') ? 0.6 : 0.4) * (1 - d / 25));
    }
    let quake = 0;
    for (const q of hz.quakes) {
      const d = haversineKm(mid, [q.lon, q.lat]);
      if (d < 80) quake = Math.max(quake, clamp((q.mag - 4) / 2.5) * (1 - d / 80));
    }
    segs.push({ i: i - 1, km, startKm: a.km, endKm: b.km, mid, elev: elev[i], relief, grade, sus, vCar, vVeh, alerts, eventScore, quake, crowd: 0, crowdReports: [], blocked: false });
  }

  // driver reports projected onto the route
  const crowdHits = [];
  for (const r of hz.crowd) {
    if (!inBbox([r.lon, r.lat], bboxOf(cand.simple, 0.02))) continue;
    const n = nearestOnLine([r.lon, r.lat], coords, cum);
    if (n.km > 0.4) continue;
    const seg = segs[Math.min(segs.length - 1, Math.floor(n.along / stepKm))];
    const T = REPORT_TYPES[r.type];
    seg.crowd = Math.max(seg.crowd, T.risk * r.confidence);
    seg.crowdReports.push(r);
    if (T.blocks && r.confidence >= 0.5) seg.blocked = true;
    crowdHits.push({ ...r, km: n.along, offKm: n.km });
  }

  // bridges on the route (OSM), with load-limit checks
  const seen = new Set();
  const bridgeHits = [];
  for (let i = 0; i < coords.length; i++) {
    const [x, y] = coords[i];
    for (const j of bridgeIdx.near(x, y, 0.004)) {
      if (seen.has(j)) continue;
      const b = bridgesData[j];
      if (Math.abs(b[0] - x) > 0.01 || Math.abs(b[1] - y) > 0.01) continue;
      const n = nearestOnLine([b[0], b[1]], coords, cum, Math.max(0, i - 4), Math.min(coords.length - 1, i + 4));
      if (n.km <= 0.03) { seen.add(j); bridgeHits.push({ km: n.along, lon: b[0], lat: b[1], lengthM: b[2], cls: b[3], maxweight: b[4], name: b[5], ref: b[6] }); }
    }
  }
  bridgeHits.sort((a, b) => a.km - b.km);
  const crowdBridges = crowdHits.filter((r) => r.type === 'bridge');
  const violations = [
    ...bridgeHits.filter((b) => b.maxweight != null && b.maxweight < vehicle.gvw).map((b) => ({ km: b.km, name: b.name, limitT: b.maxweight, source: 'OpenStreetMap' })),
    ...crowdBridges.filter((r) => r.weightT != null && r.weightT < vehicle.gvw).map((r) => ({ km: r.km, name: r.road || 'Reported bridge', limitT: r.weightT, source: 'Driver report' })),
  ];

  let ascent = 0, descent = 0, maxGrade = 0, steepKm = 0, hillKm = 0;
  for (let i = 1; i < elev.length; i++) { const d = elev[i] - elev[i - 1]; if (d > 0) ascent += d; else descent -= d; }
  for (const s of segs) { maxGrade = Math.max(maxGrade, Math.abs(s.grade)); if (Math.abs(s.grade) > 6) steepKm += s.km; if (s.sus > 0.4) hillKm += s.km; }

  return {
    coords, cum, totalKm, stepKm, segs, crowdHits, bridgeHits, violations,
    terrain: { ascent: Math.round(ascent), descent: Math.round(descent), maxElev: Math.max(...elev), minElev: Math.min(...elev), maxGrade: Math.round(maxGrade * 10) / 10, steepKm: Math.round(steepKm), hillKm: Math.round(hillKm) },
  };
}

// ——— 2b. time propagation ———
/**
 * Fit the drive-time model to what TomTom measures on this road.
 * Cars take TomTom's time as it is. TomTom does not know how a loaded truck climbs, so heavier vehicles keep
 * the terrain model's time where that is longer, and are never promised anything quicker than measured.
 * drive scales driving time; jam is everyday congestion plus incidents, as a share of driving time.
 */
function calibrate(A, vehicle, tt) {
  const model = A.segs.reduce((t, s) => t + (s.km / s.vVeh) * 60, 0);
  const drive = vehicle.gvw > 3.5 ? Math.max(model, tt.freeMin) : tt.freeMin;
  return { drive: drive / model, jam: Math.max(0, tt.liveMin - tt.freeMin) / model };
}
const UNCALIBRATED = { drive: 1, jam: null }; // jam null: use the time-of-day pattern near towns

function simulate(A, departMs, vehicle, wx, cal = UNCALIBRATED) {
  let t = departMs;
  const now = Date.now();
  let baseMin = 0, weatherMin = 0, trafficMin = 0;
  const out = [];
  let blocked = false;
  const compSum = {}, compPeak = {};
  for (const s of A.segs) {
    const series = wx.lookup(s.mid[0], s.mid[1]);
    const w = weatherAt(series, t) || { hourly: [], rain24: 0, intensity: 0, visibility: null, gust: null };
    let official = s.eventScore;
    const activeAlerts = [];
    for (const al of s.alerts) {
      const end = al.expires || al.published + 24 * 3600e3;
      if (t >= (al.effective || 0) - 3 * 3600e3 && t <= end) { official = Math.max(official, al.score); activeAlerts.push(al.id); }
    }
    const { comps, risk } = segmentComponents(w, { elev: s.elev, relief: s.relief, grade: s.grade, susceptibility: s.sus }, { lat: s.mid[1], lon: s.mid[0], time: t, official, crowd: s.crowd, quake: s.quake });
    const mult = speedMultiplier(vehicle, w, s.grade, risk);
    const freeDt = (s.km / s.vVeh) * 60 * cal.drive, clearDt = freeDt / mult;
    const jamDt = cal.jam == null ? clearDt * (patternCongestion(s.mid[0], s.mid[1], t, NODES) - 1) : (freeDt / cal.drive) * cal.jam;
    const dt = clearDt + jamDt, v = (s.km / dt) * 60;
    baseMin += freeDt;
    weatherMin += clearDt - freeDt;
    trafficMin += jamDt;
    for (const k in comps) { compSum[k] = (compSum[k] || 0) + comps[k] * s.km; compPeak[k] = Math.max(compPeak[k] || 0, comps[k]); }
    if (s.blocked) blocked = true;
    out.push({ km: s.km, startKm: s.startKm, risk, comps, t, w, activeAlerts, v });
    t += dt * 60e3;
  }
  // driver-reported delays
  let reportMin = 0;
  for (const r of A.crowdHits) reportMin += (REPORT_TYPES[r.type]?.delayMin || 0) * r.confidence;
  const etaMin = baseMin + weatherMin + trafficMin + reportMin;
  const score = routeScore(out.map((x) => ({ km: x.km, risk: x.risk })));
  const forecastLimited = t > now + 66 * 3600e3;
  return {
    etaMin, baseMin, weatherMin, trafficMin, reportMin, score, blocked, segs: out,
    comps: Object.fromEntries(Object.keys(compSum).map((k) => [k, { mean: Math.round((compSum[k] / A.totalKm) * 100), peak: Math.round(compPeak[k] * 100) }])),
    forecastLimited,
  };
}

/** Stretches reported closed in the driver's direction, near ones joined. A few metres is map-matching noise. */
export function closuresOf(traffic) {
  const out = [];
  for (const s of (traffic?.sections || []).filter((x) => x.category === 'ROAD_CLOSURE').sort((a, b) => a.fromKm - b.fromKm)) {
    const last = out.at(-1), km = s.toKm - s.fromKm;
    if (last && s.fromKm - last.toKm < 2) { last.toKm = Math.max(last.toKm, s.toKm); last.km += km; } else out.push({ fromKm: s.fromKm, toKm: s.toKm, km });
  }
  return out.filter((c) => c.km >= 0.2);
}

// ——— presentation ———
function viaLabel(A, from, to) {
  const simple = simplify(A.coords, 0.001);
  const cum = cumulativeKm(simple);
  const hits = [];
  for (const n of NODES) {
    const p = [n.lon, n.lat];
    if (haversineKm(p, from) < 20 || haversineKm(p, to) < 20) continue;
    const r = nearestOnLine(p, simple, cum);
    if (r.km < 6) hits.push({ name: n.name, along: r.along, w: n.traffic });
  }
  hits.sort((a, b) => a.along - b.along);
  return hits.map((h) => h.name);
}

function timeStr(ms) {
  return new Date(ms + 5.5 * 3600e3).toISOString().slice(11, 16);
}

function advisories(A, S, vehicle, cargo, clockH, departMs) {
  const notes = [];
  // heaviest rain encountered
  let worst = null;
  for (const s of S.segs) if (!worst || s.w.intensity > worst.w.intensity) worst = s;
  if (worst && worst.w.intensity >= 2.5) {
    const place = nearestPlace(A.segs[S.segs.indexOf(worst)].mid);
    const cat = imdRainCategory(worst.w.rain24);
    notes.push({ level: worst.w.intensity >= 7.6 ? 'warn' : 'info', kind: 'rain', text: `${worst.w.intensity >= 7.6 ? 'Heavy' : 'Moderate'} rain (${worst.w.intensity.toFixed(1)} mm/h) expected ${place ? `near ${place}` : `at km ${Math.round(worst.startKm)}`} around ${timeStr(worst.t)} when you pass${cat.level >= 2 ? ` — IMD "${cat.label}" 24-h total` : ''}.` });
  }
  // landslide hot spots
  const ls = S.segs.filter((s) => s.comps.landslide >= 0.35);
  if (ls.length) {
    const first = ls[0];
    const place = nearestPlace(A.segs[S.segs.indexOf(first)].mid);
    notes.push({ level: 'warn', kind: 'landslide', text: `Elevated landslide risk on ${Math.round(ls.reduce((s, x) => s + x.km, 0))} km of hill road${place ? ` (from near ${place})` : ''}: rainfall exceeds the intensity–duration trigger on steep terrain. Watch for debris and avoid stopping below cut slopes.` });
  }
  // night hill driving
  const night = S.segs.filter((s) => s.comps.night > 0.05);
  if (night.length) {
    const km = Math.round(night.reduce((s, x) => s + x.km, 0));
    if (km >= 10) notes.push({ level: 'info', kind: 'night', text: `${km} km of hill sections will be driven after dark (${timeStr(night[0].t)}–${timeStr(night.at(-1).t)} IST). Consider a halt before the ghat sections.` });
  }
  const fog = S.segs.filter((s) => s.w.visibility != null && s.w.visibility < 500);
  if (fog.length) notes.push({ level: 'warn', kind: 'fog', text: `Visibility below 500 m forecast on ${Math.round(fog.reduce((s, x) => s + x.km, 0))} km — use fog lamps, keep 3-second gaps.` });
  // official alerts
  const ids = new Set(S.segs.flatMap((s) => s.activeAlerts));
  if (ids.size) notes.push({ level: 'warn', kind: 'official', text: `${ids.size} official alert${ids.size > 1 ? 's' : ''} (NDMA SACHET / IMD) cover this route at your time of passage.` });
  // reports
  if (A.crowdHits.length) notes.push({ level: A.crowdHits.some((r) => REPORT_TYPES[r.type]?.blocks) ? 'danger' : 'warn', kind: 'reports', text: `${A.crowdHits.length} live driver report${A.crowdHits.length > 1 ? 's' : ''} on this route: ${[...new Set(A.crowdHits.map((r) => REPORT_TYPES[r.type].label.toLowerCase()))].join(', ')}.` });
  // terrain
  if (A.terrain.maxGrade >= 7 && vehicle.gvw >= 7.5) notes.push({ level: 'info', kind: 'grade', text: `Steep gradients up to ${A.terrain.maxGrade}% and ${A.terrain.ascent.toLocaleString('en-IN')} m of total climb — use low gear on descents and check brakes before ghat sections.` });
  // bridges
  if (A.violations.length) notes.push({ level: 'danger', kind: 'bridge', text: `${A.violations.length} bridge${A.violations.length > 1 ? 's' : ''} on this route ${A.violations.length > 1 ? 'have' : 'has'} a load limit below your ${vehicle.gvw} t vehicle.` });
  else if (A.bridgeHits.length && vehicle.gvw >= 16) {
    const unrated = A.bridgeHits.filter((b) => b.maxweight == null).length;
    if (unrated) notes.push({ level: 'info', kind: 'bridge', text: unrated === A.bridgeHits.length ? `None of the ${A.bridgeHits.length} bridges on this route has a published load rating in OpenStreetMap — obey posted limits for your ${vehicle.gvw} t vehicle.` : `${A.bridgeHits.length} bridges on route; ${unrated} have no published load rating in OpenStreetMap — obey posted limits for your ${vehicle.gvw} t vehicle.` });
  }
  // cold chain
  if (clockH) {
    const margin = clockH * 60 - S.etaMin;
    notes.push({ level: margin < 0 ? 'danger' : margin < 120 ? 'warn' : 'ok', kind: 'clock', text: margin >= 0 ? `Arrives within the ${clockH} h ${CARGO[cargo]?.label.toLowerCase() || 'cargo'} window with ${fmtDur(margin)} to spare.` : `Exceeds the ${clockH} h ${CARGO[cargo]?.label.toLowerCase() || 'cargo'} window by ${fmtDur(-margin)}.` });
  }
  if (S.forecastLimited) notes.push({ level: 'info', kind: 'forecast', text: 'Part of this trip is beyond the 72-hour forecast horizon; later segments use the last available forecast hour.' });
  return notes;
}

const fmtDur = (min) => {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h} h ${m} min` : `${m} min`;
};

const max = (a) => Math.round(Math.max(0, ...a) * 10) / 10;

function present(c, A, S, ctx, traffic) {
  const { vehicle, cargo, clockH, departMs, from, to, fuelPrice } = ctx;
  const eta = S.etaMin;
  const litres = fuelLitres(vehicle, A.totalKm, A.terrain.ascent, S.trafficMin + S.reportMin);
  // per-km risk for colouring the line
  const riskKm = S.segs.map((s) => Math.round(s.risk * 100));
  // elevation/risk profile (≤ 240 points)
  const stride = Math.max(1, Math.ceil(A.segs.length / 240));
  const profile = [];
  for (let i = 0; i < A.segs.length; i += stride) {
    const s = A.segs[i], x = S.segs[i];
    profile.push([Math.round(s.endKm * 10) / 10, Math.round(s.elev), Math.round(x.risk * 100), Math.round(x.w.intensity * 10) / 10, Math.round((x.t - departMs) / 60e3), Math.round(x.v)]);
  }
  // weather timeline — 8 checkpoints
  const checkpoints = [];
  const nC = Math.min(8, S.segs.length);
  for (let k = 0; k < nC; k++) {
    const i = Math.min(S.segs.length - 1, Math.round(((S.segs.length - 1) * k) / Math.max(1, nC - 1)));
    const s = S.segs[i], a = A.segs[i];
    checkpoints.push({ km: Math.round(a.endKm), place: nearestPlace(a.mid) || null, t: s.t, rain: Math.round(s.w.intensity * 10) / 10, rain24: Math.round(s.w.rain24), vis: s.w.visibility, code: s.w.code, label: WMO[s.w.code] || '', temp: s.w.temp, risk: Math.round(s.risk * 100) });
  }
  // hazards along the route
  const hazards = [];
  const seenAlerts = new Set();
  S.segs.forEach((s, i) => {
    for (const id of s.activeAlerts) {
      if (seenAlerts.has(id)) continue;
      seenAlerts.add(id);
      const al = A.segs[i].alerts.find((x) => x.id === id);
      hazards.push({ id, kind: 'official', source: al.source, title: al.event, detail: al.headline, severity: al.severity, km: Math.round(A.segs[i].startKm), t: s.t, lon: A.segs[i].mid[0], lat: A.segs[i].mid[1], expires: al.expires });
    }
  });
  for (const r of A.crowdHits) hazards.push({ id: r.id, kind: 'crowd', source: 'Driver report', type: r.type, title: REPORT_TYPES[r.type].label, detail: r.note || r.road || '', severity: r.severity, km: Math.round(r.km), lon: r.lon, lat: r.lat, confidence: r.confidence, confirmations: r.confirmations, published: r.published });
  const closures = closuresOf(traffic), closedKm = Math.round(closures.reduce((t, c) => t + c.km, 0) * 10) / 10, cumKm = cumulativeKm(A.coords);
  for (const c of closures) {
    const [lon, lat] = pointAtKm(A.coords, cumKm, c.fromKm);
    hazards.push({ id: `closed-${c.fromKm.toFixed(1)}`, kind: 'closure', source: 'TomTom', type: 'blocked', title: 'Road closed', detail: `${Math.max(0.1, c.km).toFixed(1)} km reported closed`, severity: 'Severe', km: Math.round(c.fromKm * 10) / 10, lon, lat });
  }
  hazards.sort((a, b) => a.km - b.km);
  const via = viaLabel(A, from, to);
  const refs = routeRefs(c.route);
  const name = `${refs.slice(0, 2).join(' · ') || 'Local roads'}${via.length ? ` via ${via.slice(0, 2).join(', ')}` : ''}`;
  return {
    id: '',
    name, refs, via,
    distanceKm: Math.round(A.totalKm * 10) / 10,
    etaMin: Math.round(eta),
    arrival: departMs + eta * 60e3,
    breakdown: { drive: Math.round(S.baseMin), weather: Math.round(S.weatherMin), traffic: Math.round(S.trafficMin), reports: Math.round(S.reportMin) },
    traffic: traffic ? { provider: 'tomtom', liveMin: Math.round(traffic.liveMin), typicalMin: Math.round(traffic.historicMin), freeMin: Math.round(traffic.freeMin), liveDelayMin: Math.round(traffic.delayMin), typicalDelayMin: Math.round(traffic.historicMin - traffic.freeMin), sections: traffic.sections } : { provider: 'pattern', liveDelayMin: Math.round(S.trafficMin) },
    score: S.score, risk: riskLabel(S.score), blocked: S.blocked, closedKm, closures: closures.map((c) => [Math.round(c.fromKm), Math.round(c.toKm)]),
    components: Object.fromEntries(Object.entries(S.comps).map(([k, v]) => [k, { ...v, label: COMPONENT_LABELS[k] }])),
    // the measured values behind the risk, so a zero can be explained
    conditions: {
      rain24: max(S.segs.map((s) => s.w.rain24)), rainNow: max(S.segs.map((s) => s.w.intensity)),
      visibility: S.segs.some((s) => s.w.visibility != null) ? Math.min(...S.segs.map((s) => s.w.visibility ?? Infinity)) : null,
      gust: S.segs.some((s) => s.w.gust != null) ? max(S.segs.map((s) => s.w.gust ?? 0)) : null,
      nightHillKm: Math.round(S.segs.reduce((t, s, i) => t + (s.comps.night > 0 && A.segs[i].sus > 0.4 ? s.km : 0), 0)),
    },
    terrain: A.terrain,
    bridges: {
      count: A.bridgeHits.length, rated: A.bridgeHits.filter((b) => b.maxweight != null).length, violations: A.violations,
      list: A.bridgeHits.slice(0, 400).map((b) => [Math.round(b.km * 10) / 10, b.lon, b.lat, b.lengthM, b.maxweight, b.name]),
    },
    fuel: { litres: Math.round(litres), cost: Math.round(litres * fuelPrice), co2kg: Math.round(litres * 2.68), price: fuelPrice },
    hazards, checkpoints, profile,
    riskKm, stepKm: A.stepKm,
    geometry: encodePolyline(simplify(A.coords, 0.00012)),
    steps: compactSteps(c.route),
    advisories: advisories(A, S, vehicle, cargo, clockH, departMs),
    cost: generalisedCost(eta, S.score, ctx.safety, S.blocked, A.violations.length) + (closedKm ? 1e5 + closedKm * 100 : 0),
  };
}

function validPoint(p) {
  return Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && inBbox(p, SERVICE_BBOX);
}

export async function planRoutes(body) {
  const from = [Number(body.from?.lon), Number(body.from?.lat)];
  const to = [Number(body.to?.lon), Number(body.to?.lat)];
  if (!validPoint(from) || !validPoint(to)) throw new RouteError('ResiliRoute covers the North Eastern Region (and the Siliguri gateway). Pick a start and destination inside it.');
  if (haversineKm(from, to) < 0.3) throw new RouteError('Start and destination are the same place.');
  const base = VEHICLES[body.vehicle] || VEHICLES.truck;
  const vehicle = { ...base, gvw: clamp(Number(body.weightT) || base.gvw, 0.5, 60) };
  const cargo = CARGO[body.cargo] ? body.cargo : 'general';
  const clockH = body.clockH ? clamp(Number(body.clockH), 1, 240) : CARGO[cargo].clockH || null;
  const now = Date.now();
  const departMs = clamp(body.departAt ? Date.parse(body.departAt) || now : now, now - 5 * 60e3, now + 48 * 3600e3);
  const safety = clamp(Number(body.safety ?? 0.6));
  const fuelPrice = clamp(Number(body.fuelPrice) || 92, 40, 200);

  const hzPromise = allHazards();
  const crowdNow = await crowdReports().catch(() => []);
  const cands = await generateCandidates(from, to, blockedLinksFrom(crowdNow));
  const hzRaw = await hzPromise;
  const hz = prepareHazards(hzRaw, now);

  const analysed = await Promise.all(cands.map((c) => analyse(c, hz, vehicle, from, to)));
  // weather for every segment of every candidate, one batched fetch
  const wx = await weatherForPoints(analysed.flatMap((A) => A.segs.map((s) => s.mid)));
  const provider = trafficProvider();
  const traffic = provider === 'tomtom'
    ? await Promise.all(analysed.map((A) => tomtomRouteTraffic(A.coords, { departAt: new Date(departMs).toISOString(), vehicle }).catch((e) => { console.error('tomtom', e.message); return null; })))
    : analysed.map(() => null);

  const ctx = { vehicle, cargo, clockH, departMs, from, to, safety, fuelPrice };
  // a road TomTom could not time gets the average fit of the others, so all routes are compared on one scale
  const fits = analysed.map((A, k) => traffic[k] && calibrate(A, vehicle, traffic[k])), known = fits.filter(Boolean);
  const mean = (f) => known.reduce((t, c) => t + c[f], 0) / known.length;
  const cals = fits.map((c) => c || (known.length ? { drive: mean('drive'), jam: mean('jam') } : UNCALIBRATED));
  const routes = analysed.map((A, k) => present(cands[k], A, simulate(A, departMs, vehicle, wx, cals[k]), ctx, traffic[k]));
  routes.forEach((r, i) => (r.id = `r${i + 1}`));

  // rank
  const feasible = routes.filter((r) => Number.isFinite(r.cost));
  const open = feasible.filter((r) => !r.closedKm); // a road with a closed stretch is a last resort, however quick
  const pool = open.length ? open : feasible.length ? feasible : routes;
  const rec = pool.reduce((a, b) => (b.cost < a.cost ? b : a));
  const fastest = pool.reduce((a, b) => (b.etaMin < a.etaMin ? b : a));
  // a one-point difference in risk is noise: among near-equal routes, the quicker one is the safest choice
  const lowest = Math.min(...pool.map((r) => r.score));
  const safest = pool.filter((r) => r.score <= lowest + 1).reduce((a, b) => (b.etaMin < a.etaMin ? b : a));
  for (const r of routes) {
    r.tags = [];
    if (r === rec) r.tags.push('recommended');
    if (r === fastest) r.tags.push('fastest');
    if (r === safest) r.tags.push('safest');
    if (r.blocked) r.tags.push('blocked');
    if (r.closedKm) r.tags.push('closed');
    if (r.bridges.violations.length) r.tags.push('bridge-limit');
  }
  const recA = analysed[routes.indexOf(rec)];
  routes.sort((a, b) => (a === rec ? -1 : b === rec ? 1 : a.cost - b.cost));

  // departure advisor on the recommended route
  const advisor = departureAdvisor(recA, rec, vehicle, wx, ctx, { drive: cals[analysed.indexOf(recA)].drive, jam: null });

  return {
    generated: now,
    request: { from: { lon: from[0], lat: from[1], label: body.from?.label || null }, to: { lon: to[0], lat: to[1], label: body.to?.label || null }, vehicle: vehicle.id, weightT: vehicle.gvw, cargo, clockH, departAt: departMs, safety, fuelPrice },
    trafficProvider: traffic.some(Boolean) ? 'tomtom' : 'pattern', // what was actually used, not what is configured
    sources: Object.fromEntries(Object.entries(hzRaw.status).map(([k, v]) => [k, v === 'ok'])),
    routes,
    advisor,
  };
}

function departureAdvisor(A, rec, vehicle, wx, ctx, cal) {
  if (!A) return null;
  const now = Date.now();
  const offsets = [0, 1, 2, 3, 4, 6, 8, 10, 12, 15, 18, 21, 24, 30, 36, 42, 48];
  const slots = [];
  for (const h of offsets) {
    const t = ctx.departMs + h * 3600e3;
    if (t > now + 60 * 3600e3) break;
    const S = simulate(A, t, vehicle, wx, cal);
    slots.push({ offsetH: h, departAt: t, etaMin: Math.round(S.etaMin), score: S.score, arrival: t + S.etaMin * 60e3, cost: generalisedCost(S.etaMin, S.score, ctx.safety, false, 0) + h * 60 * 0.06 });
  }
  if (!slots.length) return null;
  const best = slots.reduce((a, b) => (b.cost < a.cost ? b : a));
  const nowSlot = slots[0];
  const better = best.offsetH > 0 && best.score <= nowSlot.score - 6;
  let why = 'conditions improve';
  if (better) {
    const a = simulate(A, nowSlot.departAt, vehicle, wx, cal).comps, b = simulate(A, best.departAt, vehicle, wx, cal).comps;
    const REASON = { night: 'more of the hill sections are driven in daylight', visibility: 'fog and low cloud clear', landslide: 'rain on the steep sections eases', flood: 'flooding risk drops', wind: 'winds ease', official: 'official alerts expire', terrain: 'conditions improve' };
    const top = Object.keys(a).map((k) => [k, (a[k]?.mean || 0) + (a[k]?.peak || 0) / 4 - ((b[k]?.mean || 0) + (b[k]?.peak || 0) / 4)]).sort((x, y) => y[1] - x[1])[0];
    if (top && top[1] > 0) why = REASON[top[0]] || why;
  }
  return {
    routeId: rec.id, slots,
    best: better ? best : nowSlot,
    message: better
      ? `Leaving ${best.offsetH} h later lowers route risk from ${nowSlot.score} to ${best.score} — ${why}.`
      : 'Leaving now is as good as any time in the next two days for this route.',
  };
}
