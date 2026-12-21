// ResiliRoute link-cost model.
// Every road segment gets independent hazard components (0–1). They are combined as a probabilistic
// OR — risk = 1 − Π(1 − cᵢ) — and folded into a generalised travel cost the router minimises.
// Shared by the API, the hourly collector, the history backfill and the in-browser offline router.

import { sunElevation } from './geo.js';

export const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));

export const VEHICLES = {
  car:    { id: 'car',    label: 'Car / SUV',         short: 'Car',        gvw: 2,  speedFactor: 1.0,  vmax: 80, lPer100: 7,  idleLph: 0.8, gradeSens: 0.15 },
  lcv:    { id: 'lcv',    label: 'Light truck (LCV)', short: 'LCV',        gvw: 7.5, speedFactor: 0.88, vmax: 65, lPer100: 14, idleLph: 1.2, gradeSens: 0.45 },
  truck:  { id: 'truck',  label: 'Truck · 2-axle',    short: '2-axle',     gvw: 16, speedFactor: 0.78, vmax: 55, lPer100: 25, idleLph: 2.0, gradeSens: 0.75 },
  multi:  { id: 'multi',  label: 'Multi-axle truck',  short: 'Multi-axle', gvw: 35, speedFactor: 0.7,  vmax: 50, lPer100: 33, idleLph: 2.6, gradeSens: 1.0 },
  tanker: { id: 'tanker', label: 'Tanker / hazmat',   short: 'Tanker',     gvw: 30, speedFactor: 0.68, vmax: 45, lPer100: 32, idleLph: 2.4, gradeSens: 1.0, hazmat: true },
  bus:    { id: 'bus',    label: 'Bus',               short: 'Bus',        gvw: 16, speedFactor: 0.8,  vmax: 60, lPer100: 26, idleLph: 2.0, gradeSens: 0.7 },
};

export const CARGO = {
  general:    { id: 'general',    label: 'General freight' },
  perishable: { id: 'perishable', label: 'Perishable food', clockH: 18 },
  medical:    { id: 'medical',    label: 'Vaccines / medical', clockH: 24 },
  relief:     { id: 'relief',     label: 'Relief supplies' },
  fuel:       { id: 'fuel',       label: 'Fuel / hazmat' },
};

// IMD 24-hour rainfall categories (mm/day).
export function imdRainCategory(mm24) {
  if (mm24 >= 204.5) return { id: 'extreme', label: 'Extremely heavy', level: 4 };
  if (mm24 >= 115.6) return { id: 'veryheavy', label: 'Very heavy', level: 3 };
  if (mm24 >= 64.5) return { id: 'heavy', label: 'Heavy', level: 2 };
  if (mm24 >= 15.6) return { id: 'moderate', label: 'Moderate', level: 1 };
  if (mm24 >= 2.5) return { id: 'light', label: 'Light', level: 0 };
  return { id: 'none', label: 'Dry', level: -1 };
}

/**
 * Rainfall-triggering score from hourly rain ending at the moment of passage.
 * Uses the Caine (1980) intensity–duration landslide threshold I = 14.82·D^-0.39 (mm/h)
 * across 1–72 h windows; the worst exceedance ratio drives the score.
 * @param {number[]} hourly rain (mm) — oldest first, last element = the hour of passage
 */
export function rainTrigger(hourly) {
  let maxE = 0, worstD = 0;
  for (const D of [1, 3, 6, 12, 24, 48, 72]) {
    if (hourly.length < D) break;
    let s = 0;
    for (let i = hourly.length - D; i < hourly.length; i++) s += hourly[i] || 0;
    const E = s / D / (14.82 * Math.pow(D, -0.39));
    if (E > maxE) { maxE = E; worstD = D; }
  }
  return { score: clamp((maxE - 0.25) / 1.0), exceedance: maxE, window: worstD };
}

/**
 * Static terrain susceptibility (0–1) from elevation (m), local relief within ±2 km (m)
 * and road grade (%). Valley-floor roads score low; switchback ghat roads score high.
 */
export function terrainSusceptibility(elev, relief, grade) {
  const hill = clamp((relief - 30) / 250);
  const mount = clamp((elev - 100) / 1000);
  const steep = clamp((Math.abs(grade) - 3) / 9);
  return clamp(0.5 * hill + 0.25 * mount + 0.25 * steep);
}

