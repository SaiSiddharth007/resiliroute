// Isomorphic geo helpers — used by the API, the build scripts and the in-browser offline router.
// Coordinates are [lon, lat] (GeoJSON order) unless a function says otherwise.

const R = 6371.0088; // mean Earth radius, km
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

export function haversineKm(a, b) {
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function bearingDeg(a, b) {
  const y = Math.sin(toRad(b[0] - a[0])) * Math.cos(toRad(b[1]));
  const x =
    Math.cos(toRad(a[1])) * Math.sin(toRad(b[1])) -
    Math.sin(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.cos(toRad(b[0] - a[0]));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Cumulative distance (km) for each vertex of a line. */
export function cumulativeKm(coords) {
  const out = new Array(coords.length);
  out[0] = 0;
  for (let i = 1; i < coords.length; i++) out[i] = out[i - 1] + haversineKm(coords[i - 1], coords[i]);
  return out;
}

/** Point at distance d (km) along a line, given its cumulative distances. */
export function pointAtKm(coords, cum, d) {
  if (d <= 0) return coords[0].slice();
  const total = cum[cum.length - 1];
  if (d >= total) return coords[coords.length - 1].slice();
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < d) lo = mid; else hi = mid;
  }
  const seg = cum[hi] - cum[lo] || 1e-9;
  const t = (d - cum[lo]) / seg;
  return [coords[lo][0] + (coords[hi][0] - coords[lo][0]) * t, coords[lo][1] + (coords[hi][1] - coords[lo][1]) * t];
}

/** Evenly spaced samples along a line: [{km, coord}] including both ends. */
export function sampleLine(coords, stepKm, cum = cumulativeKm(coords)) {
  const total = cum[cum.length - 1];
  const n = Math.max(1, Math.round(total / stepKm));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const km = (total * i) / n;
    out.push({ km, coord: pointAtKm(coords, cum, km) });
  }
  return out;
}

// Equirectangular projection around a reference latitude: good enough for distances < ~50 km.
function project(p, lat0) {
  const k = Math.cos(toRad(lat0));
  return [p[0] * 111.32 * k, p[1] * 110.574];
}

/** Distance (km) from point p to segment ab, plus the fraction t along ab. */
export function pointSegmentKm(p, a, b) {
  const lat0 = p[1];
  const P = project(p, lat0), A = project(a, lat0), B = project(b, lat0);
  const dx = B[0] - A[0], dy = B[1] - A[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = A[0] + t * dx - P[0], y = A[1] + t * dy - P[1];
  return { km: Math.sqrt(x * x + y * y), t };
}

/**
 * Nearest position on a line to point p.
 * Returns {km: distance from line, along: km along line, index: segment index}.
 * Pass `cum` to avoid recomputing. Optionally restrict the search window [from, to] (vertex indexes).
 */
export function nearestOnLine(p, coords, cum = cumulativeKm(coords), from = 0, to = coords.length - 1) {
  let best = { km: Infinity, along: 0, index: 0 };
  for (let i = Math.max(0, from); i < Math.min(to, coords.length - 1); i++) {
    const a = coords[i], b = coords[i + 1];
    // cheap reject using bbox distance in degrees (≈ 0.5° ~ 55 km)
    if (best.km < 5) {
      const minLon = Math.min(a[0], b[0]) - 0.05, maxLon = Math.max(a[0], b[0]) + 0.05;
      const minLat = Math.min(a[1], b[1]) - 0.05, maxLat = Math.max(a[1], b[1]) + 0.05;
      if (p[0] < minLon || p[0] > maxLon || p[1] < minLat || p[1] > maxLat) continue;
    }
    const r = pointSegmentKm(p, a, b);
    if (r.km < best.km) best = { km: r.km, along: cum[i] + (cum[i + 1] - cum[i]) * r.t, index: i };
  }
  return best;
}

/** Douglas–Peucker simplification. tolerance in degrees (~0.0005 ≈ 50 m). */
export function simplify(coords, tolerance = 0.0005) {
  if (coords.length < 3) return coords.slice();
  const keep = new Uint8Array(coords.length);
  keep[0] = keep[coords.length - 1] = 1;
  const stack = [[0, coords.length - 1]];
  const tol2 = tolerance * tolerance;
  while (stack.length) {
    const [s, e] = stack.pop();
    let maxD = 0, idx = -1;
    const [ax, ay] = coords[s], [bx, by] = coords[e];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    for (let i = s + 1; i < e; i++) {
      const [px, py] = coords[i];
      let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const qx = ax + t * dx - px, qy = ay + t * dy - py;
      const d = qx * qx + qy * qy;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol2 && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return coords.filter((_, i) => keep[i]);
}

export function bboxOf(coords, pad = 0) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of coords) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return [minX - pad, minY - pad, maxX + pad, maxY + pad];
}

export function inBbox(p, b) {
  return p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
}

/** Ray-casting point-in-polygon. ring: [[lon,lat],...] */
export function pointInRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi || 1e-12) + xi) inside = !inside;
  }
  return inside;
}

