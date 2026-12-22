// Live operations — control-room view: corridor board, live hazard feed, vehicles on trips,
// SOS alerts with search windows, and push-alert subscription for responders.
import { icon, REPORT_ICON } from '../lib/icons.js';
import { api, loadNetwork } from '../lib/api.js';
import { mesh } from '../lib/mesh.js';
import { control } from '../lib/control.js';
import { esc, ago, fmtTime, fmtDur, riskHex, fmtKm } from '../lib/format.js';
import { toast, $, $$, modal } from '../lib/ui.js';
import { createMap, addRecentre, installCorridors, corridorFeatures, setData, fc, addLayer, installAlerts, alertFeatures, installQuakes, Marker, Popup, setVisible, installRadar } from '../map/map.js';
import { HazardLayer } from '../map/markers.js';
import { installTrafficRoads, showTrafficRoads, mapModeSwitch } from '../map/traffic.js';
import { NER_BOUNDS } from '../lib/config.js';
import { REPORT_TYPES, VEHICLES } from '../../shared/risk.js';
import { decodePolyline } from '../../shared/geo.js';

const SEV_COLOR = { Extreme: '#9b1c1c', Severe: '#d4552b', Moderate: '#cf8d22', Minor: '#6f7d86', Unknown: '#6f7d86' };

/** PIN screen first; the control room mounts only once the server confirms a session. */
export async function mount(root) {
  let cleanup = null, gone = false;
  const open = () => { cleanup = mountRoom(root, (note = 'Your session has ended. Enter the PIN to keep receiving SOS alerts.') => gate(note)); };
  const gate = async (note = '') => {
    cleanup?.();
    cleanup = null;
    root.innerHTML = '';
    let st = null;
    try { st = await control.status(); } catch {}
    if (gone) return;
    if (st?.signedIn) return open();
    const locked = st && !st.configured;
    root.innerHTML = `<div class="gate"><form class="gate-card" id="gform">
      <div class="gate-ico">${icon('shield', 'icon-lg')}</div>
      <h1>Control room</h1>
      <p>${esc(locked ? 'No PIN has been set yet, so the control room is locked. SOS alerts are still being received and saved.' : note || 'Live vehicles and SOS alerts include drivers\u2019 names, phone numbers and locations. Enter the PIN to continue.')}</p>
      ${locked ? '' : `<div class="field"><label for="gpin">Control-room PIN</label><input class="input" id="gpin" type="password" autocomplete="current-password" maxlength="64" required></div>
      <div class="gate-err" id="gerr" role="alert"></div>
      <button class="btn btn-primary btn-lg" type="submit">Unlock</button>`}
      <a href="/plan" data-link>Drivers: plan a route, no PIN needed</a>
    </form></div>`;
    const input = $('#gpin', root), err = $('#gerr', root);
    input?.focus();
    $('#gform', root).addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!input) return;
      const btn = $('button', root);
      btn.disabled = true;
      err.textContent = '';
      try { await control.signIn(input.value); if (!gone) open(); }
      catch (ex) { err.textContent = ex.message; btn.disabled = false; input.select(); }
    });
  };
  await gate();
  return () => { gone = true; cleanup?.(); };
}

