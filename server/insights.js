// Historical intelligence: recorded corridor history (GitHub data branch), earthquakes since 2000,
// past disaster events, and the last 12 months of rainfall per corridor.
import network from './data/network.js';
import { fetchJSON, fetchFirstJSON, cached } from './http.js';
import { rawUrls } from './config.js';
import { NER_BBOX, inBbox } from '../shared/geo.js';

const B = NER_BBOX;

export async function recordedHistory() {
  return cached('history', 10 * 60e3, async () => {
    const [daily, recent] = await Promise.all([
      fetchFirstJSON(rawUrls('history/daily.json'), { timeout: 10000, retries: 1 }).catch(() => null),
      fetchFirstJSON(rawUrls('history/recent.json'), { timeout: 10000, retries: 1 }).catch(() => null),
    ]);
    return { daily, recent };
  });
}

export async function quakeHistory() {
  return cached('quakehist', 12 * 3600e3, async () => {
    const url = `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=2000-01-01&minlatitude=${B[1]}&maxlatitude=${B[3]}&minlongitude=${B[0]}&maxlongitude=${B[2]}&minmagnitude=4.5&orderby=time`;
    const d = await fetchJSON(url, { timeout: 20000, retries: 1 });
    return d.features.map((f) => [f.properties.time, Math.round(f.properties.mag * 10) / 10, Math.round(f.geometry.coordinates[0] * 1000) / 1000, Math.round(f.geometry.coordinates[1] * 1000) / 1000, Math.round(f.geometry.coordinates[2]), f.properties.place]);
  });
}

export async function eventHistory() {
  return cached('eventhist', 12 * 3600e3, async () => {
    const pad = [B[0] - 1, B[1] - 1, B[2] + 1, B[3] + 1];
    const today = new Date().toISOString().slice(0, 10);
    const gd = await Promise.all(['India', 'Bangladesh', 'Myanmar', 'Bhutan'].map((c) =>
      fetchJSON(`https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?country=${c}&fromdate=2010-01-01&todate=${today}&eventlist=FL;TC;EQ`, { timeout: 20000 }).catch(() => ({ features: [] }))));
    const seen = new Set();
    const events = [];
    for (const d of gd) for (const f of d.features || []) {
      const p = f.properties;
      const [lon, lat] = f.geometry?.coordinates || [];
      const key = `${p.eventtype}-${p.eventid}`;
      if (seen.has(key) || !Number.isFinite(lat) || !inBbox([lon, lat], pad)) continue;
      seen.add(key);
      events.push({ source: 'GDACS', type: { FL: 'Flood', TC: 'Cyclone', EQ: 'Earthquake' }[p.eventtype] || p.eventtype, name: p.name, from: Date.parse(p.fromdate), to: Date.parse(p.todate), level: p.alertlevel, lon, lat, country: p.country });
    }
    const eo = await fetchJSON(`https://eonet.gsfc.nasa.gov/api/v3/events?status=all&start=2010-01-01&category=floods,severeStorms,landslides&bbox=${B[0]},${B[3]},${B[2]},${B[1]}`, { timeout: 20000 }).catch(() => ({ events: [] }));
    for (const e of eo.events || []) {
      const g = e.geometry[0];
      let c = g.type === 'Point' ? g.coordinates : g.coordinates?.[0]?.[0];
      if (!c) continue;
      if (Math.abs(c[1]) > 60 && Math.abs(c[0]) < 60) c = [c[1], c[0]]; // EONET occasionally swaps axes
      if (!inBbox(c, pad)) continue;
      events.push({ source: 'NASA EONET', type: e.categories[0].title, name: e.title, from: Date.parse(g.date), to: e.closed ? Date.parse(e.closed) : null, level: null, lon: c[0], lat: c[1] });
    }
    return events.sort((a, b) => b.from - a.from);
  });
}

export async function rainHistory(linkId) {
  const link = network.links.find((l) => l.id === linkId);
  if (!link) return null;
  return cached(`rainhist:${linkId}`, 6 * 3600e3, async () => {
    const [lon, lat] = link.anchor;
    const end = new Date(Date.now() - 6 * 86400e3).toISOString().slice(0, 10);
    const start = new Date(Date.now() - 371 * 86400e3).toISOString().slice(0, 10);
    const [arc, recent] = await Promise.all([
      fetchJSON(`https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${start}&end_date=${end}&daily=precipitation_sum&timezone=Asia%2FKolkata`, { timeout: 20000, retries: 1 }),
      fetchJSON(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=precipitation_sum&past_days=7&forecast_days=3&timezone=Asia%2FKolkata`, { timeout: 15000 }).catch(() => null),
    ]);
    const days = new Map();
    arc.daily.time.forEach((t, i) => days.set(t, arc.daily.precipitation_sum[i] ?? 0));
    if (recent) recent.daily.time.forEach((t, i) => { if (!days.has(t)) days.set(t, recent.daily.precipitation_sum[i] ?? 0); });
    const series = [...days.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    return { link: linkId, label: link.label, climate: link.climate, days: series.map(([t]) => t), rain: series.map(([, v]) => Math.round(v * 10) / 10), forecastFrom: new Date().toISOString().slice(0, 10) };
  });
}