const OFFICIAL_SEVERITY = { Extreme: 1, Severe: 0.7, Moderate: 0.4, Minor: 0.2, Unknown: 0.3 };
// How much an official alert of a given event type matters to a moving vehicle.
export function officialRelevance(event = '') {
  const e = event.toLowerCase();
  if (/landslide|flood|cloud ?burst|very heavy|extremely heavy|cyclone|avalanche/.test(e)) return 1;
  if (/heavy rain|rainfall|rain/.test(e)) return 0.8;
  if (/thunder|lightning|storm|squall|hail/.test(e)) return 0.55;
  if (/fog|visibility/.test(e)) return 0.6;
  if (/snow|cold|frost/.test(e)) return 0.35;
  if (/earthquake/.test(e)) return 0.6;
  return 0.25;
}
export function officialScore(alert) {
  return (OFFICIAL_SEVERITY[alert.severity] ?? 0.3) * officialRelevance(alert.event);
}

export const REPORT_TYPES = {
  blocked:    { id: 'blocked',    label: 'Road blocked',        risk: 1.0, delayMin: 0,  blocks: true, color: '#8e1d1d' },
  landslide:  { id: 'landslide',  label: 'Landslide / debris',  risk: 0.75, delayMin: 40, color: '#b3401f' },
  flood:      { id: 'flood',      label: 'Waterlogging / flood', risk: 0.65, delayMin: 30, color: '#2f6f9f' },
  bridge:     { id: 'bridge',     label: 'Bridge damaged / restricted', risk: 0.7, delayMin: 20, color: '#7a4fa0' },
  accident:   { id: 'accident',   label: 'Accident',            risk: 0.45, delayMin: 25, color: '#c8412c' },
  traffic:    { id: 'traffic',    label: 'Heavy traffic / jam', risk: 0.15, delayMin: 30, color: '#d99a2b' },
  fog:        { id: 'fog',        label: 'Dense fog',           risk: 0.4, delayMin: 10, color: '#6f7d86' },
  roadwork:   { id: 'roadwork',   label: 'Road work',           risk: 0.2, delayMin: 15, color: '#a0783a' },
  clear:      { id: 'clear',      label: 'Road clear',          risk: 0,   delayMin: 0,  color: '#3f8f5a' },
};

/**
 * Combine segment hazard components into one risk value.
 * comps: {landslide, flood, visibility, wind, night, official, crowd, quake}
 */
export function combineRisk(comps) {
  let keep = 1;
  for (const k in comps) keep *= 1 - clamp(comps[k] || 0);
  return 1 - keep;
}

/**
 * Hazard components for one segment.
 * w: {hourly: rain mm (oldest→passage hour), rain24, visibility (m), gust (km/h)}
 * t: {elev, relief, grade, susceptibility?}
 * ctx: {lat, lon, time, official (0–1), crowd (0–1), quake (0–1)}
 */
export function segmentComponents(w, t, ctx) {
  const s = t.susceptibility ?? terrainSusceptibility(t.elev, t.relief, t.grade);
  const rt = rainTrigger(w.hourly || []);
  const lowland = t.elev < 150 && (t.relief ?? 0) < 60 ? 1 : t.elev < 300 ? 0.35 : 0.05;
  const comps = {
    landslide: rt.score * (0.15 + 0.85 * s),
    flood: lowland * clamp(((w.rain24 ?? 0) - 40) / 120),
    visibility: w.visibility == null ? 0 : 0.45 * clamp((1000 - w.visibility) / 900),
    wind: 0.3 * clamp(((w.gust ?? 0) - 50) / 50),
    terrain: 0.12 * s + 0.05 * clamp((Math.abs(t.grade || 0) - 6) / 6),
    night: 0,
    official: ctx.official || 0,
    crowd: ctx.crowd || 0,
    quake: (ctx.quake || 0) * (0.3 + 0.7 * s),
  };
  if (ctx.time && ctx.lat != null) {
    const el = sunElevation(ctx.lat, ctx.lon, ctx.time);
    if (el < -6) comps.night = 0.3 * s;
  }
  return { comps, risk: combineRisk(comps), susceptibility: s, trigger: rt };
}

export const COMPONENT_LABELS = {
  landslide: 'Landslide (rain × terrain)',
  terrain: 'Hill-road exposure',
  flood: 'Flooding',
  visibility: 'Low visibility',
  wind: 'High winds',
  night: 'Night hill driving',
  official: 'Official alerts',
  crowd: 'Driver reports',
  quake: 'Recent earthquake',
};

/** Speed multiplier for a segment (≤ 1). */
export function speedMultiplier(vehicle, w, grade, risk) {
  let m = 1;
  const i = w.intensity ?? 0;
  if (i >= 16) m *= 0.7; else if (i >= 7.6) m *= 0.8; else if (i >= 2.5) m *= 0.9;
  const v = w.visibility;
  if (v != null) { if (v < 200) m *= 0.6; else if (v < 500) m *= 0.8; else if (v < 1000) m *= 0.9; }
  const g = Math.abs(grade || 0);
  if (g > 4) m *= Math.max(0.45, 1 - vehicle.gradeSens * (g - 4) * 0.05);
  if (risk > 0.5) m *= 0.9;
  return m;
}

