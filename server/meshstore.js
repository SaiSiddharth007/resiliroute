// Driver mesh store — hazard reports, confirmations, trip heartbeats, SOS and acknowledgements.
//
// Storage: Upstash/Vercel KV Redis (REST) when KV_REST_API_URL + KV_REST_API_TOKEN are configured;
// otherwise in-memory "soft state". In soft-state mode every device re-announces its live items
// (its own reports, current trip heartbeat, unacknowledged SOS) every minute, so state rebuilds
// itself after a cold start — the same idea as routing protocols' periodic advertisements. Driver
// reports are also archived hourly to the public history log and re-seeded from it on cold start.
import { fetchJSON, cached, invalidate } from './http.js';
import { RAW_BASE } from './config.js';
import { NER_BBOX, inBbox } from '../shared/geo.js';
import { REPORT_TYPES } from '../shared/risk.js';

const TTL = { reports: 72 * 3600e3, fleet: 24 * 3600e3 };
const MAX = { reports: 5000, fleet: 5000 };
const KV_URL = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const KV_TOKEN = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
export const storageMode = () => (KV_URL() && KV_TOKEN() ? 'redis' : 'memory');

const str = (v, n) => String(v ?? '').slice(0, n);
const num = (v) => (Number.isFinite(+v) ? +v : null);
const id = (v) => str(v, 40).replace(/[^a-zA-Z0-9_-]/g, '');

/** Validate & normalise one message. Returns null if invalid. */
export function clean(channel, m, now = Date.now()) {
  if (!m || typeof m !== 'object' || m.v !== 1) return null;
  const t = Math.min(now, Math.max(now - TTL[channel], num(m.t) ?? now));
  const by = id(m.by);
  if (!by) return null;
  if (channel === 'reports') {
    if (m.kind === 'report') {
      const lat = num(m.lat), lon = num(m.lon);
      if (!REPORT_TYPES[m.type] || lat == null || lon == null || !inBbox([lon, lat], NER_BBOX)) return null;
      return { v: 1, kind: 'report', id: id(m.id), type: m.type, lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5, note: str(m.note, 200), road: str(m.road, 80), weightT: num(m.weightT), by, t, _id: `r-${id(m.id)}` };
    }
    if (m.kind === 'confirm' || m.kind === 'clear') return { v: 1, kind: m.kind, ref: id(m.ref), by, t, _id: `${m.kind}-${id(m.ref)}-${by}` };
    return null;
  }
  if (channel === 'fleet') {
    if (m.kind === 'heartbeat') {
      const lat = num(m.lat), lon = num(m.lon);
      if (lat == null || lon == null) return null;
      return {
        v: 1, kind: 'heartbeat', tripId: id(m.tripId), lat, lon, speed: num(m.speed) ?? 0, heading: num(m.heading) ?? 0, along: num(m.along), totalKm: num(m.totalKm),
        expectedArrival: num(m.expectedArrival), stoppedMin: num(m.stoppedMin) ?? 0, routeName: str(m.routeName, 80), from: str(m.from, 40), to: str(m.to, 40),
        vehicle: str(m.vehicle, 12), vehicleNo: str(m.vehicleNo, 20), name: str(m.name, 40), ahead: str(m.ahead, 1500), demo: !!m.demo, by, t, _id: `hb-${id(m.tripId)}`,
      };
    }
    if (m.kind === 'end') return { v: 1, kind: 'end', tripId: id(m.tripId), reason: str(m.reason, 20), by, t, _id: `end-${id(m.tripId)}` };
    if (m.kind === 'sos') {
      const lat = num(m.lat), lon = num(m.lon);
      if (lat == null || lon == null) return null;
      return { v: 1, kind: 'sos', id: id(m.id), tripId: id(m.tripId), lat, lon, reason: str(m.reason, 80), name: str(m.name, 40), vehicleNo: str(m.vehicleNo, 20), phone: str(m.phone, 16), routeName: str(m.routeName, 80), speed: num(m.speed), auto: !!m.auto, by, t, _id: `sos-${id(m.id)}` };
    }
    if (m.kind === 'ack') return { v: 1, kind: 'ack', ref: id(m.ref), by, t, _id: `ack-${id(m.ref)}` };
  }
  return null;
}

// ——— in-memory soft state ———
const mem = { reports: new Map(), fleet: new Map() };
let seeded = false;
async function seed() {
  if (seeded) return;
  seeded = true;
  try {
    const d = await fetchJSON(`${RAW_BASE}/history/reports/recent.json`, { timeout: 6000, retries: 0 });
    for (const m of d.messages || []) { const c = clean('reports', m, Date.now()); if (c && !mem.reports.has(c._id)) mem.reports.set(c._id, c); }
  } catch {}
}
function prune(channel, now) {
  const map = mem[channel];
  for (const [k, m] of map) if (now - m.t > TTL[channel]) map.delete(k);
  if (map.size > MAX[channel]) [...map.keys()].slice(0, map.size - MAX[channel]).forEach((k) => map.delete(k));
}

// ——— Redis (Upstash REST) ———
async function redis(commands) {
  const res = await fetch(`${KV_URL()}/pipeline`, { method: 'POST', headers: { Authorization: `Bearer ${KV_TOKEN()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(commands) });
  if (!res.ok) throw new Error(`kv ${res.status}`);
  return res.json();
}

export async function put(channel, messages) {
  const now = Date.now();
  const ok = messages.map((m) => clean(channel, m, now)).filter(Boolean);
  if (!ok.length) return 0;
  invalidate(`mesh:${channel}`);
  invalidate('mesh');
  if (storageMode() === 'redis') {
    const key = `rr:${channel}`;
    const cmds = [];
    for (const m of ok) {
      cmds.push(['HSET', `${key}:items`, m._id, JSON.stringify(m)]);
      cmds.push(['ZADD', `${key}:idx`, String(m.t), m._id]);
    }
    cmds.push(['ZRANGEBYSCORE', `${key}:idx`, '-inf', String(now - TTL[channel])]);
    const out = await redis(cmds);
    const expired = out.at(-1)?.result || [];
    if (expired.length) await redis([['ZREM', `${key}:idx`, ...expired], ['HDEL', `${key}:items`, ...expired]]);
  } else {
    await seed();
    for (const m of ok) {
      const prev = mem[channel].get(m._id);
      if (!prev || prev.t <= m.t) mem[channel].set(m._id, m);
    }
    prune(channel, now);
  }
  return ok.length;
}

export async function list(channel, sinceMs = 0) {
  const now = Date.now();
  const since = Math.max(sinceMs || 0, now - TTL[channel]);
  if (storageMode() === 'redis') {
    const key = `rr:${channel}`;
    const [ids] = await redis([['ZRANGEBYSCORE', `${key}:idx`, String(since), '+inf']]);
    const list = ids.result || [];
    if (!list.length) return [];
    const [vals] = await redis([['HMGET', `${key}:items`, ...list]]);
    return (vals.result || []).filter(Boolean).map((s) => JSON.parse(s));
  }
  await seed();
  prune(channel, now);
  return [...mem[channel].values()].filter((m) => m.t >= since).sort((a, b) => a.t - b.t);
}

/** Cached read for hazard folding (keeps API fast under load). */
export function reportsCached() {
  return cached('mesh:reports', 15e3, () => list('reports', 0));
}
