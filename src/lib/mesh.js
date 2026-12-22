// Driver mesh — hazard reports, trip heartbeats and SOS travel through ResiliRoute's /api/mesh.
// • Store-and-forward: anything sent without signal is queued and flushed when connectivity returns.
// • Soft state: the device re-announces its own live items every minute until they expire, so the
//   network view heals itself even if a server instance restarts.
import { store } from './store.js';

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const LIVE_KEY = 'mesh:live';
const TTL = { report: 24 * 3600e3, confirm: 12 * 3600e3, clear: 12 * 3600e3, heartbeat: 10 * 60e3, end: 3600e3, sos: 24 * 3600e3, ack: 24 * 3600e3 };

async function post(channel, messages) {
  const res = await fetch('/api/mesh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, messages }) });
  if (!res.ok) throw new Error(`mesh ${res.status}`);
  return res.json();
}

function remember(channel, payload) {
  const key = payload.kind === 'heartbeat' ? `hb-${payload.tripId}` : payload.kind === 'confirm' || payload.kind === 'clear' ? `${payload.kind}-${payload.ref}` : `${payload.kind}-${payload.id || payload.ref || payload.tripId}`;
  const live = store.get(LIVE_KEY, []).filter((x) => x.key !== key && x.until > Date.now());
  live.push({ key, channel, payload, until: Date.now() + (TTL[payload.kind] || 3600e3) });
  store.set(LIVE_KEY, live.slice(-60));
}
export function forget(predicate) {
  store.set(LIVE_KEY, store.get(LIVE_KEY, []).filter((x) => !predicate(x.payload)));
}

function enqueue(channel, payload) {
  const box = store.outbox();
  box.push({ channel, payload });
  store.setOutbox(box.slice(-80));
}

export async function flushOutbox() {
  const box = store.outbox();
  if (!box.length || !navigator.onLine) return 0;
  const by = { reports: [], fleet: [] };
  for (const it of box) by[it.channel]?.push(it.payload);
  let sent = 0;
  const left = [];
  for (const ch of Object.keys(by)) {
    if (!by[ch].length) continue;
    try { await post(ch, by[ch]); sent += by[ch].length; } catch { left.push(...by[ch].map((payload) => ({ channel: ch, payload }))); }
  }
  store.setOutbox(left);
  return sent;
}

async function reannounce() {
  if (!navigator.onLine) return;
  const live = store.get(LIVE_KEY, []).filter((x) => x.until > Date.now());
  store.set(LIVE_KEY, live);
  const by = { reports: [], fleet: [] };
  for (const x of live) by[x.channel]?.push(x.payload);
  for (const ch of Object.keys(by)) if (by[ch].length) post(ch, by[ch]).catch(() => {});
}
window.addEventListener('online', () => { flushOutbox(); reannounce(); });
setInterval(reannounce, 60e3);
setTimeout(reannounce, 3000);

async function send(channel, payload) {
  remember(channel, payload);
  if (!navigator.onLine) { enqueue(channel, payload); return { queued: true }; }
  try { await post(channel, [payload]); return { queued: false }; }
  catch { enqueue(channel, payload); return { queued: true }; }
}

export const mesh = {
  async report({ type, lat, lon, note = '', road = '', weightT = null }) {
    const id = uid();
    const payload = { v: 1, kind: 'report', id, type, lat: +lat.toFixed(5), lon: +lon.toFixed(5), note: note.slice(0, 200), road: road.slice(0, 80), weightT, by: store.device, t: Date.now() };
    store.addMyReport(id);
    return { id, ...(await send('reports', payload)) };
  },
  confirm(ref) { return send('reports', { v: 1, kind: 'confirm', ref, by: store.device, t: Date.now() }); },
  clear(ref) { return send('reports', { v: 1, kind: 'clear', ref, by: store.device, t: Date.now() }); },

  heartbeat(trip) { return send('fleet', { v: 1, kind: 'heartbeat', by: store.device, t: Date.now(), ...trip }); },
  tripEnd(tripId, reason = 'arrived') {
    forget((p) => p.kind === 'heartbeat' && p.tripId === tripId);
    return send('fleet', { v: 1, kind: 'end', tripId, reason, by: store.device, t: Date.now() });
  },
  async sos({ lat, lon, tripId, reason, name, vehicleNo, phone, routeName, speed, auto, demo }) {
    const payload = { v: 1, kind: 'sos', id: uid(), tripId, lat, lon, reason, name, vehicleNo, phone, routeName, speed, auto: !!auto, demo: !!demo, by: store.device, t: Date.now() };
    const { queued } = await send('fleet', payload);
    return { ...payload, queued };
  },
  /** Control room only. Throws unless the server accepted it, so an SOS never looks handled when it is not. */
  ack(sosId) { return post('fleet', [{ v: 1, kind: 'ack', ref: sosId, by: store.device, t: Date.now() }]); },

  /** Driver side: wait for the control room to acknowledge one SOS. Returns a stop function. */
  watchAck(sosId, onAck, every = 10000) {
    let stopped = false, timer;
    const tick = async () => {
      try {
        const d = await fetch(`/api/mesh?ack=${encodeURIComponent(sosId)}`).then((r) => r.json());
        if (stopped) return;
        if (d.acknowledged) return onAck(d.acknowledged);
      } catch {}
      if (!stopped) timer = setTimeout(tick, every);
    };
    timer = setTimeout(tick, 3000);
    return () => { stopped = true; clearTimeout(timer); };
  },

  /** Poll a channel for new messages. Returns an unsubscribe function. */
  subscribe(channel, onMsg, { sinceMs = Date.now() - 12 * 3600e3, every = 6000, background = false, onDenied } = {}) {
    let since = sinceMs, stopped = false, timer;
    const seen = new Map();
    const tick = async () => {
      if (stopped) return;
      try {
        if (navigator.onLine && (background || document.visibilityState !== 'hidden')) {
          const res = await fetch(`/api/mesh?channel=${channel}&since=${since}`);
          if (res.status === 401) { stopped = true; return onDenied?.(); }
          const d = await res.json();
          for (const m of d.messages || []) {
            const key = `${m._id}@${m.t}`;
            if (seen.has(key)) continue;
            seen.set(key, 1);
            onMsg(m);
          }
          if (seen.size > 4000) seen.clear();
          since = Math.max(since, (d.now || Date.now()) - 5 * 60e3);
        }
      } catch {}
      timer = setTimeout(tick, every);
    };
    tick();
    return () => { stopped = true; clearTimeout(timer); };
  },
};
