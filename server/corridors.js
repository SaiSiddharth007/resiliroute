// Live corridor board — the "dynamic network update" step. Every NER corridor link gets a live risk,
// a 24-hour peak forecast, rainfall totals, alerts, driver reports and a status.
import network from './data/network.js';
import { cached } from './http.js';
import { allHazards } from './sources/hazards.js';
import { weatherForPoints, weatherAt, rainPast, rainNext } from './sources/weather.js';
import { segmentComponents, corridorStatus, officialScore, REPORT_TYPES, patternCongestion, clamp, imdRainCategory, combineRisk } from '../shared/risk.js';
import { bboxOf, inBbox, pointInRing, nearestOnLine, haversineKm } from '../shared/geo.js';

function linkTerrain(l) {
  const sus = l.sus.map((x) => x / 100).sort((a, b) => a - b);
  const p75 = sus[Math.floor(sus.length * 0.75)] ?? 0;
  const elev = l.elev.slice().sort((a, b) => a - b);
  const medElev = elev[Math.floor(elev.length / 2)] ?? 0;
  return { susceptibility: p75, elev: medElev, relief: l.terrain.maxElev - l.terrain.minElev > 300 ? 300 : 60, grade: Math.min(8, l.terrain.maxGrade / 2) };
}

export async function computeCorridors({ hz: hzIn, now = Date.now() } = {}) {
  const hz = hzIn || (await allHazards());
  const official = (hz.official || []).filter((a) => a.rings?.length).map((a) => ({ ...a, bbox: bboxOf(a.rings.flat()), score: officialScore(a) }));
  const crowd = hz.crowd || [];
  const wx = await weatherForPoints(network.links.flatMap((l) => l.wx));
  const out = [];
  for (const l of network.links) {
    const terrain = linkTerrain(l);
    const lb = l._bbox || (l._bbox = bboxOf(l.geom, 0.01));
    // alerts that touch this link (check a thinned set of vertices)
    const alerts = official.filter((al) => {
      if (al.bbox[0] > lb[2] || al.bbox[2] < lb[0] || al.bbox[1] > lb[3] || al.bbox[3] < lb[1]) return false;
      for (let i = 0; i < l.geom.length; i += 6) if (inBbox(l.geom[i], al.bbox) && al.rings.some((r) => pointInRing(l.geom[i], r))) return true;
      return false;
    });
    const activeAlerts = alerts.filter((a) => now <= (a.expires || a.published + 24 * 3600e3));
    const offScore = activeAlerts.reduce((m, a) => Math.max(m, a.score), 0);
    // driver reports on the link
    const reports = crowd.filter((r) => inBbox([r.lon, r.lat], lb) && nearestOnLine([r.lon, r.lat], l.geom).km < 0.5);
    const crowdScore = reports.reduce((m, r) => Math.max(m, (REPORT_TYPES[r.type]?.risk || 0) * r.confidence), 0);
    const blocked = reports.some((r) => REPORT_TYPES[r.type]?.blocks && r.confidence >= 0.5);
    // weather at the 3 sample points, now and over the next 24 h
    let riskNow = 0, rainRisk = 0, riskPeak = 0, peakAt = now, rain72 = 0, rain24 = 0, rain24past = 0, maxInt = 0, minVis = null;
    let dominant = null;
    for (const p of l.wx) {
      const s = wx.lookup(p[0], p[1]);
      if (!s) continue;
      rain72 = Math.max(rain72, rainPast(s, now, 72));
      rain24past = Math.max(rain24past, rainPast(s, now, 24));
      rain24 = Math.max(rain24, rainNext(s, now, 24));
      for (let h = 0; h <= 24; h += 3) {
        const t = now + h * 3600e3;
        const w = weatherAt(s, t);
        maxInt = Math.max(maxInt, w.intensity);
        if (h <= 12 && w.visibility != null) minVis = minVis == null ? w.visibility : Math.min(minVis, w.visibility);
        const { risk, comps } = segmentComponents(w, terrain, { lat: p[1], lon: p[0], time: t, official: offScore, crowd: crowdScore });
        if (h === 0) rainRisk = Math.max(rainRisk, combineRisk({ landslide: comps.landslide, flood: comps.flood, terrain: comps.terrain }));
        if (h === 0 && risk > riskNow) {
          riskNow = risk;
          dominant = Object.entries(comps).sort((a, b) => b[1] - a[1])[0];
        }
        if (risk > riskPeak) { riskPeak = risk; peakAt = t; }
      }
    }
    const A = network.nodes.find((n) => n.id === l.a), B = network.nodes.find((n) => n.id === l.b);
    const trafficDelay = Math.round(((patternCongestion(A.lon, A.lat, now, [A]) - 1) + (patternCongestion(B.lon, B.lat, now, [B]) - 1)) * 18);
    const status = corridorStatus(riskNow, riskPeak, blocked);
    out.push({
      id: l.id, a: l.a, b: l.b, label: l.label, refs: l.refs, km: l.km, min: l.min,
      riskNow: Math.round(riskNow * 100), rainRisk: Math.round(rainRisk * 100), riskPeak: Math.round(riskPeak * 100), peakAt,
      rain72: Math.round(rain72), rain24: Math.round(rain24), rain24past: Math.round(rain24past), maxIntensity: Math.round(maxInt * 10) / 10, minVis,
      rainCategory: imdRainCategory(rain24).label,
      alerts: activeAlerts.map((a) => ({ id: a.id, event: a.event, severity: a.severity })),
      reports: reports.map((r) => ({ id: r.id, type: r.type, confidence: r.confidence })),
      blocked, trafficDelayMin: trafficDelay,
      dominant: dominant && dominant[1] > 0.02 ? dominant[0] : null,
      status,
    });
  }
  const counts = out.reduce((m, x) => ((m[x.status.id] = (m[x.status.id] || 0) + 1), m), {});
  const wettest = out.slice().sort((a, b) => b.rain24 - a.rain24)[0];
  return {
    updated: now,
    summary: {
      corridors: out.length, km: Math.round(out.reduce((s, x) => s + x.km, 0)), counts,
      officialAlerts: (hz.official || []).length, driverReports: crowd.length,
      quakes: (hz.quakes || []).length, wettest: wettest ? { id: wettest.id, label: wettest.label, rain24: wettest.rain24 } : null,
      maxRisk: Math.max(...out.map((x) => x.riskPeak)),
    },
    links: out,
  };
}

export function corridorsCached() {
  return cached('corridors', 10 * 60e3, () => computeCorridors());
}
