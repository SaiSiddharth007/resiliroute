// On-device routing for dead zones: A* over the downloaded corridor graph, priced with the last
// known live risk of every link (cached corridor board + driver reports).
import { CorridorGraph } from '../../shared/network.js';
import { VEHICLES, generalisedCost, riskLabel, fuelLitres } from '../../shared/risk.js';
import { cumulativeKm, haversineKm } from '../../shared/geo.js';
import { loadNetwork } from './api.js';
import { store } from './store.js';

export async function offlinePlan({ from, to, vehicle = 'truck', weightT, safety = 0.6, fuelPrice = 92, departAt }) {
  const net = await loadNetwork();
  const g = new CorridorGraph(net);
  const cached = store.get('cache:corridors', null);
  const status = new Map((cached?.data?.links || []).map((l) => [l.id, l]));
  const v = { ...(VEHICLES[vehicle] || VEHICLES.truck) };
  if (weightT) v.gvw = weightT;
  const risk = (l) => {
    const s = status.get(l.id);
    return s ? Math.max(s.riskNow, s.riskPeak * 0.8) / 100 : l.terrain.susceptibility * 0.3;
  };
  const vehMin = (l) => l.min / v.speedFactor;
  const costFn = (l) => (status.get(l.id)?.blocked ? Infinity : vehMin(l) * (1 + (0.2 + 2.3 * safety) * risk(l) ** 1.3));
  const paths = g.alternatives([from.lon, from.lat], [to.lon, to.lat], costFn, 3);
  if (!paths.length) throw new Error('No offline route on the corridor network between these points.');
  const depart = departAt || Date.now();
  const routes = paths.map((p, i) => {
    const coords = g.geometry(p, [from.lon, from.lat], [to.lon, to.lat]);
    const localKm = (p.startLocalKm + p.endLocalKm) * 1.4;
    const km = p.steps.reduce((s, x) => s + x.link.km, 0) + localKm;
    const eta = p.steps.reduce((s, x) => s + vehMin(x.link), 0) + (localKm / 28) * 60;
    const segs = p.steps.map((x) => ({ km: x.link.km, risk: risk(x.link) }));
    const totalKm = segs.reduce((s, x) => s + x.km, 0) || 1;
    const score = Math.round((100 * segs.reduce((s, x) => s + x.risk * x.km, 0)) / totalKm * 0.7 + 100 * Math.max(0, ...segs.map((x) => x.risk)) * 0.3);
    const ascent = p.steps.reduce((s, x) => s + (x.dir === 1 ? x.link.terrain.ascent : x.link.terrain.descent), 0);
    const litres = fuelLitres(v, km, ascent, 0);
    // pseudo turn-by-turn: one instruction per corridor link
    const steps = [];
    let along = p.startLocalKm * 1.4;
    p.steps.forEach((x) => {
      const startNode = g.nodes.get(x.dir === 1 ? x.link.a : x.link.b);
      const endNode = g.nodes.get(x.dir === 1 ? x.link.b : x.link.a);
      steps.push({ loc: [startNode.lon, startNode.lat], type: 'continue', mod: 'straight', name: `${x.link.refs[0] || x.link.label} towards ${endNode.name}`, ref: x.link.refs[0] || '', dist: Math.round(x.link.km * 1000) });
      along += x.link.km;
    });
    steps.push({ loc: [to.lon, to.lat], type: 'arrive', mod: '', name: to.label || 'Destination', ref: '', dist: 0 });
    const cum = cumulativeKm(coords);
    const riskKm = [];
    const stepKm = 2;
    let li = 0, acc = 0;
    for (let k = 0; k < cum.at(-1); k += stepKm) {
      while (li < p.steps.length - 1 && k > acc + p.steps[li].link.km) { acc += p.steps[li].link.km; li++; }
      riskKm.push(Math.round(100 * (p.steps[li] ? risk(p.steps[li].link) : 0)));
    }
    return {
      id: `o${i + 1}`, offline: true,
      name: `${[...new Set(p.steps.flatMap((x) => x.link.refs.slice(0, 1)))].slice(0, 2).join(' · ') || 'Corridor route'} via ${p.viaNodes.slice(1, -1).map((id) => g.nodes.get(id).name).slice(0, 2).join(', ') || 'direct'}`,
      distanceKm: Math.round(km * 10) / 10, etaMin: Math.round(eta), arrival: depart + eta * 60e3,
      breakdown: { drive: Math.round(eta), weather: 0, traffic: 0, reports: 0 },
      traffic: { provider: 'offline' }, score, risk: riskLabel(score), blocked: false,
      components: {}, terrain: { ascent: Math.round(ascent), descent: 0, maxElev: Math.max(...p.steps.map((x) => x.link.terrain.maxElev)), maxGrade: Math.max(...p.steps.map((x) => x.link.terrain.maxGrade)), steepKm: 0, hillKm: p.steps.reduce((s, x) => s + x.link.terrain.hillKm, 0) },
      bridges: { count: p.steps.reduce((s, x) => s + x.link.bridges.count, 0), rated: 0, violations: [], list: [] },
      fuel: { litres: Math.round(litres), cost: Math.round(litres * fuelPrice), co2kg: Math.round(litres * 2.68), price: fuelPrice },
      hazards: [], checkpoints: [], profile: [],
      riskKm, stepKm, coords, steps,
      advisories: [{ level: 'info', kind: 'offline', text: `Offline estimate from the on-device corridor network${cached ? `, using live risk downloaded ${Math.round((Date.now() - cached.at) / 60000)} min ago` : ''}. Re-plan when you have signal for full weather timing.` }],
      cost: generalisedCost(eta, score, safety, false, 0),
      tags: [],
    };
  });
  const minKm = Math.min(...routes.map((r) => r.distanceKm));
  for (let i = routes.length - 1; i > 0; i--) if (routes[i].distanceKm > minKm * 1.8) routes.splice(i, 1);
  const rec = routes.reduce((a, b) => (b.cost < a.cost ? b : a));
  rec.tags.push('recommended');
  routes.reduce((a, b) => (b.etaMin < a.etaMin ? b : a)).tags.push('fastest');
  routes.reduce((a, b) => (b.score < a.score ? b : a)).tags.push('safest');
  routes.sort((a, b) => (a === rec ? -1 : b === rec ? 1 : a.cost - b.cost));
  return { offline: true, generated: Date.now(), request: { from, to, vehicle: v.id, weightT: v.gvw, departAt: depart, safety, fuelPrice }, trafficProvider: 'offline', routes, advisor: null };
}

export function straightKm(a, b) { return haversineKm([a.lon, a.lat], [b.lon, b.lat]); }
