// Hourly collector (GitHub Actions). Records a live snapshot of every corridor and archives driver
// reports so history keeps growing. Writes into a checkout of the `data` branch.
// Usage: node scripts/collect.js <data-dir>
import fs from 'node:fs/promises';
import path from 'node:path';
import { computeCorridors } from '../server/corridors.js';
import { allHazards } from '../server/sources/hazards.js';
import { PUBLIC_URL } from '../server/config.js';
import { fetchJSON } from '../server/http.js';
import { put } from '../server/meshstore.js';

const dir = process.argv[2] || 'databranch';
const STATUS_CODE = { open: 0, caution: 1, high: 2, severe: 3, disrupted: 4 };

async function readJson(p, fallback) {
  try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return fallback; }
}

async function main() {
  const now = Date.now();
  await fs.mkdir(path.join(dir, 'history/reports'), { recursive: true });

  // 1 — driver reports: keep a rolling 72 h window + a permanent monthly log
  // driver reports from the live mesh API
  const live = await fetchJSON(`${PUBLIC_URL}/api/mesh?channel=reports&since=${now - 72 * 3600e3}`, { timeout: 20000, retries: 2 }).then((d) => d.messages || []).catch(() => []);
  const recentPath = path.join(dir, 'history/reports/recent.json');
  const prev = await readJson(recentPath, { messages: [] });
  const byId = new Map(prev.messages.map((m) => [m._id, m]));
  const fresh = live.filter((m) => !byId.has(m._id) || byId.get(m._id).t !== m.t);
  for (const m of live) byId.set(m._id, m);
  const kept = [...byId.values()].filter((m) => now - m.t < 72 * 3600e3).sort((a, b) => a.t - b.t);
  await fs.writeFile(recentPath, JSON.stringify({ updated: now, messages: kept }));
  if (fresh.length) {
    const month = new Date(now).toISOString().slice(0, 7);
    await fs.appendFile(path.join(dir, `history/reports/${month}.ndjson`), fresh.map((m) => JSON.stringify(m)).join('\n') + '\n');
  }

  // 2 — corridor snapshot (live driver reports feed the corridor status too)
  if (live.length) await put('reports', live);
  const hz = await allHazards();
  const c = await computeCorridors({ hz, now });
  const snap = { t: now, r: {} };
  for (const l of c.links) snap.r[l.id] = [l.riskNow, l.riskPeak, l.rain24past, l.rain24, l.trafficDelayMin, STATUS_CODE[l.status.id] ?? 0];
  const recent = await readJson(path.join(dir, 'history/recent.json'), { fields: ['riskNow', 'riskPeak24h', 'rainPast24h', 'rainNext24h', 'trafficDelayMin', 'status'], snapshots: [] });
  recent.snapshots.push(snap);
  recent.snapshots = recent.snapshots.filter((s) => now - s.t < 14 * 86400e3);
  recent.updated = now;
  recent.summary = c.summary;
  await fs.writeFile(path.join(dir, 'history/recent.json'), JSON.stringify(recent));
  const month = new Date(now).toISOString().slice(0, 7);
  await fs.appendFile(path.join(dir, `history/snapshots-${month}.ndjson`), JSON.stringify(snap) + '\n');

  // 3 — roll today's maximum into the daily index
  const dailyPath = path.join(dir, 'history/daily.json');
  const daily = await readJson(dailyPath, null);
  if (daily && daily.basis !== 'rain-terrain') {
    // one-time fix: earlier live days used the all-hazard risk; restart today's value on the rain/terrain basis
    const t = new Date(now + 5.5 * 3600e3).toISOString().slice(0, 10);
    const i = daily.days.indexOf(t);
    if (i >= 0) for (const id in daily.links) daily.links[id].risk[i] = 0;
    daily.basis = 'rain-terrain';
  }
  if (daily) {
    const today = new Date(now + 5.5 * 3600e3).toISOString().slice(0, 10);
    let idx = daily.days.indexOf(today);
    if (idx < 0) {
      daily.days.push(today);
      idx = daily.days.length - 1;
      for (const id in daily.links) { daily.links[id].risk.push(0); daily.links[id].rain.push(0); }
    }
    for (const l of c.links) {
      const d = daily.links[l.id] || (daily.links[l.id] = { risk: daily.days.map(() => 0), rain: daily.days.map(() => 0) });
      d.risk[idx] = Math.max(d.risk[idx] || 0, l.rainRisk); // same basis as the rainfall backfill
      d.rain[idx] = Math.max(d.rain[idx] || 0, l.rain24past);
    }
    // keep one year
    while (daily.days.length > 366) { daily.days.shift(); for (const id in daily.links) { daily.links[id].risk.shift(); daily.links[id].rain.shift(); } }
    daily.generated = now;
    await fs.writeFile(dailyPath, JSON.stringify(daily));
  }
  console.log(`snapshot ${new Date(now).toISOString()} — ${c.links.length} corridors, ${hz.official.length} alerts, ${fresh.length} new driver messages`);
}

main().catch((e) => { console.error(e); process.exit(1); });
