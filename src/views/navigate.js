// Drive mode: turn-by-turn guidance with voice, hazard-ahead warnings, off-route re-routing,
// a physics-based dead-man switch and SOS. Includes a demo simulator for testing without moving.
import { icon, maneuverIcon } from '../lib/icons.js';
import { createMap, addRecentre, setData, fc, addLayer, RISK_COLOR, Marker, lineBounds } from '../map/map.js';
import { installTrafficRoads, showTrafficRoads, RouteTraffic, FLOW_COLOR } from '../map/traffic.js';
import { cumulativeKm, nearestOnLine, pointAtKm, bearingDeg, simplify, encodePolyline, haversineKm } from '../../shared/geo.js';
import { fmtDur, fmtKm, fmtTime, esc } from '../lib/format.js';
import { store } from '../lib/store.js';
import { mesh } from '../lib/mesh.js';
import { modal, toast, h, $ } from '../lib/ui.js';
import { openReport } from '../lib/report.js';
import { instruction } from './plan.js';
import { speak, hush, wake as wakeVoice, preload } from '../lib/voice.js';
import { LINES, maneuverLines, hoursLine } from '../lib/voiceLines.js';

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ——— voice ———
function say(ids, { force = false } = {}) {
  if (store.settings.voice || force) speak(ids, { urgent: force });
}
const SAFETY = ['check-in', 'check-ok', 'sos-sent', 'sos-queued', 'sos-seen', 'reroute', 'arrived', 'back', 'report-sent', 'report-saved', 'km-0', 'km-1', 'km-2', 'km-3', 'km-4', 'km-5', ...Object.keys(LINES).filter((k) => k.startsWith('hz-'))];

