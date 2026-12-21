// Backfills the daily corridor risk index from archived hourly rainfall (Open-Meteo ERA5 archive +
// recent forecast-model analysis). Writes <dir>/history/daily.json.
// Usage: node scripts/backfill.js <data-dir> [days=120]
import fs from 'node:fs/promises';
import path from 'node:path';
import network from '../server/data/network.js';
import { fetchJSON } from '../server/http.js';
import { segmentComponents } from '../shared/risk.js';

const dir = process.argv[2] || 'databranch';
const DAYS = Number(process.argv[3] || 120);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function linkTerrain(l) {
  const sus = l.sus.map((x) => x / 100).sort((a, b) => a - b);
  const elev = l.elev.slice().sort((a, b) => a - b);
  return { susceptibility: sus[Math.floor(sus.length * 0.75)] ?? 0, elev: elev[Math.floor(elev.length / 2)] ?? 0, relief: l.terrain.maxElev - l.terrain.minElev > 300 ? 300 : 60, grade: Math.min(8, l.terrain.maxGrade / 2) };
}

async function hourlyRain(lat, lon, start, end) {
  const arc = await fetchJSON(`https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${start}&end_date=${end}&hourly=precipitation&timezone=Asia%2FKolkata`, { timeout: 60000, retries: 2 });
  const map = new Map();
  arc.hourly.time.forEach((t, i) => map.set(t, arc.hourly.precipitation[i]));
  // fill the archive's ~5-day lag from the forecast API's past days
  const rec = await fetchJSON(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=precipitation&past_days=10&forecast_days=1&timezone=Asia%2FKolkata`, { timeout: 30000, retries: 2 });
  rec.hourly.time.forEach((t, i) => { if (map.get(t) == null) map.set(t, rec.hourly.precipitation[i]); });
  return map;
}

async function main() {
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const startD = new Date(Date.parse(today) - (DAYS + 3) * 86400e3).toISOString().slice(0, 10);
  const endArc = new Date(Date.parse(today) - 2 * 86400e3).toISOString().slice(0, 10);
  const days = [];
  for (let d = Date.parse(today) - DAYS * 86400e3; d < Date.parse(today); d += 86400e3) days.push(new Date(d).toISOString().slice(0, 10));
  const out = { generated: Date.now(), method: 'Daily maximum of the ResiliRoute link-cost risk (rain-triggered landslide × terrain + flooding + hill exposure) from hourly rainfall.', days, links: {} };
  for (const l of network.links) {
    const [lon, lat] = l.anchor;
    let rain;
    for (let k = 0; ; k++) {
      try { rain = await hourlyRain(lat.toFixed(3), lon.toFixed(3), startD, endArc); break; }
      catch (e) { if (k > 3) throw e; console.warn('retry', l.id, e.message); await sleep(20000 * (k + 1)); }
    }
    const hours = [...rain.keys()].sort();
    const vals = hours.map((h) => rain.get(h) ?? 0);
    const terrain = linkTerrain(l);
    const risk = [], mm = [];
    for (const day of days) {
      let dmax = 0, dsum = 0;
      for (let h = 0; h < 24; h++) {
        const key = `${day}T${String(h).padStart(2, '0')}:00`;
        const i = hours.indexOf(key);
        if (i < 0) continue;
        dsum += vals[i];
        if (h % 3) continue;
        const win = vals.slice(Math.max(0, i - 71), i + 1);
        let r24 = 0; for (let k = Math.max(0, i - 23); k <= i; k++) r24 += vals[k];
        const { risk: r } = segmentComponents({ hourly: win, rain24: r24, intensity: vals[i], visibility: null, gust: null }, terrain, {});
        dmax = Math.max(dmax, r);
      }
      risk.push(Math.round(dmax * 100));
      mm.push(Math.round(dsum * 10) / 10);
    }
    out.links[l.id] = { risk, rain: mm };
    console.log(l.id, 'max risk', Math.max(...risk), 'total rain', Math.round(mm.reduce((a, b) => a + b, 0)));
    await sleep(1500);
  }
  await fs.mkdir(path.join(dir, 'history'), { recursive: true });
  await fs.writeFile(path.join(dir, 'history/daily.json'), JSON.stringify(out));
  console.log('wrote', path.join(dir, 'history/daily.json'));
}

main().catch((e) => { console.error(e); process.exit(1); });