/** Diesel estimate: rolling consumption + climbing work + idling in delays. */
export function fuelLitres(vehicle, distanceKm, ascentM, delayMin) {
  const rolling = (distanceKm / 100) * vehicle.lPer100;
  // Potential energy for the climb, delivered at ~33 % brake efficiency from 36 MJ/L diesel.
  const climb = (vehicle.gvw * 1000 * 9.81 * Math.max(0, ascentM)) / (0.33 * 36e6);
  const idle = (Math.max(0, delayMin) / 60) * vehicle.idleLph;
  return rolling + climb + idle;
}

export function riskLabel(score) {
  if (score < 25) return { id: 'low', label: 'Low risk' };
  if (score < 45) return { id: 'moderate', label: 'Moderate' };
  if (score < 65) return { id: 'high', label: 'High risk' };
  return { id: 'severe', label: 'Severe' };
}

/** Route-level score (0–100) from per-segment risks weighted by length. */
export function routeScore(segments) {
  const total = segments.reduce((s, x) => s + x.km, 0) || 1;
  const mean = segments.reduce((s, x) => s + x.risk * x.km, 0) / total;
  const sorted = segments.map((x) => x.risk).sort((a, b) => a - b);
  const p90 = sorted[Math.floor(sorted.length * 0.9)] ?? mean;
  const peak = sorted.at(-1) ?? 0;
  return Math.round(100 * clamp(0.5 * mean + 0.35 * p90 + 0.15 * peak));
}

/**
 * Generalised cost (minutes) the router minimises. safety ∈ [0,1]: 0 = fastest, 1 = safest.
 */
export function generalisedCost(etaMin, score, safety, blocked, bridgeViolations) {
  if (blocked) return Infinity;
  const riskWeight = 0.2 + 2.3 * safety;
  return etaMin * (1 + riskWeight * (score / 100) ** 1.3) + bridgeViolations * 600;
}

// ——— Pattern traffic model (used when no live traffic key is configured) ———
// Relative congestion by hour (IST), peaking 09–10 and 17–19.
const HOUR_CURVE = [0.05, 0.03, 0.02, 0.02, 0.05, 0.15, 0.35, 0.6, 0.85, 1.0, 0.9, 0.75, 0.7, 0.7, 0.7, 0.75, 0.85, 1.0, 1.0, 0.85, 0.6, 0.4, 0.25, 0.12];
const DOW = [0.6, 1, 1, 1, 1, 1, 0.85]; // Sun..Sat

export function istParts(date) {
  const ms = date instanceof Date ? date.getTime() : typeof date === 'number' ? date : Date.parse(date);
  const d = new Date(ms + 5.5 * 3600e3);
  return { hour: d.getUTCHours(), minute: d.getUTCMinutes(), dow: d.getUTCDay() };
}

/** Congestion slow-down factor (≥ 1) near towns for a given time. nodes: [{lat,lon,traffic}] */
export function patternCongestion(lon, lat, time, nodes) {
  const { hour, dow } = istParts(time);
  const h = HOUR_CURVE[hour] * DOW[dow];
  let f = 1;
  for (const n of nodes) {
    const dx = (lon - n.lon) * 111.32 * Math.cos((lat * Math.PI) / 180);
    const dy = (lat - n.lat) * 110.57;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < 14) f = Math.max(f, 1 + n.traffic * 0.9 * h * (1 - d / 14));
  }
  return f;
}

export function corridorStatus(riskNow, riskPeak, blocked) {
  if (blocked) return { id: 'disrupted', label: 'Disrupted' };
  const r = Math.max(riskNow, riskPeak * 0.8);
  if (r >= 0.7) return { id: 'severe', label: 'Severe risk' };
  if (r >= 0.48) return { id: 'high', label: 'High risk' };
  if (r >= 0.25) return { id: 'caution', label: 'Caution' };
  return { id: 'open', label: 'Open' };
}

/**
 * Realistic car speed (km/h) for a 1-km stretch in the North East. Routing engines assume
 * ~80 km/h on every national highway; hill sections with hairpins run far slower.
 * sinuosity = path length / straight-line distance over the stretch; relief = elevation range within ±2 km.
 */
export function terrainSpeed(sinuosity, relief, grade, engineKmh = 80) {
  const curv = 60 / (1 + 1.5 * Math.max(0, (sinuosity || 1) - 1));
  const hills = relief > 150 ? Math.max(30, 60 - 0.05 * (relief - 150)) : 60;
  const steep = Math.abs(grade || 0) > 6 ? Math.max(0.7, 1 - 0.03 * (Math.abs(grade) - 6)) : 1;
  return Math.max(10, Math.min(engineKmh, curv, hills) * steep);
}