export function startNavigation({ route, request, onReplan, colour = 'risk' }) {
  wakeVoice();
  const prevTheme = document.documentElement.dataset.theme;
  const root = h(`<div class="navmode">
    <div class="map" id="nmap"></div>
    <div class="nav-top">
      <div class="maneuver"><div class="arrow" id="m-arrow">${icon('up')}</div><div style="min-width:0;flex:1"><div class="dist" id="m-dist">—</div><div class="road" id="m-road">Getting your position…</div></div>
        <button class="btn btn-icon btn-sm" id="n-voice" style="background:rgba(255,255,255,.12);border:0;color:inherit">${icon(store.settings.voice ? 'volume' : 'mute')}</button></div>
      <div id="m-hazard"></div>
      <div id="m-sim"></div>
    </div>
    <div></div>
    <div class="nav-bottom">
      <div class="nav-stats">
        <div><div class="v" id="s-eta">—</div><div class="l">Arrive</div></div>
        <div><div class="v" id="s-left">—</div><div class="l">Remaining</div></div>
        <div><div class="v" id="s-km">—</div><div class="l">Distance</div></div>
        <div><div class="v" id="s-spd">—</div><div class="l">km/h</div></div>
      </div>
      <div class="row" style="font-size:12.5px;justify-content:space-between;color:var(--ink-3)"><span id="s-risk">Risk ahead —</span><span id="s-share"></span></div>
      <div class="nav-actions">
        <button class="btn sos-btn" id="n-sos">${icon('siren', 'icon-sm')} SOS</button>
        <button class="btn" id="n-report">${icon('report', 'icon-sm')} Report</button>
        <button class="btn" id="n-more">${icon('settings', 'icon-sm')}</button>
        <button class="btn" id="n-end">${icon('x', 'icon-sm')} End</button>
      </div>
    </div>
  </div>`);
  document.body.appendChild(root);
  document.body.style.overflow = 'hidden';

  const map = createMap($('#nmap', root), { controls: false });
  const coords = route.coords;
  const cum = cumulativeKm(coords);
  const totalKm = cum.at(-1);
  const tripId = uid();
  const S = {
    route, coords, cum, totalKm, along: 0, idx: 0, pos: null, speed: 0, heading: 0,
    offCount: 0, rerouting: false, follow: true, followPausedAt: 0,
    spoken: new Set(), hazardSpoken: new Set(),
    lastMoveAt: Date.now(), stoppedSince: null, deadmanOpen: false, deadmanSnoozeUntil: 0,
    sim: null, simFactor: 30, lastBeat: 0, sos: null, ended: false, arrived: false,
  };
  const stepAlong = () => route.steps.map((s) => nearestOnLine(s.loc, coords, cum).along);
  let stepsKm = stepAlong();

  // planned elapsed minutes by km (from the profile), to estimate remaining time
  const plannedMinAt = (km) => {
    const p = route.profile;
    if (!p?.length) return (km / Math.max(1, totalKm)) * route.etaMin;
    const scale = p.at(-1)[0] / totalKm;
    const k = km * scale;
    let lo = 0;
    while (lo < p.length - 1 && p[lo + 1][0] < k) lo++;
    const a = p[lo], b = p[Math.min(p.length - 1, lo + 1)];
    const t = b[0] === a[0] ? 0 : (k - a[0]) / (b[0] - a[0]);
    return Math.min(route.etaMin, a[4] + (b[4] - a[4]) * Math.max(0, Math.min(1, t)));
  };
  const profileSpeedAt = (km) => {
    const p = route.profile;
    if (!p?.length) return 40;
    const k = km * (p.at(-1)[0] / totalKm);
    return (p.find((x) => x[0] >= k) || p.at(-1))[5] || 40;
  };

  // ——— map ———
  let puck, mapReady = false, recentre = null, traffic = null;
  map.ready.then(() => {
    mapReady = true;
    if (colour === 'traffic') { installTrafficRoads(map); showTrafficRoads(map, true); traffic = new RouteTraffic(map, 'nav-route'); }
    drawRoute();
    const el = document.createElement('div');
    el.className = 'nav-puck';
    el.innerHTML = `<svg viewBox="0 0 46 46"><circle cx="23" cy="23" r="20" fill="#fff"/><circle cx="23" cy="23" r="16" fill="#2f6fdf"/><path d="M23 12l7 17-7-4-7 4z" fill="#fff"/></svg>`;
    puck = new Marker({ element: el, rotationAlignment: 'map' }).setLngLat(coords[0]).addTo(map);
    map.fitBounds(lineBounds(coords), { padding: 60, duration: 0 });
    // panning, pinching or turning the map hands control to the driver until they re-centre (or 15 s pass)
    recentre = addRecentre(map, $('.nav-bottom', root), () => { S.follow = true; if (S.pos) updateCamera(S.pos.lon, S.pos.lat, S.heading); else map.fitBounds(lineBounds(coords), { padding: 60, bearing: 0, pitch: 0 }); }, () => { S.follow = false; S.followPausedAt = Date.now(); });
  });
  function drawRoute() {
    const feats = [];
    let cur = null;
    for (let i = 1; i < coords.length; i++) {
      const km = (cum[i - 1] + cum[i]) / 2;
      const risk = Math.round((route.riskKm[Math.min(route.riskKm.length - 1, Math.floor(km / route.stepKm))] ?? 0) / 5) * 5;
      if (!cur || cur.properties.risk !== risk) { cur = { type: 'Feature', properties: { risk }, geometry: { type: 'LineString', coordinates: [coords[i - 1]] } }; feats.push(cur); }
      cur.geometry.coordinates.push(coords[i]);
    }
    if (!traffic) setData(map, 'nav-route', fc(feats));
    else { traffic.setRoute(coords, cum, route.traffic?.sections); traffic.start(); }
    setData(map, 'nav-done', fc());
    addLayer(map, { id: 'nav-casing', type: 'line', source: 'nav-route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 13 } });
    addLayer(map, { id: 'nav-route', type: 'line', source: 'nav-route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': traffic ? FLOW_COLOR : RISK_COLOR, 'line-width': 8 } });
    addLayer(map, { id: 'nav-done', type: 'line', source: 'nav-done', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#9aa69f', 'line-width': 8 } });
    setData(map, 'nav-hz', fc(route.hazards.map((x) => ({ type: 'Feature', properties: { kind: x.kind }, geometry: { type: 'Point', coordinates: [x.lon, x.lat] } }))));
    addLayer(map, { id: 'nav-hz', type: 'circle', source: 'nav-hz', paint: { 'circle-radius': 9, 'circle-color': ['match', ['get', 'kind'], ['crowd', 'closure'], '#9b1c1c', '#cf8d22'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
  }

  // ——— wake lock ———
  let wake = null;
  const lock = async () => { try { wake = await navigator.wakeLock?.request('screen'); } catch {} };
  lock();
  const onVis = () => { if (document.visibilityState === 'visible' && !S.ended) lock(); };
  document.addEventListener('visibilitychange', onVis);

  // ——— GPS ———
  let watchId = null;
  if ('geolocation' in navigator) {
    watchId = navigator.geolocation.watchPosition(
      (p) => { if (!S.sim) onFix(p.coords.latitude, p.coords.longitude, p.coords.speed != null ? p.coords.speed * 3.6 : null, p.coords.heading, Date.now()); },
      () => { if (!S.sim && !S.pos) offerSim('Location is unavailable.'); },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 }
    );
  } else offerSim('This device has no GPS.');
  // if no fix in 8 s, offer the demo drive
  setTimeout(() => { if (!S.pos && !S.sim && !S.ended) offerSim('Waiting for GPS…'); }, 8000);

  function offerSim(reason) {
    $('#m-sim', root).innerHTML = `<div class="hazard-ahead warn" style="background:var(--surface);color:var(--ink);border:1px solid var(--line)">${icon('info')}<div style="flex:1;font-size:14px">${esc(reason)} Not on the road? Run a demo drive along this route.</div><button class="btn btn-sm btn-primary" id="sim-go">${icon('play', 'icon-sm')} Demo drive</button></div>`;
    $('#sim-go', root).addEventListener('click', startSim);
  }

  function startSim() {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    S.sim = { km: S.along || 0, paused: false, last: performance.now() };
    renderSimBar();
    const step = () => {
      if (S.ended || !S.sim) return;
      const now = performance.now();
      const dt = (now - S.sim.last) / 1000;
      S.sim.last = now;
      const v = S.sim.paused ? 0 : profileSpeedAt(S.sim.km);
      S.sim.km = Math.min(totalKm, S.sim.km + (v / 3600) * dt * S.simFactor);
      const p = pointAtKm(coords, cum, S.sim.km);
      const ahead = pointAtKm(coords, cum, Math.min(totalKm, S.sim.km + 0.05));
      onFix(p[1], p[0], v, bearingDeg(p, ahead), Date.now(), true);
      S.simTimer = setTimeout(step, 500);
    };
    step();
    say('demo');
  }
  function renderSimBar() {
    $('#m-sim', root).innerHTML = `<div class="hazard-ahead" style="background:var(--surface);color:var(--ink);border:1px solid var(--line);font-size:13.5px;flex-wrap:wrap">
      <span class="badge badge-moderate">Demo drive</span>
      <div class="seg" id="sim-speed">${[1, 10, 30, 120].map((f) => `<button data-f="${f}" class="${S.simFactor === f ? 'on' : ''}">${f}×</button>`).join('')}</div>
      <button class="btn btn-sm" id="sim-stop">${icon(S.sim?.paused ? 'play' : 'pause', 'icon-sm')} ${S.sim?.paused ? 'Resume' : 'Stop vehicle'}</button></div>`;
    root.querySelectorAll('#sim-speed [data-f]').forEach((b) => b.addEventListener('click', () => { S.simFactor = +b.dataset.f; renderSimBar(); }));
    $('#sim-stop', root).addEventListener('click', () => { S.sim.paused = !S.sim.paused; renderSimBar(); if (S.sim.paused) toast(`Vehicle stopped. The dead-man switch checks in after ${store.settings.deadmanMin} min (${Math.max(5, Math.round((store.settings.deadmanMin * 60) / S.simFactor))} s at ${S.simFactor}×).`, { ms: 6000 }); });
  }

  // ——— core update ———
  function onFix(lat, lon, speedKmh, heading, t, simulated = false) {
    if (S.ended) return;
    const prev = S.pos;
    S.pos = { lat, lon, t };
    if (!simulated && $('#m-sim', root).querySelector('#sim-go')) $('#m-sim', root).innerHTML = '';
    // speed from fixes when the device does not report it
    let spd = speedKmh;
    if (spd == null && prev) {
      const dtH = (t - prev.t) / 3600e3;
      spd = dtH > 0 ? haversineKm([prev.lon, prev.lat], [lon, lat]) / dtH : 0;
    }
    S.speed = Math.max(0, spd || 0);
    // project onto route — search a window around the last index first
    let r = nearestOnLine([lon, lat], coords, cum, Math.max(0, S.idx - 80), Math.min(coords.length - 1, S.idx + 400));
    if (r.km > 0.3) r = nearestOnLine([lon, lat], coords, cum);
    S.idx = r.index;
    S.along = Math.max(S.along - 0.05, r.along);
    if (heading == null || Number.isNaN(heading)) heading = bearingDeg(pointAtKm(coords, cum, S.along), pointAtKm(coords, cum, Math.min(totalKm, S.along + 0.08)));
    S.heading = heading;
    // off-route
    if (r.km > 0.12 && !simulated) {
      S.offCount++;
      if (S.offCount >= 4 && !S.rerouting) reroute();
    } else S.offCount = 0;
    // stationary tracking for the dead-man switch
    const now = simulated ? simClock() : Date.now();
    if (S.speed > 3) { S.lastMoveAt = now; S.stoppedSince = null; }
    else if (!S.stoppedSince) S.stoppedSince = now;
    updateUI();
    updateCamera(lon, lat, heading);
    checkHazards();
    checkDeadman(now, simulated);
    heartbeat(now);
    if (totalKm - S.along < 0.15 || (S.along > totalKm * 0.98 && haversineKm([lon, lat], coords.at(-1)) < 0.2)) arrive();
  }
  // simulated clock runs faster so the dead-man switch can be demonstrated
  let simBase = null;
  function simClock() {
    if (!simBase) simBase = { real: Date.now(), sim: Date.now() };
    const n = Date.now();
    simBase.sim += (n - simBase.real) * S.simFactor;
    simBase.real = n;
    return simBase.sim;
  }

  function updateUI() {
    const left = Math.max(0, totalKm - S.along);
    const remainMin = Math.max(0, route.etaMin - plannedMinAt(S.along));
    $('#s-eta', root).textContent = fmtTime(Date.now() + remainMin * 60e3);
    $('#s-left', root).textContent = fmtDur(remainMin);
    $('#s-km', root).textContent = fmtKm(left);
    $('#s-spd', root).textContent = Math.round(S.speed);
    // next maneuver
    let ni = stepsKm.findIndex((k, i) => k > S.along + 0.015 && route.steps[i].type !== 'depart');
    if (ni < 0) ni = route.steps.length - 1;
    const st = route.steps[ni];
    const d = Math.max(0, stepsKm[ni] - S.along);
    $('#m-arrow', root).innerHTML = icon(maneuverIcon(st.type, st.mod));
    $('#m-dist', root).textContent = fmtKm(d);
    $('#m-road', root).textContent = instruction(st);
    for (const [th, zone] of [[2, '2k'], [0.5, '500'], [0.12, 'now']]) {
      const key = `${ni}:${th}`;
      if (d <= th && !S.spoken.has(key) && (th < 2 || d > 1.2)) {
        S.spoken.add(key);
        say(maneuverLines(st, zone));
        break;
      }
    }
    // risk ahead (next 20 km)
    const i0 = Math.floor(S.along / route.stepKm), i1 = Math.floor((S.along + 20) / route.stepKm);
    const ahead = route.riskKm.slice(i0, i1 + 1);
    const mx = ahead.length ? Math.max(...ahead) : 0;
    $('#s-risk', root).innerHTML = `Risk next 20 km: <strong style="color:${mx < 25 ? 'var(--low)' : mx < 45 ? 'var(--mod)' : mx < 65 ? 'var(--high)' : 'var(--sev)'}">${mx < 25 ? 'low' : mx < 45 ? 'moderate' : mx < 65 ? 'high' : 'severe'} (${mx})</strong>`;
    $('#s-share', root).innerHTML = store.settings.shareTrips ? `${icon('radio', 'icon-sm')} Shared with control room` : `${icon('offline', 'icon-sm')} Trip not shared`;
    if (map.getSource('nav-done')) {
      const done = coords.slice(0, S.idx + 1);
      done.push(pointAtKm(coords, cum, S.along));
      setData(map, 'nav-done', fc(done.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: done } }] : []));
    }
  }

  function updateCamera(lon, lat, heading) {
    puck?.setLngLat([lon, lat]).setRotation(heading || 0);
    if (!S.follow && Date.now() - S.followPausedAt > 15000) { S.follow = true; recentre?.hide(); }
    if (S.follow && mapReady) map.easeTo({ center: [lon, lat], bearing: heading || 0, pitch: 55, zoom: S.speed > 60 ? 13.6 : 14.6, duration: 900, offset: [0, window.innerHeight * 0.18] });
  }

  function checkHazards() {
    const next = route.hazards.filter((x) => x.km >= S.along - 0.3 && x.km <= S.along + 8).sort((a, b) => a.km - b.km)[0];
    const box = $('#m-hazard', root);
    if (!next) { box.innerHTML = ''; return; }
    const d = Math.max(0, next.km - S.along);
    box.innerHTML = `<div class="hazard-ahead ${next.kind === 'crowd' || next.kind === 'closure' ? '' : 'warn'}">${icon('alert')}<div style="flex:1"><div>${esc(next.title)} in ${fmtKm(d)}</div><div style="font-size:12.5px;opacity:.85;font-weight:450">${esc(next.source)}${next.detail ? ' · ' + esc(next.detail).slice(0, 90) : ''}</div></div></div>`;
    if (d <= 5 && !S.hazardSpoken.has(next.id)) {
      S.hazardSpoken.add(next.id);
      say([LINES[`hz-${next.type}`] ? `hz-${next.type}` : 'hz-official', `km-${d < 0.7 ? 0 : Math.min(5, Math.round(d))}`]);
    }
  }

  // ——— dead-man switch ———
  function checkDeadman(now, simulated) {
    if (!S.stoppedSince || S.deadmanOpen || now < S.deadmanSnoozeUntil || S.arrived) return;
    const limit = store.settings.deadmanMin * 60e3;
    if (now - S.stoppedSince < limit) return;
    if (totalKm - S.along < 1) return;
    S.deadmanOpen = true;
    say('check-in', { force: true });
    if (navigator.vibrate) navigator.vibrate([400, 200, 400, 200, 400]);
    let left = simulated ? 20 : 60;
    modal((box, close) => {
      box.innerHTML = `<div style="text-align:center"><div class="eyebrow">Dead-man switch</div><h3 style="margin-top:8px">Are you safe?</h3>
        <p class="sub">Your vehicle has been stationary for ${Math.round((now - S.stoppedSince) / 60e3)} min on a monitored route. If you don't respond, ResiliRoute will alert the control room with your last position.</p>
        <div class="countdown" id="cd">${left}</div>
        <div class="grid-2"><button class="btn btn-primary btn-lg" id="ok">${icon('ok', 'icon-sm')} I'm OK</button><button class="btn btn-danger btn-lg" id="help">${icon('siren', 'icon-sm')} Send SOS</button></div>
        <button class="btn btn-ghost btn-sm" id="halt" style="margin-top:10px">Planned halt — don't ask for 2 hours</button></div>`;
      const tick = setInterval(() => {
        left--;
        const cd = box.querySelector('#cd');
        if (cd) cd.textContent = left;
        if (left <= 0) { clearInterval(tick); close(); S.deadmanOpen = false; sendSOS('No response to dead-man check-in', true); }
      }, 1000);
      const done = (snoozeMin) => { clearInterval(tick); close(); S.deadmanOpen = false; S.deadmanSnoozeUntil = (simulated ? simClock() : Date.now()) + snoozeMin * 60e3; S.stoppedSince = simulated ? simClock() : Date.now(); };
      box.querySelector('#ok').addEventListener('click', () => { done(30); say('check-ok'); });
      box.querySelector('#halt').addEventListener('click', () => done(120));
      box.querySelector('#help').addEventListener('click', () => { clearInterval(tick); close(); S.deadmanOpen = false; sosDialog(); });
    }, { dismissable: false });
  }

  // ——— SOS ———
  function sosDialog() {
    modal((box, close) => {
      const reasons = ['Vehicle breakdown', 'Accident', 'Medical emergency', 'Road blocked — stranded', 'Landslide / flood', 'Other emergency'];
      box.innerHTML = `<h3>Send SOS</h3><p class="sub">Alerts the control room with your live position${store.settings.emergencyPhone ? ' and lets you message your emergency contact' : ''}. For life-threatening emergencies, also call 112.</p>
        <div class="report-grid">${reasons.map((r) => `<button class="report-opt" data-r="${esc(r)}"><span class="sw" style="background:var(--sev)">${icon('siren', 'icon-sm')}</span>${r}</button>`).join('')}</div>
        <div class="row" style="margin-top:16px"><a class="btn btn-lg" href="tel:112" style="flex:1">${icon('phone', 'icon-sm')} Call 112</a><button class="btn btn-lg" data-x style="flex:1">Cancel</button></div>`;
      box.querySelector('[data-x]').addEventListener('click', close);
      box.querySelectorAll('[data-r]').forEach((b) => b.addEventListener('click', () => { close(); sendSOS(b.dataset.r, false); }));
    });
  }

  async function sendSOS(reason, auto) {
    const p = S.pos || { lat: coords[0][1], lon: coords[0][0] };
    const st = store.settings;
    S.deadmanSnoozeUntil = (S.sim ? simClock() : Date.now()) + 120 * 60e3; // no repeat check-ins after an SOS
    S.sos = await mesh.sos({ lat: p.lat, lon: p.lon, tripId, reason, name: st.driverName, vehicleNo: st.vehicleNo, phone: st.emergencyPhone, routeName: route.name, speed: S.speed, auto, demo: !!S.sim });
    stopAckWatch();
    stopAckWatch = mesh.watchAck(S.sos.id, onAck);
    say(S.sos.queued ? 'sos-queued' : 'sos-sent', { force: true });
    const sms = st.emergencyPhone ? `sms:${st.emergencyPhone}?body=${encodeURIComponent(`SOS from ResiliRoute: ${reason}. My location: https://maps.google.com/?q=${p.lat.toFixed(5)},${p.lon.toFixed(5)}`)}` : null;
    modal((box, close) => {
      box.innerHTML = `<div style="text-align:center"><div class="eyebrow" style="color:var(--sev)">${S.sos.queued ? 'SOS saved' : 'SOS sent'}</div><h3 style="margin-top:8px">${S.sos.queued ? 'Waiting for signal' : 'The control room has been alerted'}</h3>
        <p class="sub">${esc(reason)}. Your position ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)} ${S.sos.queued ? 'will be sent the moment there is any signal. If you can, call 112 now' : 'was shared with the control room'}.</p>
        <div id="ackline" class="adv info" style="margin-top:14px;text-align:left">${icon('clock')}<div>Waiting for control-room acknowledgement…</div></div>
        <div class="grid-2" style="margin-top:16px"><a class="btn btn-danger btn-lg" href="tel:112">${icon('phone', 'icon-sm')} Call 112</a>${sms ? `<a class="btn btn-lg" href="${sms}">Message contact</a>` : `<a class="btn btn-lg" href="tel:1033">NHAI 1033</a>`}</div>
        <button class="btn btn-ghost" data-x style="margin-top:10px">Close</button></div>`;
      box.querySelector('[data-x]').addEventListener('click', close);
    });
  }
  let stopAckWatch = () => {};
  function onAck(t) {
    const line = document.getElementById('ackline');
    if (line) { line.className = 'adv ok'; line.innerHTML = `${icon('ok')}<div>Control room acknowledged your SOS at ${fmtTime(t)}.</div>`; }
    toast('Control room acknowledged your SOS.', { type: 'ok', ms: 8000 });
    say('sos-seen', { force: true });
  }

  // ——— trip sharing (heartbeats) ———
  function heartbeat(now) {
    if (!store.settings.shareTrips || !S.pos) return;
    const real = Date.now();
    if (real - S.lastBeat < (S.sim ? 20000 : 120000)) return;
    S.lastBeat = real;
    const ahead = [];
    for (let k = S.along; k <= Math.min(totalKm, S.along + 30); k += 1) ahead.push(pointAtKm(coords, cum, k));
    const remainMin = Math.max(0, route.etaMin - plannedMinAt(S.along));
    mesh.heartbeat({
      tripId, lat: +S.pos.lat.toFixed(5), lon: +S.pos.lon.toFixed(5), speed: Math.round(S.speed), heading: Math.round(S.heading || 0),
      along: Math.round(S.along * 10) / 10, totalKm: Math.round(totalKm), expectedArrival: Date.now() + remainMin * 60e3,
      stoppedMin: S.stoppedSince ? Math.round((now - S.stoppedSince) / 60e3) : 0,
      routeName: route.name.slice(0, 80), from: (request.from?.label || '').slice(0, 40), to: (request.to?.label || '').slice(0, 40),
      vehicle: request.vehicle, vehicleNo: store.settings.vehicleNo.slice(0, 20), name: store.settings.driverName.slice(0, 40),
      ahead: encodePolyline(simplify(ahead, 0.002)), demo: !!S.sim,
    });
  }

  // ——— re-routing ———
  async function reroute() {
    if (!onReplan || !S.pos) return;
    S.rerouting = true;
    $('#m-road', root).textContent = 'Off route — finding a new route…';
    say('reroute');
    try {
      const nr = await onReplan(S.pos);
      Object.assign(route, { traffic: null }, nr);
      route.coords = nr.coords;
      replaceRoute(nr);
      toast('New route ready.', { type: 'ok' });
    } catch {
      toast('Could not re-route right now. Keep heading towards your destination.', { type: 'err' });
    } finally {
      S.rerouting = false;
      S.offCount = 0;
    }
  }
  function replaceRoute(nr) {
    S.coords = nr.coords;
    coords.length = 0; coords.push(...nr.coords);
    const c2 = cumulativeKm(coords);
    cum.length = 0; cum.push(...c2);
    S.along = 0; S.idx = 0; S.spoken.clear();
    stepsKm = stepAlong();
    drawRoute();
  }

  // ——— arrive / end ———
  function arrive() {
    if (S.arrived) return;
    S.arrived = true;
    say('arrived');
    mesh.tripEnd(tripId, 'arrived');
    modal((box, close) => {
      box.innerHTML = `<div style="text-align:center"><div class="eyebrow">Trip complete</div><h3 style="margin-top:8px">You have arrived</h3><p class="sub">${esc(request.to?.label || 'Destination')} · ${fmtKm(totalKm)}</p><button class="btn btn-primary btn-lg" data-x style="margin-top:18px">Finish</button></div>`;
      box.querySelector('[data-x]').addEventListener('click', () => { close(); end(); });
    });
  }
  function end() {
    if (S.ended) return;
    S.ended = true;
    if (!S.arrived) mesh.tripEnd(tripId, 'ended');
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    clearTimeout(S.simTimer);
    stopAckWatch();
    wake?.release?.().catch(() => {});
    document.removeEventListener('visibilitychange', onVis);
    hush();
    map.remove();
    root.remove();
    document.body.style.overflow = '';
    document.documentElement.dataset.theme = prevTheme;
  }

  // ——— buttons ———
  $('#n-end', root).addEventListener('click', () => {
    modal((box, close) => {
      box.innerHTML = `<h3>End this trip?</h3><p class="sub">Trip sharing and the dead-man switch will stop.</p><div class="row" style="margin-top:18px;justify-content:flex-end"><button class="btn" data-x>Keep driving</button><button class="btn btn-primary" id="yes">End trip</button></div>`;
      box.querySelector('[data-x]').addEventListener('click', close);
      box.querySelector('#yes').addEventListener('click', () => { close(); end(); });
    });
  });
  $('#n-sos', root).addEventListener('click', sosDialog);
  $('#n-report', root).addEventListener('click', () => {
    const p = S.pos || { lat: coords[0][1], lon: coords[0][0] };
    const st = route.steps[stepsKm.findIndex((k) => k > S.along)] || {};
    openReport({ lat: p.lat, lon: p.lon, road: st.ref || st.name || '', speak: say });
  });
  $('#n-voice', root).addEventListener('click', () => {
    store.saveSettings({ voice: !store.settings.voice });
    $('#n-voice', root).innerHTML = icon(store.settings.voice ? 'volume' : 'mute');
    if (store.settings.voice) { wakeVoice(); say('back'); }
    else hush();
  });
  $('#n-more', root).addEventListener('click', settingsDialog);

  function settingsDialog() {
    modal((box, close) => {
      const st = store.settings;
      box.innerHTML = `<h3>Trip safety settings</h3><p class="sub">Stored only on this phone. Name, vehicle number and phone are included in SOS alerts so responders can reach you.</p>
        <div class="grid-2" style="margin-top:14px">
          <div class="field"><label>Driver name</label><input class="input" id="s-name" maxlength="40" value="${esc(st.driverName)}"></div>
          <div class="field"><label>Vehicle number</label><input class="input" id="s-vno" maxlength="20" placeholder="AS01 AB 1234" value="${esc(st.vehicleNo)}"></div>
          <div class="field"><label>Emergency contact</label><input class="input" id="s-ph" type="tel" maxlength="15" placeholder="+91…" value="${esc(st.emergencyPhone)}"></div>
          <div class="field"><label>Dead-man check after (min)</label><input class="input num" id="s-dm" type="number" min="5" max="180" value="${st.deadmanMin}"></div>
        </div>
        <label class="row" style="margin-top:14px;font-size:14px;gap:10px"><input type="checkbox" id="s-share" ${st.shareTrips ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--forest)"> Share live position with the control room during trips</label>
        <div class="row" style="margin-top:18px;justify-content:flex-end"><button class="btn" data-x>Cancel</button><button class="btn btn-primary" id="save">Save</button></div>`;
      box.querySelector('[data-x]').addEventListener('click', close);
      box.querySelector('#save').addEventListener('click', () => {
        store.saveSettings({
          driverName: box.querySelector('#s-name').value.trim(), vehicleNo: box.querySelector('#s-vno').value.trim().toUpperCase(),
          emergencyPhone: box.querySelector('#s-ph').value.trim(), deadmanMin: Math.max(5, Math.min(180, +box.querySelector('#s-dm').value || 25)),
          shareTrips: box.querySelector('#s-share').checked,
        });
        close();
        toast('Settings saved on this device.', { type: 'ok' });
      });
    });
  }

  // greet, then fetch what this route needs first and everything else afterwards, for dead zones
  say(['hello', hoursLine(route.etaMin)]);
  preload([...SAFETY, 'demo', ...route.steps.flatMap((st) => ['2k', '500', 'now'].flatMap((z) => maneuverLines(st, z)))]).then(() => { if (!S.ended) preload(Object.keys(LINES)); });
  return end;
}
