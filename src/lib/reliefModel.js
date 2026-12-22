// What-if maths for the 3D relief: the same risk model the planner uses, fed with one rainfall figure.
import { segmentComponents, combineRisk, routeScore, speedMultiplier, VEHICLES } from '../../shared/risk.js';

/** Per-km risk and truck time for a corridor if `mm` of rain falls evenly over the last 24 hours. */
export function whatIf(link, mm) {
  const n = link.spd.length, stepKm = link.km / n;
  const hourly = [...new Array(48).fill(0), ...new Array(24).fill(mm / 24)];
  const w = { hourly, rain24: mm, intensity: mm / 24, visibility: null, gust: null };
  const truck = VEHICLES.truck;
  const segs = [];
  let minutes = 0;
  for (let i = 0; i < n; i++) {
    const near = link.elev.slice(Math.max(0, i - 1), i + 4);
    const grade = ((link.elev[i + 1] - link.elev[i]) / (stepKm * 1000)) * 100;
    const { comps } = segmentComponents(w, { elev: link.elev[i + 1], relief: Math.max(...near) - Math.min(...near), grade, susceptibility: link.sus[i + 1] / 100 }, {});
    const risk = combineRisk(comps);
    const kmh = Math.min(link.spd[i] * truck.speedFactor, truck.vmax) * speedMultiplier(truck, w, grade, risk);
    minutes += (stepKm / kmh) * 60;
    segs.push({ km: stepKm, risk, kmh });
  }
  return { segs, score: routeScore(segs), minutes, highKm: Math.round(segs.reduce((s, x) => s + (x.risk >= 0.45 ? x.km : 0), 0)) };
}
