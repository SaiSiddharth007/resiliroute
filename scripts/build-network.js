// Builds the study-zone road network (methodology steps 1–2: data collection, network prep).
//   • Real road geometry, distance and free-flow time per corridor link — OSRM on OpenStreetMap
//   • Elevation profile every 1 km — AWS Open Data terrain tiles (SRTM-based, ~150 m)
//   • Grade, relief and terrain susceptibility per km
//   • Highway bridges along each link — OpenStreetMap via Overpass
//   • 12-year rainfall climatology per link — NASA POWER (MERRA-2 / IMERG)
// Output: public/data/network.json (browser / offline A*), server/data/network.js, server/data/bridges.js
//
// Usage: node scripts/build-network.js [--skip-bridges] [--skip-climate]

import fs from 'node:fs/promises';
import path from 'node:path';
import { NODES, LINK_DEFS, NODE_BY_ID } from '../shared/places.js';
import { cumulativeKm, sampleLine, simplify, nearestOnLine, GridIndex, NER_BBOX, haversineKm } from '../shared/geo.js';
import { terrainSusceptibility, terrainSpeed } from '../shared/risk.js';
import { fetchJSON, fetchWithTimeout } from '../server/http.js';
import { terrainElevations } from '../server/sources/terrain.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = new Set(process.argv.slice(2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r5 = (x) => Math.round(x * 1e5) / 1e5;

const OSRM = ['https://router.project-osrm.org', 'https://routing.openstreetmap.de/routed-car'];

async function osrmRoute(a, b) {
  const coords = `${a.lon},${a.lat};${b.lon},${b.lat}`;
  for (const base of OSRM) {
    try {
      const d = await fetchJSON(`${base}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=true`, { timeout: 30000, retries: 2 });
      if (d.code === 'Ok' && d.routes?.length) return d.routes[0];
    } catch (e) {
      console.warn('  osrm fail', base, e.message);
    }
  }
  throw new Error(`No route ${a.id}→${b.id}`);
}

function dominantRefs(route) {
  const w = new Map();
  for (const leg of route.legs) for (const s of leg.steps) {
    const refs = (s.ref || '').split(';').map((x) => x.trim()).filter(Boolean);
    for (const r of refs) w.set(r, (w.get(r) || 0) + s.distance);
  }
  return [...w.entries()].sort((a, b) => b[1] - a[1]).filter(([, d]) => d > 8000).slice(0, 3).map(([r]) => r.replace(/^NH\s*/i, 'NH ').replace(/^AH\s*/i, 'AH '));
}

async function elevations(points) {
  return (await terrainElevations(points, 10)).map((e) => e ?? 0);
}

async function overpass(query) {
  for (const base of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter']) {
    try {
      const res = await fetchWithTimeout(base, { method: 'POST', body: new URLSearchParams({ data: query }) }, 200000);
      if (!res.ok) throw new Error(`${res.status}`);
      return await res.json();
    } catch (e) {
      console.warn('  overpass fail', base, e.message);
    }
  }
  return null;
}

function parseMaxweight(v) {
  if (!v) return null;
  const m = String(v).match(/([\d.]+)\s*(t|st|lbs|kg)?/i);
  if (!m) return null;
  let n = parseFloat(m[1]);
  const u = (m[2] || 't').toLowerCase();
  if (u === 'kg') n /= 1000; else if (u === 'lbs') n *= 0.000453592; else if (u === 'st') n *= 0.907;
  return Math.round(n * 10) / 10;
}

