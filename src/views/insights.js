// Historical intelligence: recorded corridor risk, rainfall history & climatology, earthquakes since
// 2000, past disasters and the hourly snapshot log (risk + traffic) that grows every hour.
import { icon } from '../lib/icons.js';
import { api, loadNetwork } from '../lib/api.js';
import { esc, fmtDate, riskHex, ago, fmtTime } from '../lib/format.js';
import { barChart, lineChart } from '../lib/charts.js';
import { $, $$ } from '../lib/ui.js';

const MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
const MONTHS_LONG = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function rainColor(mm) {
  const t = Math.min(1, mm / 700);
  const a = [236, 242, 238], b = [31, 82, 120];
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
}

export async function mount(root) {
  root.innerHTML = `
  <div class="insights wrap">
    <div class="ins-head">
      <div>
        <div class="eyebrow">Historical intelligence</div>
        <h1 style="margin-top:8px">What history says about<br>the North East's corridors.</h1>
      </div>
      <div class="field" style="min-width:280px"><label>Corridor</label><select class="input" id="i-link"></select></div>
    </div>
    <div class="ins-grid">
      <div class="ins-card full" id="c-heat"><h3>Corridor risk index — daily</h3><div class="cap">Daily peak rain-and-terrain risk for every corridor (landslide trigger × terrain, flooding, hill-road exposure). Backfilled from archived hourly rainfall, then extended every hour by the live collector.</div><div class="body"><div class="empty">Loading history…</div></div></div>
      <div class="ins-card" id="c-rain"><h3>Rainfall — last 12 months</h3><div class="cap" id="c-rain-cap">Daily rainfall at the corridor midpoint (Open-Meteo / ERA5).</div><div class="body"><div class="empty">Loading…</div></div></div>
      <div class="ins-card" id="c-clim"><h3>Monsoon calendar</h3><div class="cap">Mean monthly rainfall 2014–2025 (NASA POWER). Darker = wetter months = higher landslide exposure.</div><div class="body"></div></div>
      <div class="ins-card full" id="c-snap"><h3>Recorded live snapshots</h3><div class="cap">Hourly network-wide snapshots stored in the project's open data log — risk and traffic delay as they were observed.</div><div class="body"><div class="empty">Loading…</div></div></div>
      <div class="ins-card" id="c-quake"><h3>Earthquakes since 2000</h3><div class="cap">Magnitude 4.5+ in and around the region (USGS catalogue). Strong shaking primes slopes for landslides.</div><div class="body"><div class="empty">Loading…</div></div></div>
      <div class="ins-card" id="c-events"><h3>Past disasters</h3><div class="cap">Floods, cyclones and storms affecting the region (GDACS, NASA EONET).</div><div class="body"><div class="empty">Loading…</div></div></div>
    </div>
  </div>`;

  const net = await loadNetwork().catch(() => null);
  if (!net) { $('.insights', root).innerHTML = `<div class="empty">${icon('offline')}History needs a connection the first time.</div>`; return () => {}; }
  const sel = $('#i-link', root);
  const links = net.links.slice().sort((a, b) => a.label.localeCompare(b.label));
  const nodeName = (id) => net.nodes.find((n) => n.id === id)?.name || id;
  sel.innerHTML = links.map((l) => `<option value="${l.id}" ${l.id === 'HFL-SIL' ? 'selected' : ''}>${esc(l.label)} — ${esc(nodeName(l.a))} → ${esc(nodeName(l.b))}</option>`).join('');
  let alive = true;
  let history = null;

  renderClimate(net, sel.value);
  sel.addEventListener('change', () => { loadRain(sel.value); renderClimate(net, sel.value); if (history) renderHeat(history, sel.value); });

  api.insights('history').then((h) => { if (!alive) return; history = h; renderHeat(h, sel.value); renderSnapshots(h); }).catch(() => {
    $('#c-heat .body', root).innerHTML = `<div class="empty">History log unavailable right now.</div>`;
    $('#c-snap .body', root).innerHTML = `<div class="empty">Snapshot log unavailable right now.</div>`;
  });
  loadRain(sel.value);
  api.insights('quakes').then((d) => alive && renderQuakes(d.quakes)).catch(() => ($('#c-quake .body', root).innerHTML = `<div class="empty">USGS unavailable right now.</div>`));
  api.insights('events').then((d) => alive && renderEvents(d.events)).catch(() => ($('#c-events .body', root).innerHTML = `<div class="empty">Event history unavailable right now.</div>`));

  function renderHeat(h, selected) {
    const body = $('#c-heat .body', root);
    const d = h?.daily;
    if (!d) { body.innerHTML = `<div class="empty">The history log is being created — check back after the first hourly run.</div>`; return; }
    const ids = Object.keys(d.links).filter((id) => net.links.some((l) => l.id === id));
    const mean = (id) => d.links[id].risk.reduce((a, b) => a + b, 0) / d.links[id].risk.length;
    ids.sort((a, b) => mean(b) - mean(a));
    const n = d.days.length;
    const label = (id) => net.links.find((l) => l.id === id)?.label || id;
    const top = ids.slice(0, 16);
    if (!top.includes(selected) && d.links[selected]) top.push(selected);
    const regional = d.days.map((_, i) => ids.reduce((s, id) => s + (d.links[id].risk[i] || 0), 0) / ids.length);
    const peakDay = regional.indexOf(Math.max(...regional));
    body.innerHTML = `
      <div class="row-wrap" style="gap:28px;margin-bottom:18px">
        <div><div class="label">Days recorded</div><div class="bigstat">${n}</div><div class="muted" style="font-size:12.5px">${fmtDate(Date.parse(d.days[0]))} – ${fmtDate(Date.parse(d.days.at(-1)))}</div></div>
        <div><div class="label">Riskiest day (region)</div><div class="bigstat">${fmtDate(Date.parse(d.days[peakDay])).replace(/ \d{4}$/, '')}</div><div class="muted" style="font-size:12.5px">mean corridor risk ${Math.round(regional[peakDay])}</div></div>
        <div><div class="label">Most exposed corridor</div><div class="bigstat" style="font-size:24px;margin-top:10px">${esc(label(ids[0]))}</div><div class="muted" style="font-size:12.5px">average risk ${Math.round(mean(ids[0]))}</div></div>
      </div>
      <div class="heat">${top.map((id) => `<div class="r"><span class="lbl" style="${id === selected ? 'font-weight:650;color:var(--ink)' : ''}">${esc(label(id))}</span><div class="cells" style="grid-template-columns:repeat(${n},1fr)">${d.links[id].risk.map((v, i) => `<span style="background:${v < 3 ? 'var(--surface-3)' : riskHex(v)};opacity:${v < 3 ? 1 : 0.35 + Math.min(0.65, v / 60)}" title="${d.days[i]} · risk ${v} · ${d.links[id].rain[i]} mm"></span>`).join('')}</div></div>`).join('')}
        <div class="r"><span></span><div class="row" style="justify-content:space-between;font-family:var(--mono);font-size:10.5px;color:var(--ink-3)"><span>${d.days[0]}</span><span>${d.days[Math.floor(n / 2)]}</span><span>${d.days.at(-1)}</span></div></div>
      </div>
      ${d.links[selected] ? `<div style="margin-top:22px"><div class="label">${esc(label(selected))} — daily peak risk vs rainfall</div>${lineChart([{ values: d.links[selected].rain, color: '#2f6f9f', fill: true }, { values: d.links[selected].risk, color: '#e05d3c', width: 2 }], { labels: d.days.map((x) => x.slice(5)), everyLabel: Math.ceil(n / 8), height: 170, width: 1100 })}<div class="row-wrap muted" style="font-size:12px;gap:16px"><span><span class="risk-dot" style="background:#e05d3c"></span> risk (0–100)</span><span><span class="risk-dot" style="background:#2f6f9f"></span> rain (mm/day)</span></div></div>` : ''}`;
  }

  async function loadRain(id) {
    const body = $('#c-rain .body', root);
    body.innerHTML = `<div class="empty">Loading…</div>`;
    try {
      const d = await api.insights('rain', `&link=${id}`);
      if (!alive || sel.value !== id) return;
      const total = d.rain.reduce((a, b) => a + b, 0);
      const maxI = d.rain.indexOf(Math.max(...d.rain));
      const heavy = d.rain.filter((v) => v >= 64.5).length;
      // monthly totals (last 12 months)
      const months = new Map();
      d.days.forEach((t, i) => months.set(t.slice(0, 7), (months.get(t.slice(0, 7)) || 0) + d.rain[i]));
      const mKeys = [...months.keys()].slice(-12);
      body.innerHTML = `
        <div class="row-wrap" style="gap:26px;margin-bottom:12px">
          <div><div class="label">12-month total</div><div class="bigstat" style="font-size:30px">${Math.round(total).toLocaleString('en-IN')}<span class="muted" style="font-size:14px"> mm</span></div></div>
          <div><div class="label">Wettest day</div><div class="bigstat" style="font-size:30px">${Math.round(d.rain[maxI])}<span class="muted" style="font-size:14px"> mm</span></div><div class="muted" style="font-size:12px">${fmtDate(Date.parse(d.days[maxI]))}</div></div>
          <div><div class="label">IMD "heavy" days</div><div class="bigstat" style="font-size:30px">${heavy}</div><div class="muted" style="font-size:12px">≥ 64.5 mm/day</div></div>
        </div>
        ${barChart(d.rain.slice(-365), { color: '#2f6f9f', labels: d.days.slice(-365).map((t) => (t.slice(8) === '01' ? MONTHS_LONG[+t.slice(5, 7) - 1] : '')), everyLabel: 1, height: 150, width: 560, colorFn: (v) => (v >= 64.5 ? '#d4552b' : '#2f6f9f') })}
        <div class="label" style="margin-top:14px">Monthly totals vs 2014–25 average</div>
        ${barChart(mKeys.map((k) => months.get(k)), { labels: mKeys.map((k) => MONTHS_LONG[+k.slice(5) - 1]), height: 130, width: 560, color: '#3d6b55', colorFn: (v, i) => (d.climate && v > d.climate.monthly[+mKeys[i].slice(5) - 1] * 1.25 ? '#d4552b' : '#3d6b55') })}
        <div class="muted" style="font-size:12px">Orange months were more than 25% wetter than the long-term average.</div>`;
      $('#c-rain-cap', root).textContent = `Daily rainfall at the ${d.label} midpoint (Open-Meteo archive + recent analysis). Orange days are IMD "heavy" (≥ 64.5 mm).`;
    } catch {
      body.innerHTML = `<div class="empty">Rainfall archive unavailable right now.</div>`;
    }
  }

  function renderClimate(net, selected) {
    const body = $('#c-clim .body', root);
    const rows = net.links.filter((l) => l.climate).slice().sort((a, b) => b.climate.annual - a.climate.annual);
    const top = rows.slice(0, 10);
    const s = net.links.find((l) => l.id === selected);
    if (s && !top.includes(s)) top.push(s);
    const best = s?.climate ? s.climate.monthly.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]).slice(0, 4).map(([, i]) => MONTHS_LONG[i]) : [];
    body.innerHTML = `
      <div class="months"><span></span>${MONTHS.map((m) => `<span class="m">${m}</span>`).join('')}
      ${top.map((l) => `<span class="lbl" style="font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;${l.id === selected ? 'font-weight:650' : 'color:var(--ink-2)'}">${esc(l.label)}</span>${l.climate.monthly.map((v) => `<span class="c" style="background:${rainColor(v)};color:${v > 380 ? '#fff' : 'var(--ink-2)'}" title="${v} mm">${v >= 100 ? Math.round(v / 10) * 10 : v}</span>`).join('')}`).join('')}
      </div>
      ${s?.climate ? `<div class="adv info" style="margin-top:16px">${icon('calendar')}<div><strong>${esc(s.label)}</strong>: ${s.climate.annual.toLocaleString('en-IN')} mm a year, ${s.climate.heavyDaysPerYear} IMD-heavy days a year, 1-in-100-day 3-day total ${s.climate.p99_3day} mm. Driest months: ${best.join(', ')}.</div></div>` : ''}`;
  }

  function renderSnapshots(h) {
    const body = $('#c-snap .body', root);
    const r = h?.recent;
    if (!r?.snapshots?.length) { body.innerHTML = `<div class="empty">The hourly collector has not recorded snapshots yet — the first one appears within an hour of deployment.</div>`; return; }
    const snaps = r.snapshots;
    const ids = Object.keys(snaps[0].r);
    const avgRisk = snaps.map((s) => Math.round(ids.reduce((a, id) => a + (s.r[id]?.[0] || 0), 0) / ids.length));
    const caution = snaps.map((s) => ids.filter((id) => (s.r[id]?.[5] || 0) >= 1).length);
    const delay = snaps.map((s) => ids.reduce((a, id) => a + (s.r[id]?.[4] || 0), 0));
    // hour-of-week traffic delay grid (IST)
    const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => []));
    snaps.forEach((s, i) => { const d = new Date(s.t + 5.5 * 3600e3); grid[d.getUTCDay()][d.getUTCHours()].push(delay[i]); });
    const gmax = Math.max(1, ...grid.flat().map((c) => (c.length ? c.reduce((a, b) => a + b, 0) / c.length : 0)));
    const labels = snaps.map((s) => { const d = new Date(s.t + 5.5 * 3600e3); return d.getUTCHours() === 0 ? `${d.getUTCDate()}/${d.getUTCMonth() + 1}` : ''; });
    body.innerHTML = `
      <div class="row-wrap" style="gap:28px;margin-bottom:14px">
        <div><div class="label">Snapshots</div><div class="bigstat">${snaps.length}</div><div class="muted" style="font-size:12.5px">since ${fmtDate(snaps[0].t)} · last ${ago(snaps.at(-1).t)}</div></div>
        <div><div class="label">Network risk now</div><div class="bigstat">${avgRisk.at(-1)}</div><div class="muted" style="font-size:12.5px">mean of ${ids.length} corridors</div></div>
        <div><div class="label">Corridors at caution+</div><div class="bigstat">${caution.at(-1)}</div><div class="muted" style="font-size:12.5px">max ${Math.max(...caution)} in the window</div></div>
      </div>
      <div class="ins-grid" style="gap:24px">
        <div style="grid-column:span 7;min-width:0"><div class="label">Mean corridor risk & corridors at caution (hourly)</div>${lineChart([{ values: avgRisk, color: '#e05d3c', width: 2 }, { values: caution, color: '#3d6b55', fill: true }], { labels, everyLabel: 1, height: 170, width: 640 })}</div>
        <div style="grid-column:span 5;min-width:0"><div class="label">Recorded urban traffic delay by hour of week (IST)</div>
          <div style="display:grid;grid-template-columns:34px repeat(24,1fr);gap:2px;margin-top:10px;font-size:10px;font-family:var(--mono);color:var(--ink-3)">
            <span></span>${Array.from({ length: 24 }, (_, i) => `<span style="text-align:center">${i % 6 === 0 ? i : ''}</span>`).join('')}
            ${grid.map((row, d) => `<span>${DOW[d]}</span>${row.map((c) => { const v = c.length ? c.reduce((a, b) => a + b, 0) / c.length : null; return `<span style="height:16px;border-radius:3px;background:${v == null ? 'var(--surface-2)' : `rgba(224,93,60,${0.12 + 0.88 * (v / gmax)})`}" title="${v == null ? 'no data yet' : Math.round(v) + ' min total'}"></span>`; }).join('')}`).join('')}
          </div>
          <div class="muted" style="font-size:12px;margin-top:8px">Sum of town-approach delays across the network. Source: ${r.summary ? 'live collector' : 'collector'} — TomTom live speeds when a key is configured, otherwise the calibrated pattern model.</div>
        </div>
      </div>`;
  }

  function renderQuakes(q) {
    const body = $('#c-quake .body', root);
    const byYear = new Map();
    for (const e of q) { const y = new Date(e[0]).getUTCFullYear(); byYear.set(y, (byYear.get(y) || 0) + 1); }
    const years = []; for (let y = 2000; y <= new Date().getUTCFullYear(); y++) years.push(y);
    const big = q.slice().sort((a, b) => b[1] - a[1]).slice(0, 5);
    body.innerHTML = `
      <div class="row-wrap" style="gap:26px;margin-bottom:10px"><div><div class="label">Events M4.5+</div><div class="bigstat" style="font-size:30px">${q.length}</div></div><div><div class="label">M6+</div><div class="bigstat" style="font-size:30px">${q.filter((e) => e[1] >= 6).length}</div></div><div><div class="label">Largest</div><div class="bigstat" style="font-size:30px">M${big[0]?.[1] ?? '—'}</div></div></div>
      ${barChart(years.map((y) => byYear.get(y) || 0), { labels: years.map((y) => (y % 5 === 0 ? String(y) : '')), color: '#7a4fa0', height: 140, width: 560 })}
      <div style="margin-top:8px">${big.map((e) => `<div class="list-item"><span class="km">M${e[1]}</span><div style="flex:1"><div class="t">${esc(e[5] || 'Earthquake')}</div><div class="d">${fmtDate(e[0])} · depth ${e[4]} km</div></div></div>`).join('')}</div>`;
  }

  function renderEvents(ev) {
    const body = $('#c-events .body', root);
    const types = ev.reduce((m, e) => ((m[e.type] = (m[e.type] || 0) + 1), m), {});
    body.innerHTML = `
      <div class="row-wrap" style="margin-bottom:10px">${Object.entries(types).map(([t, n]) => `<span class="chip" style="cursor:default">${esc(t)} · ${n}</span>`).join('')}</div>
      <div style="max-height:360px;overflow-y:auto">${ev.slice(0, 60).map((e) => `<div class="list-item"><span class="km">${new Date(e.from).getUTCFullYear()}</span><div style="flex:1"><div class="t">${esc(e.name || e.type)}</div><div class="d">${esc(e.source)} · ${fmtDate(e.from)}${e.level ? ` · ${esc(e.level)} alert` : ''}${e.country ? ` · ${esc(e.country)}` : ''}</div></div></div>`).join('') || '<div class="muted">No events.</div>'}</div>`;
  }

  return () => { alive = false; };
}