/** Decode a Google/OSRM encoded polyline (precision 5 or 6) into [lon,lat] pairs. */
export function decodePolyline(str, precision = 5) {
  let index = 0, lat = 0, lng = 0;
  const coords = [];
  const factor = Math.pow(10, precision);
  while (index < str.length) {
    let b, shift = 0, result = 0;
    do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0; result = 0;
    do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    coords.push([lng / factor, lat / factor]);
  }
  return coords;
}

/** Fraction of sample points of line A that lie within `km` of line B. */
export function overlapRatio(a, b, km = 0.6) {
  const cumB = cumulativeKm(b);
  const samples = sampleLine(a, Math.max(2, cumulativeKm(a).at(-1) / 60));
  let hit = 0;
  for (const s of samples) if (nearestOnLine(s.coord, b, cumB).km <= km) hit++;
  return hit / samples.length;
}

/** Simple uniform-grid spatial index for points. cell in degrees. */
export class GridIndex {
  constructor(cell = 0.05) { this.cell = cell; this.map = new Map(); }
  key(x, y) { return `${Math.floor(x / this.cell)}:${Math.floor(y / this.cell)}`; }
  insert(x, y, item) {
    const k = this.key(x, y);
    let arr = this.map.get(k);
    if (!arr) this.map.set(k, (arr = []));
    arr.push(item);
  }
  /** Items in cells overlapping a square of radius r (degrees) around (x,y). */
  near(x, y, r) {
    const out = [];
    const c = this.cell;
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++)
      for (let j = Math.floor((y - r) / c); j <= Math.floor((y + r) / c); j++) {
        const arr = this.map.get(`${i}:${j}`);
        if (arr) out.push(...arr);
      }
    return out;
  }
}

/** Sun elevation (degrees) at a location/time — used for night-driving risk. */
export function sunElevation(lat, lon, date) {
  const d = date instanceof Date ? date : new Date(date);
  const jd = d.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = toRad((357.528 + 0.9856003 * n) % 360);
  const lambda = toRad(L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g));
  const eps = toRad(23.439 - 0.0000004 * n);
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
  const lst = toRad(((gmst + lon / 15) % 24) * 15);
  const ha = lst - ra;
  const latR = toRad(lat);
  const el = Math.asin(Math.sin(latR) * Math.sin(dec) + Math.cos(latR) * Math.cos(dec) * Math.cos(ha));
  return toDeg(el);
}

export const NER_BBOX = [88.0, 21.9, 97.45, 29.5]; // lon/lat bounds covering NER + Siliguri gateway

/** Encode [lon,lat] pairs as a Google/OSRM polyline (precision 5). */
export function encodePolyline(coords, precision = 5) {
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