async function buildBridges() {
  const [w, s, e, n] = [NER_BBOX[1], NER_BBOX[0], NER_BBOX[3], NER_BBOX[2]];
  console.log('Fetching highway bridges from OpenStreetMap…');
  const d = await overpass(`[out:json][timeout:180];way["highway"~"^(motorway|trunk|primary|secondary)$"]["bridge"]["bridge"!="no"](${w},${s},${e},${n});out tags center bb;`);
  let data = d;
  if (!data) {
    try { data = JSON.parse(await fs.readFile(path.join(ROOT, 'scripts/.bridges-overpass.json'), 'utf8')); console.log('  using saved Overpass extract'); }
    catch { return []; }
  }
  const H = { motorway: 'm', trunk: 't', primary: 'p', secondary: 's' };
  const out = [];
  for (const el of data.elements) {
    if (!el.center) continue;
    const t = el.tags || {};
    let len = 0;
    if (el.bounds) {
      const dx = (el.bounds.maxlon - el.bounds.minlon) * 111320 * Math.cos((el.center.lat * Math.PI) / 180);
      const dy = (el.bounds.maxlat - el.bounds.minlat) * 110570;
      len = Math.round(Math.sqrt(dx * dx + dy * dy));
    }
    out.push([r5(el.center.lon), r5(el.center.lat), len, H[t.highway] || 's', parseMaxweight(t.maxweight || t['maxweight:hgv']), t.name || t['bridge:name'] || null, t.ref || null]);
  }
  console.log(`  ${out.length} bridges`);
  return out;
}

async function climatology(points) {
  // NASA POWER daily precipitation (PRECTOTCORR, MERRA-2/IMERG blend) 2014–2025 at each point
  const res = [];
  for (let i = 0; i < points.length; i++) {
    const [lon, lat] = points[i];
    let d, tries = 0;
    for (;;) {
      try {
        d = await fetchJSON(`https://power.larc.nasa.gov/api/temporal/daily/point?parameters=PRECTOTCORR&community=AG&longitude=${lon.toFixed(3)}&latitude=${lat.toFixed(3)}&start=20140101&end=20251231&format=JSON`, { timeout: 90000, retries: 1 });
        break;
      } catch (e) {
        if (++tries > 5) throw e;
        console.warn('  power retry', e.message);
        await sleep(5000 * tries);
      }
    }
    const series = d.properties.parameter.PRECTOTCORR;
    const t = Object.keys(series).sort();
    const p = t.map((k) => (series[k] >= 0 ? series[k] : 0));
    const monthSum = new Array(12).fill(0);
    const years = new Set();
    let heavy = 0;
    const vals = [], three = [];
    for (let k = 0; k < t.length; k++) {
      const v = p[k];
      monthSum[+t[k].slice(4, 6) - 1] += v;
      years.add(t[k].slice(0, 4));
      if (v >= 64.5) heavy++;
      vals.push(v);
      if (k >= 2) three.push(v + p[k - 1] + p[k - 2]);
    }
    vals.sort((a, b) => a - b);
    three.sort((a, b) => a - b);
    const ny = years.size;
    res.push({
      monthly: monthSum.map((m) => Math.round(m / ny)),
      annual: Math.round(monthSum.reduce((a, b) => a + b, 0) / ny),
      heavyDaysPerYear: Math.round((heavy / ny) * 10) / 10,
      p95: Math.round(vals[Math.floor(vals.length * 0.95)] * 10) / 10,
      p99: Math.round(vals[Math.floor(vals.length * 0.99)] * 10) / 10,
      p99_3day: Math.round(three[Math.floor(three.length * 0.99)]),
    });
    if ((i + 1) % 10 === 0) console.log(`  climatology ${i + 1}/${points.length}`);
    await sleep(600);
  }
  return res;
}

