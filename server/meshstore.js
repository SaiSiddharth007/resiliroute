// Driver mesh store — hazard reports, confirmations, trip heartbeats, SOS and acknowledgements.
//
// Storage: Upstash / Vercel KV Redis (REST) when KV_REST_API_URL + KV_REST_API_TOKEN are configured.
// Memory is a write-through copy: polls are answered from it, and Redis is only asked for a small
// version counter every few seconds, so a control-room screen left open stays inside the free plan's
// monthly command budget. If Redis is unreachable or over quota, messages are still accepted and
// served from memory, and the devices' one-minute re-announcements write them to Redis once it is back.
//
// Without Redis the same memory copy runs as "soft state": devices re-announce their live items every
// minute, and driver reports are re-seeded from the hourly public archive after a cold start.
//
// Live windows: reports 72 h, trips/SOS 24 h. SOS and acknowledgements are additionally kept in a
// permanent Redis log (rr:sos-log) that no public endpoint exposes.
import { fetchFirstJSON, cached, invalidate } from './http.js';
import { rawUrls } from './config.js';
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
      return { v: 1, kind: 'sos', id: id(m.id), tripId: id(m.tripId), lat, lon, reason: str(m.reason, 80), name: str(m.name, 40), vehicleNo: str(m.vehicleNo, 20), phone: str(m.phone, 16), routeName: str(m.routeName, 80), speed: num(m.speed), auto: !!m.auto, demo: !!m.demo, by, t, _id: `sos-${id(m.id)}` };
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
    const d = await fetchFirstJSON(rawUrls('history/reports/recent.json'), { timeout: 6000, retries: 0 });
    for (const m of d.messages || []) { const c = clean('reports', m, Date.now()); if (c && !mem.reports.has(c._id)) mem.reports.set(c._id, c); }
  } catch {}
}
function prune(channel, now) {
  const map = mem[channel];
  for (const [k, m] of map) if (now - m.t > TTL[channel]) { map.delete(k); saved[channel].delete(k); }
  if (map.size > MAX[channel]) [...map.keys()].slice(0, map.size - MAX[channel]).forEach((k) => map.delete(k));
}

// ——— Redis (Upstash REST) ———
const SYNC_MS = { reports: 30e3, fleet: 12e3 };
const sync = { reports: { at: 0, version: null, busy: null }, fleet: { at: 0, version: null, busy: null } };
const saved = { reports: new Map(), fleet: new Map() }; // _id → t known to be in Redis
let lastError = null;

export { redis as kv };
async function redis(commands) {
  const res = await fetch(`${KV_URL()}/pipeline`, {
    method: 'POST', headers: { Authorization: `Bearer ${KV_TOKEN()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands), signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`redis ${res.status}`);
  const out = await res.json();
  const bad = out.find((r) => r.error);
  if (bad) throw new Error(`redis: ${bad.error}`);
  lastError = null;
  return out.map((r) => r.result);
}

/** Pull changes other instances made. One GET per interval; the full read only when something changed. */
async function pull(channel) {
  const st = sync[channel];
  if (Date.now() - st.at < SYNC_MS[channel]) return;
  st.busy ||= (async () => {
    try {
      const [version] = await redis([['GET', `rr:${channel}:v`]]);
      if (st.version === null || version !== st.version) {
        const [flat] = await redis([['HGETALL', `rr:${channel}`]]);
        const now = Date.now(), expired = [];
        for (let i = 0; i < (flat?.length || 0); i += 2) {
          let m;
          try { m = JSON.parse(flat[i + 1]); } catch { expired.push(flat[i]); continue; }
          if (now - m.t > TTL[channel]) { expired.push(flat[i]); saved[channel].delete(flat[i]); continue; }
          saved[channel].set(m._id, m.t);
          const cur = mem[channel].get(m._id);
          if (!cur || cur.t < m.t) mem[channel].set(m._id, m);
        }
        if (expired.length) await redis([['HDEL', `rr:${channel}`, ...expired]]);
        st.version = version;
      }
    } catch (e) {
      lastError = e.message;
      console.error('mesh pull', channel, e.message);
    } finally {
      st.at = Date.now();
      st.busy = null;
    }
  })();
  await st.busy;
}

async function push(channel, messages) {
  const items = messages.flatMap((m) => [m._id, JSON.stringify(m)]);
  const cmds = [['HSET', `rr:${channel}`, ...items], ['INCR', `rr:${channel}:v`]];
  const log = messages.filter((m) => m.kind === 'sos' || m.kind === 'ack').flatMap((m) => [m._id, JSON.stringify(m)]);
  if (log.length) cmds.push(['HSET', 'rr:sos-log', ...log]);
  try {
    await redis(cmds);
    for (const m of messages) saved[channel].set(m._id, m.t);
  } catch (e) {
    lastError = e.message; // kept in memory; the next re-announcement retries the write
    console.error('mesh push', channel, e.message);
  }
}

const ready = (channel) => (storageMode() === 'redis' ? pull(channel) : seed());

/** Storage state for /api/health: 'redis', 'memory', or 'redis-unavailable' while running on the fallback. */
export const storageStatus = () => (storageMode() === 'redis' && lastError ? 'redis-unavailable' : storageMode());

export async function put(channel, messages) {
  const now = Date.now();
  const ok = messages.map((m) => clean(channel, m, now)).filter(Boolean);
  if (!ok.length) return 0;
  await ready(channel);
  const changed = [];
  for (const m of ok) {
    const prev = mem[channel].get(m._id);
    if (prev && prev.t > m.t) continue;
    // rx = when the server first received this version. Readers filter on it, so a message queued
    // offline for hours still reaches screens that were already open when it finally arrived.
    const next = prev && prev.t === m.t ? prev : { ...m, rx: now };
    if (next !== prev) mem[channel].set(m._id, next);
    if (storageMode() === 'redis' && saved[channel].get(m._id) !== next.t) changed.push(next);
  }
  prune(channel, now);
  invalidate(`mesh:${channel}`);
  if (changed.length) await push(channel, changed);
  return ok.length;
}

export async function list(channel, sinceMs = 0) {
  await ready(channel);
  prune(channel, Date.now());
  return [...mem[channel].values()].filter((m) => (m.rx || m.t) >= (sinceMs || 0)).sort((a, b) => a.t - b.t);
}

/** Cached read for hazard folding (keeps API fast under load). */
export function reportsCached() {
  return cached('mesh:reports', 15e3, () => list('reports', 0));
}
