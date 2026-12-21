// Corridor graph + A* pathfinding. Runs on the server (to generate alternative corridors) and in the
// browser (offline routing with the last known link costs — the "on-device A*" from the proposal).
import { haversineKm } from './geo.js';

export class CorridorGraph {
  constructor(network) {
    this.nodes = new Map(network.nodes.map((n) => [n.id, n]));
    this.links = new Map(network.links.map((l) => [l.id, l]));
    this.adj = new Map();
    for (const n of network.nodes) this.adj.set(n.id, []);
    for (const l of network.links) {
      this.adj.get(l.a).push({ to: l.b, link: l, dir: 1 });
      this.adj.get(l.b).push({ to: l.a, link: l, dir: -1 });
    }
  }

  /** Nearest graph nodes to a point: [{node, km}] */
  nearestNodes(p, k = 3, maxKm = 180) {
    return [...this.nodes.values()]
      .map((n) => ({ node: n, km: haversineKm(p, [n.lon, n.lat]) }))
      .filter((x) => x.km <= maxKm)
      .sort((a, b) => a.km - b.km)
      .slice(0, k);
  }

  /**
   * A* from point to point. costFn(link) → minutes (Infinity = closed).
   * Origin/destination connect to their nearest nodes through virtual "local road" edges.
   * Returns { cost, steps:[{link, dir}], start, end, viaNodes } or null.
   */
  route(from, to, costFn, { penalties = new Map() } = {}) {
    const START = '__start', END = '__end';
    const localMin = (km) => ((km * 1.4) / 28) * 60; // detour factor & ~28 km/h on local roads
    // Connect only to genuinely nearby nodes, so a virtual "local road" never short-cuts a real corridor.
    const near = (p) => {
      const list = this.nearestNodes(p, 3);
      const d0 = list[0]?.km ?? 0;
      return list.filter((x) => x.km <= Math.max(12, d0 * 1.6));
    };
    const startEdges = near(from).map((x) => ({ to: x.node.id, local: true, min: localMin(x.km), km: x.km }));
    const endNear = new Map(near(to).map((x) => [x.node.id, x]));
    const directKm = haversineKm(from, to);
    const h = (id) => {
      if (id === END) return 0;
      const n = this.nodes.get(id);
      return (haversineKm([n.lon, n.lat], to) / 85) * 60;
    };
    const g = new Map([[START, 0]]);
    const prev = new Map();
    const open = new MinHeap();
    open.push(START, h(START === START ? startEdges[0]?.to ?? END : START));
    const closed = new Set();
    // Direct local connection when the trip is short and not network-bound.
    if (directKm < 25) {
      g.set(END, localMin(directKm));
      prev.set(END, { from: START, local: true, km: directKm });
    }
    while (open.size) {
      const cur = open.pop();
      if (cur === END) break;
      if (closed.has(cur)) continue;
      closed.add(cur);
      const base = g.get(cur);
      const edges = cur === START ? startEdges : this.adj.get(cur) || [];
      for (const e of edges) {
        let w;
        if (e.local) w = e.min;
        else {
          w = costFn(e.link, e.dir);
          if (!Number.isFinite(w)) continue;
          w *= penalties.get(e.link.id) || 1;
        }
        const nd = base + w;
        if (nd < (g.get(e.to) ?? Infinity)) {
          g.set(e.to, nd);
          prev.set(e.to, { from: cur, edge: e });
          open.push(e.to, nd + h(e.to));
        }
      }
      if (cur !== START && endNear.has(cur)) {
        const x = endNear.get(cur);
        const nd = base + localMin(x.km);
        if (nd < (g.get(END) ?? Infinity)) {
          g.set(END, nd);
          prev.set(END, { from: cur, local: true, km: x.km });
          open.push(END, nd);
        }
      }
    }
    if (!prev.has(END)) return null;
    const steps = [];
    let cur = END;
    let endLocalKm = 0, startLocalKm = 0;
    while (cur !== START) {
      const p = prev.get(cur);
      if (cur === END) endLocalKm = p.km;
      if (p.edge && !p.edge.local) steps.unshift({ link: p.edge.link, dir: p.edge.dir });
      if (p.edge?.local) startLocalKm = p.edge.km;
      cur = p.from;
    }
    const viaNodes = steps.length ? [steps[0].dir === 1 ? steps[0].link.a : steps[0].link.b, ...steps.map((s) => (s.dir === 1 ? s.link.b : s.link.a))] : [];
    return { cost: g.get(END), steps, viaNodes, startLocalKm, endLocalKm };
  }

  /** Up to k meaningfully different corridor paths (penalty method). */
  alternatives(from, to, costFn, k = 3) {
    const out = [];
    const penalties = new Map();
    for (let i = 0; i < k + 2 && out.length < k; i++) {
      const r = this.route(from, to, costFn, { penalties });
      if (!r) break;
      const ids = new Set(r.steps.map((s) => s.link.id));
      const dup = out.some((o) => {
        const oi = new Set(o.steps.map((s) => s.link.id));
        const shared = [...ids].filter((x) => oi.has(x)).reduce((s, id) => s + this.links.get(id).km, 0);
        const total = r.steps.reduce((s, x) => s + x.link.km, 0) || 1;
        return shared / total > 0.7;
      });
      if (!dup) out.push(r);
      for (const id of ids) penalties.set(id, (penalties.get(id) || 1) * 1.8);
    }
    return out;
  }

  /** Stitch link geometries of a path into one line ([lon,lat]). */
  geometry(path, from, to) {
    const line = [from];
    for (const s of path.steps) {
      const g = s.dir === 1 ? s.link.geom : s.link.geom.slice().reverse();
      line.push(...g);
    }
    line.push(to);
    return line;
  }
}

class MinHeap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(v, p) {
    const a = this.a; a.push([p, v]);
    let i = a.length - 1;
    while (i > 0) { const j = (i - 1) >> 1; if (a[j][0] <= a[i][0]) break; [a[i], a[j]] = [a[j], a[i]]; i = j; }
  }
  pop() {
    const a = this.a; const top = a[0]; const last = a.pop();
    if (a.length) {
      a[0] = last; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break; [a[i], a[m]] = [a[m], a[i]]; i = m;
      }
    }
    return top[1];
  }
}