async function main() {
  const cachePath = path.join(ROOT, 'scripts/.cache-network.json');
  let cache = {};
  try { cache = JSON.parse(await fs.readFile(cachePath, 'utf8')); } catch {}

  // 1 — road geometry
  const links = [];
  for (const [a, b, label] of LINK_DEFS) {
    const id = `${a}-${b}`;
    let r = cache[id]?.osrm;
    if (!r) {
      console.log(`Routing ${id}…`);
      const route = await osrmRoute(NODE_BY_ID[a], NODE_BY_ID[b]);
      r = { coords: route.geometry.coordinates, distance: route.distance, duration: route.duration, refs: dominantRefs(route) };
      cache[id] = { ...(cache[id] || {}), osrm: r };
      await fs.writeFile(cachePath, JSON.stringify(cache));
      await sleep(1100);
    }
    links.push({ id, a, b, label, ...r });
  }

  // 2 — elevation & terrain
  for (const L of links) {
    if (cache[L.id]?.elev && cache[L.id].elevN === Math.round(L.distance / 1000)) { L.elev = cache[L.id].elev; continue; }
    console.log(`Elevation ${L.id}…`);
    const cum = cumulativeKm(L.coords);
    const samples = sampleLine(L.coords, 1, cum);
    L.elev = (await elevations(samples.map((s) => s.coord))).map((e) => Math.round(e ?? 0));
    cache[L.id] = { ...cache[L.id], elev: L.elev, elevN: Math.round(L.distance / 1000) };
    await fs.writeFile(cachePath, JSON.stringify(cache));
  }

  for (const L of links) {
    const e = L.elev;
    const kmStep = L.distance / 1000 / (e.length - 1);
    const grade = e.map((_, i) => (i === 0 ? 0 : ((e[i] - e[i - 1]) / (kmStep * 1000)) * 100));
    const sus = e.map((v, i) => {
      const lo = Math.max(0, i - 2), hi = Math.min(e.length - 1, i + 2);
      let mn = Infinity, mx = -Infinity;
      for (let k = lo; k <= hi; k++) { mn = Math.min(mn, e[k]); mx = Math.max(mx, e[k]); }
      return terrainSusceptibility(v, mx - mn, grade[i]);
    });
    let asc = 0, desc = 0;
    for (let i = 1; i < e.length; i++) { const d = e[i] - e[i - 1]; if (d > 0) asc += d; else desc -= d; }
    L.terrain = {
      ascent: Math.round(asc), descent: Math.round(desc),
      maxElev: Math.max(...e), minElev: Math.min(...e),
      maxGrade: Math.round(Math.max(...grade.map(Math.abs)) * 10) / 10,
      steepKm: Math.round(grade.filter((g) => Math.abs(g) > 6).length * kmStep),
      susceptibility: Math.round((sus.reduce((a, b) => a + b, 0) / sus.length) * 100) / 100,
      hillKm: Math.round(sus.filter((s) => s > 0.4).length * kmStep),
    };
    // sinuosity per km from full-resolution geometry → realistic speed
    const cumF = cumulativeKm(L.coords);
    const sm = sampleLine(L.coords, kmStep, cumF);
    const engineKmh = (L.distance / L.duration) * 3.6;
    const spd = e.map((v, i) => {
      if (i === 0) return null;
      const chord = haversineKm(sm[i - 1].coord, sm[i].coord);
      const sin = (sm[i].km - sm[i - 1].km) / Math.max(chord, 0.02);
      const lo = Math.max(0, i - 2), hi = Math.min(e.length - 1, i + 2);
      let mn = Infinity, mx = -Infinity;
      for (let k = lo; k <= hi; k++) { mn = Math.min(mn, e[k]); mx = Math.max(mx, e[k]); }
      return terrainSpeed(sin, mx - mn, grade[i], engineKmh);
    }).slice(1);
    L.spd = spd.map((v) => Math.round(v));
    L.realMin = Math.round(spd.reduce((t, v) => t + (kmStep / v) * 60, 0));
    L.sus = sus.map((s) => Math.round(s * 100));
    L.grade = grade.map((g) => Math.round(g * 10) / 10);
  }

  // 3 — bridges
  let bridges = [];
  if (!args.has('--skip-bridges')) {
    if (cache.__bridges?.length) bridges = cache.__bridges;
    else { bridges = await buildBridges(); cache.__bridges = bridges; await fs.writeFile(cachePath, JSON.stringify(cache)); }
  }
  const bidx = new GridIndex(0.05);
  bridges.forEach((b, i) => bidx.insert(b[0], b[1], i));
  for (const L of links) {
    const cum = cumulativeKm(L.coords);
    const near = new Set();
    for (let i = 0; i < L.coords.length; i += 3) for (const j of bidx.near(L.coords[i][0], L.coords[i][1], 0.02)) near.add(j);
    const on = [];
    for (const j of near) {
      const b = bridges[j];
      const r = nearestOnLine([b[0], b[1]], L.coords, cum);
      if (r.km <= 0.04) on.push({ i: j, km: Math.round(r.along * 10) / 10 });
    }
    on.sort((x, y) => x.km - y.km);
    L.bridges = on.map((x) => x.i);
    L.bridgeStats = {
      count: on.length,
      longestM: on.reduce((m, x) => Math.max(m, bridges[x.i][2]), 0),
      rated: on.filter((x) => bridges[x.i][4] != null).length,
      over100m: on.filter((x) => bridges[x.i][2] >= 100).length,
    };
  }

  // 4 — climatology
  if (!args.has('--skip-climate')) {
    const need = links.filter((L) => !cache[L.id]?.climate);
    if (need.length) {
      console.log(`Climatology for ${need.length} links…`);
      const pts = [];
      for (const L of need) {
        const cum = cumulativeKm(L.coords);
        const t = cum.at(-1);
        const { pointAtKm } = await import('../shared/geo.js');
        pts.push(pointAtKm(L.coords, cum, t / 3), pointAtKm(L.coords, cum, (2 * t) / 3));
      }
      const res = await climatology(pts);
      need.forEach((L, k) => {
        const A = res[2 * k], B = res[2 * k + 1];
        cache[L.id].climate = {
          monthly: A.monthly.map((m, i) => Math.round((m + B.monthly[i]) / 2)),
          annual: Math.round((A.annual + B.annual) / 2),
          heavyDaysPerYear: Math.max(A.heavyDaysPerYear, B.heavyDaysPerYear),
          p95: Math.max(A.p95, B.p95), p99: Math.max(A.p99, B.p99), p99_3day: Math.max(A.p99_3day, B.p99_3day),
        };
      });
      await fs.writeFile(cachePath, JSON.stringify(cache));
    }
    for (const L of links) L.climate = cache[L.id].climate;
  }

  // 5 — assemble
  const { pointAtKm } = await import('../shared/geo.js');
  const outLinks = links.map((L) => {
    const cum = cumulativeKm(L.coords);
    const total = cum.at(-1);
    const geom = simplify(L.coords, 0.0004).map(([x, y]) => [r5(x), r5(y)]);
    const wx = [1 / 6, 1 / 2, 5 / 6].map((f) => pointAtKm(L.coords, cum, total * f).map(r5));
    return {
      id: L.id, a: L.a, b: L.b, label: L.label, refs: L.refs,
      km: Math.round(L.distance / 100) / 10,
      min: L.realMin,
      engineMin: Math.round(L.duration / 60),
      anchor: pointAtKm(L.coords, cum, total / 2).map(r5),
      wx,
      terrain: L.terrain,
      bridges: L.bridgeStats,
      climate: L.climate || null,
      elev: L.elev,
      sus: L.sus,
      spd: L.spd,
      geom,
    };
  });
  const network = {
    version: 1,
    generated: new Date().toISOString(),
    sources: ['OpenStreetMap contributors (ODbL) via OSRM & Overpass', 'AWS Open Data terrain tiles (SRTM-based)', 'NASA POWER daily precipitation 2014–2025'],
    nodes: NODES,
    links: outLinks,
  };
  await fs.mkdir(path.join(ROOT, 'public/data'), { recursive: true });
  await fs.mkdir(path.join(ROOT, 'server/data'), { recursive: true });
  await fs.writeFile(path.join(ROOT, 'public/data/network.json'), JSON.stringify(network));
  await fs.writeFile(path.join(ROOT, 'server/data/network.js'), `// Generated by scripts/build-network.js — do not edit.\nexport default ${JSON.stringify(network)};\n`);
  await fs.writeFile(path.join(ROOT, 'server/data/bridges.js'), `// Generated by scripts/build-network.js from OpenStreetMap (ODbL).\n// [lon, lat, lengthM, class(m|t|p|s), maxweightT|null, name|null, ref|null]\nexport default ${JSON.stringify(bridges)};\n`);
  const kmTotal = outLinks.reduce((s, l) => s + l.km, 0);
  console.log(`Done: ${outLinks.length} links, ${Math.round(kmTotal)} km, ${bridges.length} bridges.`);
  for (const l of outLinks) console.log(`  ${l.id.padEnd(8)} ${String(l.km).padStart(6)} km ${String(l.min).padStart(4)} min (engine ${l.engineMin})  ${l.refs.join('/') || '-'}  asc ${l.terrain.ascent}m  sus ${l.terrain.susceptibility}  bridges ${l.bridges.count}  annual ${l.climate?.annual}mm`);
}

main().catch((e) => { console.error(e); process.exit(1); });