function mountRoom(root, onDenied) {
  root.innerHTML = `
  <div class="ops-shell">
    <div class="map-stage" style="position:relative">
      <div class="map" id="omap"></div>
      <div class="map-tools">
        <button class="tool" id="o-radar" title="Rain radar">${icon('radar')}</button>
        <button class="tool on" id="o-quakes" title="Earthquakes (7 days)">${icon('activity')}</button>
      </div>
      <div id="o-banner"></div>
    </div>
    <aside class="ops-side">
      <div class="panel-section" style="padding-bottom:14px">
        <div class="row" style="justify-content:space-between">
          <div><div class="eyebrow">Control room</div><h3 style="font-size:20px;margin-top:4px">Live operations</h3></div>
          <div class="row"><span class="badge badge-low" id="o-upd">${icon('radio', 'icon-sm')} Connecting</span><button class="btn btn-sm" id="o-lock">Lock</button></div>
        </div>
      </div>
      <div class="tiles">
        <div class="tile alert" id="t-sos"><div class="v">0</div><div class="l">Open SOS</div></div>
        <div class="tile"><div class="v" id="t-trips">0</div><div class="l">Vehicles on trips</div></div>
        <div class="tile"><div class="v" id="t-over">0</div><div class="l">Stopped / overdue</div></div>
        <div class="tile"><div class="v" id="t-alerts">—</div><div class="l">Official alerts</div></div>
        <div class="tile"><div class="v" id="t-reports">—</div><div class="l">Driver reports</div></div>
        <div class="tile"><div class="v" id="t-risk">—</div><div class="l">Corridors at risk</div></div>
      </div>
      <div class="tabs" id="otabs">
        <button data-t="feed" class="on">Live feed</button>
        <button data-t="corridors">Corridors</button>
        <button data-t="fleet">Vehicles</button>
        <button data-t="alerts">Alerts setup</button>
      </div>
      <div id="obody"></div>
    </aside>
  </div>`;

  const map = createMap($('#omap', root), { padding: 30 });
  const recentre = addRecentre(map, $('.map-stage', root), () => map.fitBounds(NER_BOUNDS, { padding: 30, bearing: 0, pitch: 0, duration: 700 }));
  const hzLayer = new HazardLayer(map, { onChange: () => loadHazards(true) });
  const S = { tab: 'feed', status: null, hz: null, net: null, trips: new Map(), sos: new Map(), acks: new Set(), sort: 'risk', sound: true };
  let audio;
  function beep() {
    try {
      audio ||= new (window.AudioContext || window.webkitAudioContext)();
      for (let i = 0; i < 3; i++) {
        const o = audio.createOscillator(), g = audio.createGain();
        o.frequency.value = 880; o.connect(g); g.connect(audio.destination);
        const t0 = audio.currentTime + i * 0.35;
        g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.3, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.25);
        o.start(t0); o.stop(t0 + 0.3);
      }
    } catch {}
  }
  let alive = true;
  const vehMarkers = new Map();

  map.ready.then(() => {
    installAlerts(map);
    installCorridors(map);
    installQuakes(map);
    installTrafficRoads(map, 'corridors-casing');
    mapModeSwitch(map, $('.map-stage', root), { value: 'risk', onChange: (m) => { showTrafficRoads(map, m === 'traffic'); if (m === 'traffic' && map.getZoom() < 6) map.easeTo({ zoom: 6.4 }); /* no traffic data is published further out */ setVisible(map, ['corridors', 'corridors-casing'], m === 'risk'); } });
    setData(map, 'search', fc());
    addLayer(map, { id: 'search-fill', type: 'line', source: 'search', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#9b1c1c', 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 10, 12, 60], 'line-opacity': 0.18 } });
    addLayer(map, { id: 'search-line', type: 'line', source: 'search', paint: { 'line-color': '#9b1c1c', 'line-width': 2, 'line-dasharray': [2, 2] } });
    map.on('click', 'corridors', (e) => corridorPopup(e.features[0].properties.id, e.lngLat));
    map.on('mouseenter', 'corridors', () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', 'corridors', () => (map.getCanvas().style.cursor = ''));
    map.on('click', 'alerts-fill', (e) => {
      if (map.queryRenderedFeatures(e.point, { layers: ['corridors'] }).length) return;
      const p = e.features[0].properties;
      new Popup().setLngLat(e.lngLat).setHTML(`<div class="pop"><div class="k">${esc(p.sender || 'Official')} · ${esc(p.severity)}</div><div class="t">${esc(p.event)}</div><div class="d">${esc(p.headline)}</div></div>`).addTo(map);
    });
  });

  async function loadStatus() {
    const [net, status] = await Promise.all([loadNetwork().catch(() => S.net), api.corridors().catch(() => S.status)]);
    if (!alive) return;
    S.net = net; S.status = status;
    await map.ready;
    if (net) setData(map, 'corridors', corridorFeatures(net, status));
    paintTiles();
    if (S.tab === 'corridors') renderBody();
  }
  async function loadHazards(fresh = false) {
    const hz = await api.hazards(fresh).catch(() => S.hz);
    if (!alive || !hz) return;
    S.hz = hz;
    await map.ready;
    setData(map, 'alerts', alertFeatures(hz.official));
    setData(map, 'quakes', fc(hz.quakes.map((q) => ({ type: 'Feature', properties: { mag: q.mag, title: q.headline }, geometry: { type: 'Point', coordinates: [q.lon, q.lat] } }))));
    hzLayer.set(hz);
    $('#o-upd', root).innerHTML = `${icon('radio', 'icon-sm')} ${hz._offline ? 'Offline copy' : 'Live'} · ${fmtTime(hz.updated)}`;
    paintTiles();
    if (S.tab === 'feed') renderBody();
  }

  // ——— fleet: heartbeats, SOS, acks over the mesh ———
  function onFleet(m) {
    if (m.kind === 'heartbeat') {
      const prev = S.trips.get(m.tripId);
      if (!prev || prev.t <= m.t) S.trips.set(m.tripId, { ...m, ended: prev?.ended });
    } else if (m.kind === 'end') {
      const t = S.trips.get(m.tripId);
      if (t) t.ended = m.reason || 'ended';
      else S.trips.set(m.tripId, { tripId: m.tripId, ended: m.reason, t: m.t });
    } else if (m.kind === 'sos') {
      if (!S.sos.has(m.id)) {
        S.sos.set(m.id, m);
        if (Date.now() - (m.rx || m.t) < 10 * 60e3 && alive) {
          toast(`${m.demo ? 'Demo SOS' : 'SOS'} — ${m.vehicleNo || m.name || 'driver'}: ${m.reason}`, { type: 'err', ms: 10000 });
          try { navigator.vibrate?.([300, 150, 300]); } catch {}
          if (S.sound) beep();
          try { if (Notification.permission === 'granted') new Notification(m.demo ? 'ResiliRoute demo SOS' : 'ResiliRoute SOS', { body: `${m.vehicleNo || m.name || 'Driver'}: ${m.reason}`, tag: m.id, requireInteraction: true }); } catch {}
        }
      }
    } else if (m.kind === 'ack') S.acks.add(m.ref);
    scheduleFleet();
  }
  let fleetPending = false;
  function scheduleFleet() {
    if (fleetPending) return;
    fleetPending = true;
    requestAnimationFrame(() => { fleetPending = false; paintFleet(); });
  }
  const unsub = mesh.subscribe('fleet', onFleet, { every: 5000, background: true, onDenied });
  $('#o-lock', root).addEventListener('click', async () => { try { await control.signOut(); onDenied(''); } catch { toast('Could not lock. Check your connection and try again.', { type: 'err' }); } });

  function tripState(t) {
    if (t.ended) return 'ended';
    const age = (Date.now() - t.t) / 60e3;
    if (age > 360) return 'stale';
    if ([...S.sos.values()].some((s) => s.tripId === t.tripId && !S.acks.has(s.id))) return 'sos';
    if (t.stoppedMin >= 20 || age > 20 || (t.expectedArrival && Date.now() > t.expectedArrival + 60 * 60e3)) return 'overdue';
    return 'moving';
  }

  function paintFleet() {
    const active = [...S.trips.values()].filter((t) => t.lat != null && !['ended', 'stale'].includes(tripState(t)));
    const openSos = [...S.sos.values()].filter((s) => !S.acks.has(s.id) && Date.now() - s.t < 24 * 3600e3);
    $('#t-trips', root).textContent = active.length;
    $('#t-over', root).textContent = active.filter((t) => tripState(t) === 'overdue').length;
    $('#t-sos .v', root).textContent = openSos.length;
    // markers
    const keep = new Set();
    for (const t of active) {
      const st = tripState(t);
      keep.add(t.tripId);
      let m = vehMarkers.get(t.tripId);
      const html = `${icon('truck', 'icon-sm')}${esc(t.vehicleNo || VEHICLES[t.vehicle]?.short || 'Vehicle')}${t.demo ? ' · demo' : ''}`;
      if (!m) {
        const el = document.createElement('div');
        el.className = 'veh-marker';
        m = new Marker({ element: el }).setLngLat([t.lon, t.lat]).addTo(map);
        el.addEventListener('click', () => focusTrip(t.tripId));
        vehMarkers.set(t.tripId, m);
      }
      m.getElement().classList.toggle('overdue', st === 'overdue');
      m.getElement().classList.toggle('sos', st === 'sos');
      m.getElement().innerHTML = html;
      m.setLngLat([t.lon, t.lat]);
    }
    for (const s of openSos) {
      const key = 'sos-' + s.id;
      keep.add(key);
      if (!vehMarkers.has(key)) {
        const el = document.createElement('div');
        el.className = 'hz-marker pulse';
        el.style.background = '#9b1c1c';
        el.innerHTML = icon('siren');
        el.addEventListener('click', () => focusSos(s.id));
        vehMarkers.set(key, new Marker({ element: el }).setLngLat([s.lon, s.lat]).addTo(map));
      }
    }
    for (const [k, m] of vehMarkers) if (!keep.has(k)) { m.remove(); vehMarkers.delete(k); }
    // search windows: route ahead of stopped / SOS vehicles
    const lines = [];
    for (const t of active) if (t.ahead && ['overdue', 'sos'].includes(tripState(t))) lines.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[t.lon, t.lat], ...decodePolyline(t.ahead)].slice(0, 8) } });
    if (map.getSource('search')) setData(map, 'search', fc(lines));
    if (S.tab === 'feed' || S.tab === 'fleet') renderBody();
  }

  function focusTrip(id) {
    const t = S.trips.get(id);
    if (!t) return;
    (map.flyTo({ center: [t.lon, t.lat], zoom: 11 }), recentre.away());
    const st = tripState(t);
    new Popup({ offset: 14 }).setLngLat([t.lon, t.lat]).setHTML(`<div class="pop"><div class="k">${st === 'overdue' ? 'Stopped / overdue' : st === 'sos' ? 'SOS' : 'On trip'}${t.demo ? ' · demo drive' : ''}</div>
      <div class="t">${esc(t.vehicleNo || VEHICLES[t.vehicle]?.label || 'Vehicle')}${t.name ? ' · ' + esc(t.name) : ''}</div>
      <div class="d">${esc(t.from)} → ${esc(t.to)}<br>${esc(t.routeName || '')}<br>${t.speed} km/h · ${fmtKm(t.totalKm - t.along)} to go · ETA ${t.expectedArrival ? fmtTime(t.expectedArrival) : '—'}<br>Last update ${ago(t.t)}${t.stoppedMin ? ` · stopped ${t.stoppedMin} min` : ''}</div></div>`).addTo(map);
  }
  function focusSos(id) {
    const s = S.sos.get(id);
    if (!s) return;
    (map.flyTo({ center: [s.lon, s.lat], zoom: 12 }), recentre.away());
    const acked = S.acks.has(s.id);
    const pop = new Popup({ offset: 16 }).setLngLat([s.lon, s.lat]).setHTML(`<div class="pop"><div class="k" style="color:var(--sev)">SOS${s.demo ? ' · demo drive' : ''}${s.auto ? ' · dead-man switch' : ''} · ${ago(s.t)}</div>
      <div class="t">${esc(s.reason)}</div>
      <div class="d">${esc(s.vehicleNo || '')} ${esc(s.name || '')}<br>${esc(s.routeName || '')}<br>${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}${s.phone ? `<br>Contact: <a href="tel:${esc(s.phone)}">${esc(s.phone)}</a>` : ''}</div>
      <div class="row">${acked ? '<span class="badge badge-low">Acknowledged</span>' : '<button class="btn btn-sm btn-danger" data-ack>Acknowledge</button>'}<a class="btn btn-sm" target="_blank" rel="noopener" href="https://www.google.com/maps?q=${s.lat},${s.lon}">Maps ${icon('ext', 'icon-sm')}</a></div></div>`).addTo(map);
    pop.getElement().querySelector('[data-ack]')?.addEventListener('click', async () => {
      try { await mesh.ack(s.id); }
      catch { return toast('Not acknowledged. Check your connection or PIN session, then try again.', { type: 'err', ms: 8000 }); }
      S.acks.add(s.id);
      pop.remove();
      toast('Acknowledgement sent to the driver.', { type: 'ok' });
      paintFleet();
    });
  }

  function corridorPopup(id, ll) {
    const l = S.status?.links.find((x) => x.id === id);
    if (!l) return;
    new Popup().setLngLat(ll).setHTML(`<div class="pop"><div class="k">${esc(l.refs.join(' / ') || 'Corridor')} · ${l.km} km</div><div class="t">${esc(l.label)}</div>
      <div class="d">Status: <strong>${l.status.label}</strong><br>Risk now ${l.riskNow} · peak 24 h ${l.riskPeak}${l.riskPeak ? ` at ${fmtTime(l.peakAt)}` : ''}<br>Rain: ${l.rain72} mm past 72 h · ${l.rain24} mm next 24 h${l.minVis != null ? `<br>Min. visibility next 12 h: ${l.minVis >= 1000 ? (l.minVis / 1000).toFixed(1) + ' km' : l.minVis + ' m'}` : ''}${l.alerts.length ? `<br>${l.alerts.length} official alert(s)` : ''}${l.reports.length ? `<br>${l.reports.length} driver report(s)` : ''}</div>
      <div class="row"><a class="btn btn-sm" href="/plan?from=${encodeURIComponent(`${nodeLL(l.a)},${nodeName(l.a)}`)}&to=${encodeURIComponent(`${nodeLL(l.b)},${nodeName(l.b)}`)}&go=1" data-link>Plan this run</a></div></div>`).addTo(map);
  }
  const node = (id) => S.net?.nodes.find((n) => n.id === id);
  const nodeLL = (id) => { const n = node(id); return n ? `${n.lat},${n.lon}` : ''; };
  const nodeName = (id) => node(id)?.name || id;

  function paintTiles() {
    if (S.hz) {
      $('#t-alerts', root).textContent = S.hz.official.length;
      $('#t-reports', root).textContent = S.hz.crowd.length;
    }
    if (S.status) {
      const c = S.status.summary.counts;
      $('#t-risk', root).textContent = (c.caution || 0) + (c.high || 0) + (c.severe || 0) + (c.disrupted || 0);
    }
  }

  // ——— side panel ———
  function renderBody() {
    const el = $('#obody', root);
    if (S.tab === 'feed') {
      const items = [];
      for (const s of S.sos.values()) items.push({ t: s.t, html: feedRow('siren', '#9b1c1c', `${s.demo ? 'Demo SOS' : 'SOS'} — ${s.reason}`, `${s.vehicleNo || s.name || 'Driver'} · ${s.lat.toFixed(4)}, ${s.lon.toFixed(4)}${S.acks.has(s.id) ? ' · acknowledged' : ''}`, s.t, `sos:${s.id}`) });
      for (const a of S.hz?.official || []) items.push({ t: a.published, html: feedRow('megaphone', SEV_COLOR[a.severity] || '#6f7d86', `${a.event} · ${a.severity}`, `${a.sender} — ${a.headline}`, a.published, `alert:${a.id}`) });
      for (const r of S.hz?.crowd || []) items.push({ t: r.lastSeen, html: feedRow(REPORT_ICON[r.type], REPORT_TYPES[r.type].color, `${REPORT_TYPES[r.type].label}${r.road ? ' · ' + r.road : ''}`, `Driver report · ${r.confirmations} confirmation${r.confirmations > 1 ? 's' : ''} · ${Math.round(r.confidence * 100)}%${r.note ? ' — ' + r.note : ''}`, r.lastSeen, `ll:${r.lon},${r.lat}`) });
      for (const e of [...(S.hz?.eonet || []), ...(S.hz?.gdacs || [])]) items.push({ t: e.published, html: feedRow('earth', '#2f6f9f', `${e.event}`, `${e.source} — ${e.headline}`, e.published, `ll:${e.lon},${e.lat}`) });
      for (const q of S.hz?.quakes || []) items.push({ t: q.published, html: feedRow('activity', '#7a4fa0', `M${q.mag.toFixed(1)} earthquake`, q.headline, q.published, `ll:${q.lon},${q.lat}`) });
      items.sort((a, b) => b.t - a.t);
      el.innerHTML = items.length ? items.map((i) => i.html).join('') : `<div class="empty">${icon('shield')}All quiet — no active official alerts, driver reports or SOS right now.<br><span style="font-size:12.5px">The feed updates live as alerts and reports arrive.</span></div>`;
      $$('.feed-item', el).forEach((f) => f.addEventListener('click', () => {
        const [k, v] = f.dataset.go.split(/:(.+)/);
        if (k === 'sos') focusSos(v);
        else if (k === 'll') (map.flyTo({ center: v.split(',').map(Number), zoom: 10 }), recentre.away());
        else if (k === 'alert') {
          const a = S.hz.official.find((x) => x.id === v);
          if (a?.rings?.[0]) recentre.away(), map.fitBounds([[Math.min(...a.rings.flat().map((p) => p[0])), Math.min(...a.rings.flat().map((p) => p[1]))], [Math.max(...a.rings.flat().map((p) => p[0])), Math.max(...a.rings.flat().map((p) => p[1]))]], { padding: 40 });
        }
      }));
    } else if (S.tab === 'corridors') {
      if (!S.status) { el.innerHTML = `<div class="empty">Loading corridors…</div>`; return; }
      const order = { risk: (a, b) => Math.max(b.riskNow, b.riskPeak) - Math.max(a.riskNow, a.riskPeak), rain: (a, b) => b.rain24 - a.rain24 || b.rain72 - a.rain72, name: (a, b) => a.label.localeCompare(b.label) };
      const rows = S.status.links.slice().sort(order[S.sort]);
      el.innerHTML = `<table class="ctable"><thead><tr><th data-s="name">Corridor</th><th>Status</th><th data-s="risk" class="n">Risk</th><th class="n">24 h</th><th data-s="rain" class="n">Rain 24 h</th></tr></thead><tbody>
        ${rows.map((l) => `<tr data-id="${l.id}"><td><div style="font-weight:580">${esc(l.label)}</div><div class="muted" style="font-size:11.5px">${esc(nodeName(l.a))} → ${esc(nodeName(l.b))} · ${l.km} km</div></td><td><span class="badge badge-${l.status.id}">${l.status.label}</span></td><td class="n" style="color:${riskHex(l.riskNow)}">${l.riskNow}</td><td class="n">${l.riskPeak}</td><td class="n">${l.rain24} mm</td></tr>`).join('')}
      </tbody></table><div class="panel-section muted" style="font-size:12px;border:0">Updated ${ago(S.status.updated)}. Risk = ResiliRoute link cost model (rain trigger × terrain, flooding, visibility, wind, night hill driving, alerts, reports). Recorded hourly for history.</div>`;
      $$('th[data-s]', el).forEach((th) => th.addEventListener('click', () => { S.sort = th.dataset.s; renderBody(); }));
      $$('tr[data-id]', el).forEach((tr) => tr.addEventListener('click', () => {
        const link = S.net?.links.find((l) => l.id === tr.dataset.id);
        if (!link) return;
        recentre.away();
        const xs = link.geom.map((p) => p[0]), ys = link.geom.map((p) => p[1]);
        map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 60 });
        corridorPopup(link.id, { lng: link.anchor[0], lat: link.anchor[1] });
      }));
    } else if (S.tab === 'fleet') {
      const trips = [...S.trips.values()].filter((t) => t.lat != null && tripState(t) !== 'stale').sort((a, b) => b.t - a.t);
      el.innerHTML = trips.length ? trips.map((t) => {
        const st = tripState(t);
        const badge = { moving: ['On the move', 'badge-low'], overdue: ['Stopped / overdue', 'badge-moderate'], sos: ['SOS', 'badge-severe'], ended: ['Arrived', 'badge-neutral'] }[st];
        return `<div class="feed-item" data-trip="${esc(t.tripId)}"><div class="ic" style="background:${st === 'sos' ? '#9b1c1c' : st === 'overdue' ? '#cf8d22' : 'var(--forest-3)'}">${icon('truck')}</div><div><div class="t">${esc(t.vehicleNo || VEHICLES[t.vehicle]?.label || 'Vehicle')}${t.demo ? ' <span class="badge badge-neutral">demo</span>' : ''}</div><div class="d">${esc(t.from)} → ${esc(t.to)} · ${t.speed ?? 0} km/h · ${t.totalKm != null ? fmtKm(t.totalKm - t.along) + ' to go' : ''}</div><div style="margin-top:4px"><span class="badge ${badge[1]}">${badge[0]}</span></div></div><span class="ago">${ago(t.t)}</span></div>`;
      }).join('') : `<div class="empty">${icon('truck')}No vehicles are sharing trips right now.<br><span style="font-size:12.5px">Drivers who start navigation with trip sharing on appear here live, with a dead-man switch and search window if they stop unexpectedly.</span></div>`;
      $$('[data-trip]', el).forEach((f) => f.addEventListener('click', () => focusTrip(f.dataset.trip)));
    } else if (S.tab === 'alerts') {
      const perm = 'Notification' in window ? Notification.permission : 'unsupported';
      el.innerHTML = `<div class="panel-section">
        <h3 style="font-size:17px">SOS alerting in this control room</h3>
        <p class="muted" style="font-size:13.5px;margin-top:6px">Every SOS — manual or from the dead-man switch — appears here within seconds with the driver's last position, vehicle number and contact. Keep this page open on a control-room screen.</p>
        <div class="row" style="margin-top:12px;flex-wrap:wrap">
          <button class="btn btn-primary btn-sm" id="notif" ${perm === 'granted' || perm === 'unsupported' ? 'disabled' : ''}>${icon('bellRing', 'icon-sm')} ${perm === 'granted' ? 'Desktop alerts on' : perm === 'unsupported' ? 'Desktop alerts unsupported' : 'Enable desktop alerts'}</button>
          <button class="btn btn-sm" id="sound">${icon(S.sound ? 'volume' : 'mute', 'icon-sm')} Alarm sound ${S.sound ? 'on' : 'off'}</button>
        </div>
      </div>
      <div class="panel-section">
        <h3 style="font-size:17px">Test the full pipeline</h3>
        <ol style="font-size:13.5px;padding-left:18px;line-height:1.7;margin:10px 0">
          <li>Open the planner on a phone or another tab and plan any trip.</li>
          <li>Tap <strong>Start driving</strong> → <strong>Demo drive</strong>.</li>
          <li>Tap <strong>Stop vehicle</strong>. At 120× the dead-man switch checks in after ~12 s; ignore it and an SOS is raised automatically.</li>
          <li>The vehicle, its search corridor and the SOS appear here. Acknowledge it and the driver's phone confirms.</li>
        </ol>
        <a class="btn btn-sm" href="/plan" data-link>${icon('route', 'icon-sm')} Open planner</a>
      </div>
      <div class="panel-section muted" style="font-size:12.5px;border:0">Driver messages are validated and rate-limited by the ResiliRoute API. Driver hazard reports are archived hourly to the open history log.</div>`;
      $('#notif', el)?.addEventListener('click', async () => { await Notification.requestPermission(); renderBody(); });
      $('#sound', el).addEventListener('click', () => { S.sound = !S.sound; renderBody(); });
    }
  }
  function feedRow(ic, color, title, desc, t, go) {
    return `<div class="feed-item" data-go="${esc(go)}"><div class="ic" style="background:${color}">${icon(ic)}</div><div><div class="t">${esc(title)}</div><div class="d">${esc(desc)}</div></div><span class="ago">${ago(t)}</span></div>`;
  }

  $$('#otabs button', root).forEach((b) => b.addEventListener('click', () => {
    S.tab = b.dataset.t;
    $$('#otabs button', root).forEach((x) => x.classList.toggle('on', x === b));
    renderBody();
  }));
  let radarOn = false, quakesOn = true;
  $('#o-radar', root).addEventListener('click', async (e) => {
    radarOn = !radarOn;
    e.currentTarget.classList.toggle('on', radarOn);
    if (radarOn && !map.getSource('radar')) {
      const t = await installRadar(map);
      if (t) $('#o-banner', root).innerHTML = `<div class="map-banner">${icon('radar', 'icon-sm')} Rain radar · ${fmtTime(t)} IST</div>`;
    }
    setVisible(map, 'radar', radarOn);
    if (!radarOn) $('#o-banner', root).innerHTML = '';
  });
  $('#o-quakes', root).addEventListener('click', (e) => {
    quakesOn = !quakesOn;
    e.currentTarget.classList.toggle('on', quakesOn);
    setVisible(map, 'quakes', quakesOn);
  });

  renderBody();
  loadStatus();
  loadHazards();
  const t1 = setInterval(loadHazards, 60e3);
  const t2 = setInterval(loadStatus, 5 * 60e3);
  const t3 = setInterval(paintFleet, 30e3);
  return () => { alive = false; unsub(); clearInterval(t1); clearInterval(t2); clearInterval(t3); hzLayer.clear(); map.remove(); };
}
