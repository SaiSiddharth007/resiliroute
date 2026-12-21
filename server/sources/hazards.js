// Live hazard intelligence for the North East, merged from:
//   • NDMA SACHET — official CAP alerts (IMD / State Disaster Management Authorities), with polygons
//   • NASA EONET — open natural events
//   • GDACS — global disaster alerts (floods, cyclones, earthquakes)
//   • USGS — earthquakes (last 7 days)
//   • ResiliRoute driver mesh — crowd reports published by drivers through /api/mesh (+ hourly archive)
import { fetchJSON, fetchText, cached } from '../http.js';
import { SACHET_STATES } from '../config.js';
import { reportsCached } from '../meshstore.js';
import { NER_BBOX, inBbox, simplify } from '../../shared/geo.js';
import { REPORT_TYPES } from '../../shared/risk.js';

const BBOX = NER_BBOX;
const DATE_RE = /(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{1,2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT/;

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch { out[k] = null; } }
  }));
  return out;
}

const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<(?:cap:)?${name}>([\\s\\S]*?)</(?:cap:)?${name}>`));
  return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : '';
};

async function sachetState(state) {
  const html = await fetchText(`https://sachet.ndma.gov.in/cap_public_website/rss/rss_${state}.xml`, { timeout: 10000 });
  const parts = html.split('identifier=').slice(1);
  const items = [];
  for (const p of parts) {
    const id = p.match(/^(\d+)/)?.[1];
    const date = p.match(DATE_RE)?.[0];
    if (id && date) items.push({ id, published: Date.parse(date), state });
  }
  return items;
}

function parsePolygons(xml) {
  const rings = [];
  for (const m of xml.matchAll(/<polygon>([\s\S]*?)<\/polygon>/g)) {
    const ring = m[1].trim().split(/\s+/).map((pair) => {
      const [lat, lon] = pair.split(',').map(Number);
      return [lon, lat];
    }).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (ring.length >= 4) {
      let s = simplify(ring, 0.004);
      if (s.length > 160) s = simplify(ring, 0.012);
      rings.push(s.map(([x, y]) => [Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4]));
    }
  }
  return rings;
}

export async function sachetAlerts() {
  return cached('sachet', 10 * 60e3, async () => {
    const lists = await pool(SACHET_STATES, 8, sachetState);
    const now = Date.now();
    const seen = new Set();
    const recent = lists.flat().filter(Boolean).filter((x) => now - x.published < 72 * 3600e3 && !seen.has(x.id) && seen.add(x.id));
    const alerts = await pool(recent, 8, async (item) => {
      const xml = await fetchText(`https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=${item.id}`, { timeout: 10000 });
      const expires = Date.parse(tag(xml, 'expires'));
      if (Number.isFinite(expires) && expires < now) return null;
      const lang = tag(xml, 'language');
      let rings = [];
      try {
        const pxml = await fetchText(`https://sachet.ndma.gov.in/cap_public_website/FetchPolygonXMLFile?identifier=${item.id}`, { timeout: 12000 });
        rings = parsePolygons(pxml);
      } catch {}
      return {
        id: `sachet-${item.id}`,
        source: 'NDMA SACHET',
        kind: 'official',
        sender: tag(xml, 'sender'),
        event: tag(xml, 'event'),
        severity: tag(xml, 'severity') || 'Unknown',
        urgency: tag(xml, 'urgency'),
        certainty: tag(xml, 'certainty'),
        headline: tag(xml, 'headline') || tag(xml, 'description'),
        area: tag(xml, 'areaDesc'),
        instruction: tag(xml, 'instruction'),
        language: lang,
        state: item.state,
        effective: Date.parse(tag(xml, 'effective')) || item.published,
        expires: Number.isFinite(expires) ? expires : null,
        published: item.published,
        rings,
        url: `https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=${item.id}`,
      };
    });
    return alerts.filter(Boolean).sort((a, b) => b.published - a.published);
  });
}

export async function eonetEvents() {
  return cached('eonet', 15 * 60e3, async () => {
    const d = await fetchJSON(`https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=45&bbox=${BBOX[0]},${BBOX[3]},${BBOX[2]},${BBOX[1]}`, { timeout: 12000 });
    return (d.events || []).map((e) => {
      const g = e.geometry.at(-1);
      let c = g.type === 'Point' ? g.coordinates : g.coordinates?.[0]?.[0];
      if (c && Math.abs(c[1]) > 60 && Math.abs(c[0]) < 60) c = [c[1], c[0]]; // EONET occasionally swaps axes
      return {
        id: `eonet-${e.id}`, source: 'NASA EONET', kind: 'event',
        event: e.categories?.[0]?.title || 'Event', category: e.categories?.[0]?.id,
        headline: e.title, lon: c?.[0], lat: c?.[1], published: Date.parse(g.date),
        severity: e.categories?.[0]?.id === 'wildfires' ? 'Minor' : 'Moderate',
        url: e.sources?.[0]?.url,
      };
    }).filter((e) => Number.isFinite(e.lat) && inBbox([e.lon, e.lat], BBOX));
  });
}

