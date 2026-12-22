// Live traffic on the map, from TomTom flow tiles: every road coloured by how fast it is moving compared
// with its free-flowing speed, and the driver's own route coloured by the traffic on their side of it.
import { addLayer, setVisible, setData, fc } from './map.js';
import { api } from '../lib/api.js';
import { bearingDeg, pointAtKm, pointSegmentKm } from '../../shared/geo.js';

const SOURCE = 'traffic', LAYER = 'Traffic flow';
const FAST = 0.75, SLOW = 0.35, JAM = 0.15; // share of free-flow speed
const COLOR = { fast: '#2fa65a', slow: '#f39a1f', jam: '#dc3b2f', heavy: '#8d1616', closed: '#1b1b1b', route: '#2f74e8' };
const night = () => document.documentElement.dataset.theme === 'night';
const closedRoad = () => (night() ? '#f3f3f3' : COLOR.closed); // must stand out from the map in both themes
export const isLive = () => api.traffic().then((t) => t.provider === 'tomtom' && !t._offline).catch(() => false);

const level = ['to-number', ['get', 'traffic_level'], 1];
const roadColor = () => ['case', ['to-boolean', ['get', 'road_closure']], closedRoad(), ['step', level, COLOR.heavy, JAM, COLOR.jam, SLOW, COLOR.slow, FAST, COLOR.fast]];
// the two directions of a road are drawn side by side once there is room
const side = (px) => ['case', ['==', ['get', 'traffic_road_coverage'], 'one_side'], ['case', ['to-boolean', ['get', 'left_hand_traffic']], -px, px], 0];

export function installTrafficRoads(map, before) {
  if (map.getSource(SOURCE)) return;
  map.addSource(SOURCE, { type: 'vector', tiles: [`${location.origin}/api/traffic?z={z}&x={x}&y={y}`], minzoom: 5, maxzoom: 14, attribution: 'Traffic © TomTom' });
  const layout = { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['-', 1, level], visibility: 'none' };
  const offset = ['interpolate', ['linear'], ['zoom'], 10, 0, 12, side(1.7), 16, side(5)];
  const width = (add) => ['interpolate', ['linear'], ['zoom'], 6, 2 + add, 10, 3.2 + add, 13, 4 + add, 16, 7 + add];
  addLayer(map, { id: 'traffic-casing', type: 'line', source: SOURCE, 'source-layer': LAYER, layout, paint: { 'line-color': night() ? '#0c1310' : '#ffffff', 'line-width': width(1.6), 'line-offset': offset, 'line-opacity': 0.8 } }, before);
  addLayer(map, { id: 'traffic-roads', type: 'line', source: SOURCE, 'source-layer': LAYER, layout, paint: { 'line-color': roadColor(), 'line-width': width(0), 'line-offset': offset } }, before);
}
export const showTrafficRoads = (map, on) => setVisible(map, ['traffic-casing', 'traffic-roads'], on);

/** Colour for a route line whose features carry a `flow` property. */
export const FLOW_COLOR = ['match', ['get', 'flow'], 'slow', COLOR.slow, 'jam', COLOR.jam, 'heavy', COLOR.heavy, 'closed', COLOR.closed, COLOR.route];
const kind = (v) => (v < 0 ? 'closed' : v < JAM ? 'heavy' : v < SLOW ? 'jam' : v < FAST ? 'slow' : 'clear');

/**
 * Keeps one route line coloured by live traffic. Only the driver's direction counts: a jam on the opposite
 * side of a divided road leaves the route blue. It starts from the jams TomTom reported with the trip, which
 * show at any zoom, and the road tiles then refine whatever is on screen.
 */
export class RouteTraffic {
  constructor(map, sourceId) {
    this.map = map;
    this.sourceId = sourceId;
    this.on = false;
    this.refresh = () => this.on && this.update();
    map.on('idle', this.refresh);
  }

  setRoute(coords, cum, sections = []) {
    const total = cum.at(-1), n = Math.max(2, Math.min(1400, Math.ceil(total / 0.12)));
    this.coords = coords;
    this.cum = cum;
    this.points = Array.from({ length: n }, (_, i) => pointAtKm(coords, cum, (total * (i + 0.5)) / n));
    this.heading = this.points.map((_, i) => bearingDeg(pointAtKm(coords, cum, (total * i) / n), pointAtKm(coords, cum, (total * (i + 1)) / n)));
    this.levels = new Float32Array(n).fill(1);
    for (const s of sections) for (let i = Math.floor((s.fromKm / total) * n); i <= Math.min(n - 1, Math.floor((s.toKm / total) * n)); i++)
      this.levels[i] = Math.min(this.levels[i], s.category === 'ROAD_CLOSURE' ? -1 : [0.5, 0.5, 0.25, 0.1, 0.5][s.magnitude] ?? 0.5);
    this.trip = this.levels.slice();
    this.key = '';
  }