export async function gdacsEvents() {
  return cached('gdacs', 15 * 60e3, async () => {
    const to = new Date();
    const from = new Date(Date.now() - 14 * 86400e3);
    const fmt = (d) => d.toISOString().slice(0, 10);
    const d = await fetchJSON(`https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?fromdate=${fmt(from)}&todate=${fmt(to)}&alertlevel=Green;Orange;Red`, { timeout: 12000 });
    const sev = { Red: 'Extreme', Orange: 'Severe', Green: 'Moderate' };
    return (d.features || []).map((f) => {
      const p = f.properties;
      const [lon, lat] = f.geometry?.coordinates || [];
      return {
        id: `gdacs-${p.eventtype}-${p.eventid}`, source: 'GDACS', kind: 'event',
        event: { FL: 'Flood', TC: 'Tropical cyclone', EQ: 'Earthquake', DR: 'Drought', VO: 'Volcano', WF: 'Wildfire' }[p.eventtype] || p.eventtype,
        headline: p.name || p.description, lon, lat, published: Date.parse(p.fromdate),
        severity: sev[p.alertlevel] || 'Moderate', url: p.url?.report,
      };
    }).filter((e) => Number.isFinite(e.lat) && inBbox([e.lon, e.lat], [BBOX[0] - 1, BBOX[1] - 1, BBOX[2] + 1, BBOX[3] + 1]));
  });
}

export async function usgsQuakes(days = 7, minMag = 3) {
  return cached(`usgs:${days}:${minMag}`, 10 * 60e3, async () => {
    const start = new Date(Date.now() - days * 86400e3).toISOString().slice(0, 19);
    const d = await fetchJSON(`https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=${start}&minlatitude=${BBOX[1]}&maxlatitude=${BBOX[3]}&minlongitude=${BBOX[0]}&maxlongitude=${BBOX[2]}&minmagnitude=${minMag}&orderby=time`, { timeout: 12000 });
    return (d.features || []).map((f) => ({
      id: `usgs-${f.id}`, source: 'USGS', kind: 'quake', event: 'Earthquake',
      headline: f.properties.title, mag: f.properties.mag, depth: f.geometry.coordinates[2],
      lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], published: f.properties.time,
      severity: f.properties.mag >= 6 ? 'Severe' : f.properties.mag >= 5 ? 'Moderate' : 'Minor',
      url: f.properties.url,
    }));
  });
}

// ——— Driver mesh reports ———

const TTL_H = { blocked: 12, landslide: 24, flood: 12, accident: 4, traffic: 2, fog: 6, roadwork: 72, bridge: 72, clear: 6 };

/** Fold raw mesh messages (reports, confirmations, clearances) into live hazard reports. */
export function foldReports(msgs, now = Date.now()) {
  const reports = new Map();
  const sorted = msgs.slice().sort((a, b) => (a.t || a._t) - (b.t || b._t));
  for (const m of sorted) {
    const t = Math.min(m.t || m._t, now);
    if (m.kind === 'report' && REPORT_TYPES[m.type] && Number.isFinite(m.lat) && Number.isFinite(m.lon) && inBbox([m.lon, m.lat], BBOX)) {
      if (reports.has(m.id)) continue;
      reports.set(m.id, {
        id: m.id, source: 'Driver report', kind: 'crowd', type: m.type, event: REPORT_TYPES[m.type].label,
        lat: m.lat, lon: m.lon, note: String(m.note || '').slice(0, 200), road: String(m.road || '').slice(0, 80),
        published: t, lastSeen: t, devices: new Set([m.by]), cleared: false, clearedBy: new Set(), weightT: m.weightT ?? null,
      });
    } else if ((m.kind === 'confirm' || m.kind === 'clear') && reports.has(m.ref)) {
      const r = reports.get(m.ref);
      if (m.kind === 'confirm') { r.devices.add(m.by); r.lastSeen = Math.max(r.lastSeen, t); r.cleared = false; r.clearedBy.clear(); }
      else { r.clearedBy.add(m.by); if (r.clearedBy.size >= 1 && t >= r.lastSeen) r.cleared = r.clearedBy.size >= Math.min(2, r.devices.size); }
    }
  }
  const out = [];
  for (const r of reports.values()) {
    const ageH = (now - r.lastSeen) / 3600e3;
    const ttl = TTL_H[r.type] ?? 12;
    if (ageH > ttl || r.cleared || r.type === 'clear') continue;
    const confirmations = r.devices.size;
    const confidence = Math.min(1, 0.5 + 0.2 * (confirmations - 1)) * (1 - 0.5 * (ageH / ttl));
    out.push({
      ...r, devices: undefined, clearedBy: undefined, confirmations, clearVotes: r.clearedBy.size,
      confidence: Math.round(confidence * 100) / 100, expires: r.lastSeen + ttl * 3600e3,
      severity: confidence > 0.7 ? 'Severe' : 'Moderate', headline: `${REPORT_TYPES[r.type].label}${r.road ? ` · ${r.road}` : ''}`,
    });
  }
  return out.sort((a, b) => b.lastSeen - a.lastSeen);
}

export async function meshMessages() {
  return reportsCached();
}

export async function crowdReports() {
  return foldReports(await meshMessages());
}

/** Everything, settled — individual source failures never break the feed. */
export async function allHazards() {
  const names = ['official', 'eonet', 'gdacs', 'quakes', 'crowd'];
  const results = await Promise.allSettled([sachetAlerts(), eonetEvents(), gdacsEvents(), usgsQuakes(7, 3), crowdReports()]);
  const status = {};
  const data = {};
  results.forEach((r, i) => {
    status[names[i]] = r.status === 'fulfilled' ? 'ok' : `error: ${r.reason?.message || r.reason}`;
    data[names[i]] = r.status === 'fulfilled' ? r.value : [];
  });
  return { ...data, status, updated: Date.now() };
}