  update() {
    const { map } = this;
    if (!this.points || !map.getSource(SOURCE)) return;
    const mPerPx = (78271.5 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / 2 ** map.getZoom();
    const tol = Math.min(0.9, Math.max(0.035, (mPerPx * 7) / 1000)); // coarse tiles are drawn less exactly
    const close = map.getZoom() >= 10; // zoomed out, the tiles leave out short jams
    const view = map.getBounds(), cell = 0.03, grid = new Map();
    for (const f of map.querySourceFeatures(SOURCE, { sourceLayer: LAYER })) {
      const value = f.properties.road_closure ? -1 : Number(f.properties.traffic_level ?? 1), both = f.properties.traffic_road_coverage === 'full';
      for (const line of f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : f.geometry.type === 'LineString' ? [f.geometry.coordinates] : [])
        for (let i = 1; i < line.length; i++) {
          const a = line[i - 1], b = line[i], seg = { a, b, value, both, h: bearingDeg(a, b) };
          for (let x = Math.floor(Math.min(a[0], b[0]) / cell); x <= Math.floor(Math.max(a[0], b[0]) / cell); x++)
            for (let y = Math.floor(Math.min(a[1], b[1]) / cell); y <= Math.floor(Math.max(a[1], b[1]) / cell); y++) { const k = `${x}:${y}`; (grid.get(k) || grid.set(k, []).get(k)).push(seg); }
        }
    }
    if (grid.size) this.points.forEach((p, i) => {
      if (!view.contains(p)) return;
      let best = tol, v = null;
      const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
      for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (const s of grid.get(`${x}:${y}`) || []) {
        const turn = Math.abs(((s.h - this.heading[i] + 540) % 360) - 180);
        if (turn > 50 && !(s.both && turn > 130)) continue;
        const { km } = pointSegmentKm(p, s.a, s.b);
        if (km < best) { best = km; v = s.value; }
      }
      if (v != null) this.levels[i] = close ? v : Math.min(v, this.trip[i]);
    });
    this.draw();
  }

  draw() {
    const kinds = Array.from(this.levels, kind), key = kinds.join();
    if (key === this.key) return;
    this.key = key;
    const { coords, cum } = this, step = cum.at(-1) / kinds.length, feats = [];
    let v = 1;
    for (let i = 0; i < kinds.length;) {
      let j = i;
      while (j < kinds.length && kinds[j] === kinds[i]) j++;
      const to = j * step, line = [pointAtKm(coords, cum, i * step)];
      while (v < coords.length - 1 && cum[v] <= i * step) v++;
      while (v < coords.length - 1 && cum[v] < to) line.push(coords[v++]);
      line.push(pointAtKm(coords, cum, to));
      feats.push({ type: 'Feature', properties: { flow: kinds[i] }, geometry: { type: 'LineString', coordinates: line } });
      i = j;
    }
    setData(this.map, this.sourceId, fc(feats));
  }

  start() { this.on = true; this.key = ''; this.update(); if (!this.key) this.draw(); }
  stop() { this.on = false; }
}

/** Traffic / Risk switch with its colour key. onChange('traffic' | 'risk'). */
export function mapModeSwitch(map, host, { value, onChange }) {
  const el = document.createElement('div');
  el.className = 'map-mode';
  const KEY = {
    traffic: [[COLOR.fast, 'Fast'], [COLOR.slow, 'Slow'], [COLOR.jam, 'Jam'], [COLOR.heavy, 'Heavy'], [closedRoad(), 'Closed']],
    risk: [['#3d8b57', 'Low'], ['#cf8d22', 'Medium'], ['#d4552b', 'High'], ['#9b1c1c', 'Severe']],
  };
  let live = false, failed = false;
  const note = (bad) => { if (bad !== failed) { failed = bad; paint(); } };
  map.on('error', (e) => { if (e.sourceId === SOURCE) note(true); });
  map.on('data', (e) => { if (failed && e.sourceId === SOURCE && e.tile?.state === 'loaded') note(false); });
  const paint = () => {
    el.innerHTML = `${live ? `<div class="seg" role="group" aria-label="Colour the map by">${[['traffic', 'Live traffic'], ['risk', 'Risk']].map(([k, n]) => `<button type="button" data-m="${k}" class="${k === value ? 'on' : ''}" aria-pressed="${k === value}">${n}</button>`).join('')}</div>` : '<b>Risk</b>'}<div class="key">${KEY[value].map(([c, n]) => `<span><i style="background:${c}"></i>${n}</span>`).join('')}</div>${failed && value === 'traffic' ? '<p>Live traffic is not loading right now</p>' : ''}`;
  };
  el.addEventListener('click', (e) => { const m = e.target.closest('[data-m]')?.dataset.m; if (m && m !== value) { value = m; paint(); onChange(value); } });
  const want = value;
  value = 'risk';
  paint();
  host.appendChild(el);
  onChange(value);
  isLive().then((ok) => { live = ok; if (ok && want === 'traffic') value = 'traffic'; paint(); onChange(value); });
  return { get value() { return value; } };
}
