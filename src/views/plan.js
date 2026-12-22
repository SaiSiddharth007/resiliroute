import { icon, maneuverIcon, REPORT_ICON } from '../lib/icons.js';
import { api, loadNetwork } from '../lib/api.js';
import { store } from '../lib/store.js';
import { attachPlaceInput } from '../lib/placeInput.js';
import { fmtDur, fmtKm, fmtTime, fmtDayTime, inr, esc, ago, riskHex, riskId } from '../lib/format.js';
import { toast, $, $$ } from '../lib/ui.js';
import { profileChart, bindProfileHover, advisorChart } from '../lib/charts.js';
import { offlinePlan } from '../lib/offline.js';
import { openReport } from '../lib/report.js';
import { reverse } from '../lib/geocode.js';
import {
  createMap, addRecentre, installCorridors, corridorFeatures, setData, fc, addLayer, installAlerts, alertFeatures, installRadar,
  setVisible, lineBounds, Marker, Popup, RISK_COLOR,
} from '../map/map.js';
import { HazardLayer } from '../map/markers.js';
import { installTrafficRoads, showTrafficRoads, RouteTraffic, FLOW_COLOR, mapModeSwitch } from '../map/traffic.js';
import { NER_BOUNDS } from '../lib/config.js';
import { VEHICLES, CARGO, REPORT_TYPES } from '../../shared/risk.js';
import { QUICK_TRIPS, NODE_BY_ID } from '../../shared/places.js';
import { decodePolyline, cumulativeKm, pointAtKm } from '../../shared/geo.js';

const TAG_LABEL = { recommended: ['Balanced · Recommended', 'badge-forest'], fastest: ['Fastest', 'badge-neutral'], safest: ['Safest', 'badge-low'], blocked: ['Blocked', 'badge-severe'], closed: ['Road closed', 'badge-severe'], 'bridge-limit': ['Bridge limit', 'badge-high'] };
const ROUTE_TINT = ['#e05d3c', '#2f6f9f', '#7a4fa0', '#a0783a'];

function parsePlace(s) {
  if (!s) return null;
  const [lat, lon, ...rest] = s.split(',');
  const p = { lat: +lat, lon: +lon, label: rest.join(',') || 'Pinned location' };
  return Number.isFinite(p.lat) && Number.isFinite(p.lon) ? p : null;
}
let lastPlan = null;
const placeParam = (p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)},${p.label}`;

export async function mount(root, params) {
  const S = {
    from: parsePlace(params.get('from')),
    to: parsePlace(params.get('to')),
    vehicle: params.get('v') || store.settings.vehicle,
    weightT: +params.get('w') || VEHICLES[params.get('v')]?.gvw || store.settings.weightT,
    cargo: params.get('c') || store.settings.cargo,
    departMode: 'now',
    departAt: null,
    result: null,
    sel: 0,
    tab: 'overview',
    layers: { alerts: true, reports: true, radar: false, bridges: true },
  };
  if (!VEHICLES[S.vehicle]) S.vehicle = 'truck';

  root.innerHTML = `
  <div class="app-shell" id="shell">
    <aside class="panel">
      <div class="panel-scroll" id="pscroll"></div>
      <div class="panel-actions" id="pactions" style="display:none"></div>
    </aside>
    <div class="map-stage">
      <div class="map" id="pmap"></div>
      <div class="map-tools">
        <button class="tool" id="t-layers" title="Map layers">${icon('layers')}</button>
        <button class="tool" id="t-locate" title="My location">${icon('locate')}</button>
        <button class="tool" id="t-report" title="Report a hazard at my location" style="color:var(--coral)">${icon('report')}</button>
      </div>
      <div id="banner"></div>
    </div>
  </div>`;
  const scroll = $('#pscroll', root);
  const actions = $('#pactions', root);
  const map = createMap($('#pmap', root), { padding: 40 });
  const hzLayer = new HazardLayer(map, { onChange: () => refreshHazards(true) });
  let net = null, hz = null, status = null, odMarkers = [], bridgeMarkers = [], alive = true, meMarker = null;

  // ——— data ———
  async function refreshHazards(fresh = false) {
    hz = await api.hazards(fresh).catch(() => hz);
    if (!alive || !hz) return;
    await map.ready;
    setData(map, 'alerts', alertFeatures(hz.official));
    hzLayer.set(hz);
  }
  (async () => {
    [net, status] = await Promise.all([loadNetwork().catch(() => null), api.corridors().catch(() => null)]);
    await map.ready;
    if (!alive) return;
    installAlerts(map);
    installCorridors(map);
    map.setPaintProperty('corridors', 'line-opacity', 0.55);
    if (net) setData(map, 'corridors', corridorFeatures(net, status));
    installTrafficRoads(map, 'corridors-casing');
    installRoutesLayers();
    refreshHazards();
    routeTraffic = new RouteTraffic(map, 'sel');
    mode = mapModeSwitch(map, $('.map-stage', root), { value: store.settings.mapMode || 'traffic', onChange: (m) => { if (mode) store.saveSettings({ mapMode: m }); colourBy(m); } });
  })();
  const hzTimer = setInterval(() => refreshHazards(), 90e3);

  // the map answers one question at a time: how is traffic moving, or how risky is the road
  let mode = null, routeTraffic = null, colour = 'risk';
  function colourBy(m) {
    colour = m;
    showTrafficRoads(map, m === 'traffic');
    setVisible(map, ['corridors', 'corridors-casing'], m === 'risk');
    if (map.getLayer('sel')) map.setPaintProperty('sel', 'line-color', m === 'traffic' ? FLOW_COLOR : RISK_COLOR);
    if (S.result) paintSelected();
  }
  function paintSelected() {
    const r = S.result.routes[S.sel];
    if (colour !== 'traffic' || !routeTraffic) { routeTraffic?.stop(); setData(map, 'sel', riskSegments(r)); return; }
    routeTraffic.setRoute(r.coords, r._cum || (r._cum = cumulativeKm(r.coords)), r.traffic?.sections);
    routeTraffic.start();
  }

  function installRoutesLayers() {
    setData(map, 'alts', fc());
    setData(map, 'sel', fc());
    setData(map, 'bridges', fc());
    addLayer(map, { id: 'alts-casing', type: 'line', source: 'alts', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 8, 'line-opacity': 0.9 } });
    addLayer(map, { id: 'alts', type: 'line', source: 'alts', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#6b7a99', 'line-width': 5, 'line-opacity': 0.85 } });
    addLayer(map, { id: 'sel-glow', type: 'line', source: 'sel', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#0f1f17', 'line-width': 16, 'line-opacity': 0.22, 'line-blur': 6 } });
    addLayer(map, { id: 'sel-casing', type: 'line', source: 'sel', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 10 } });
    addLayer(map, { id: 'sel', type: 'line', source: 'sel', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': RISK_COLOR, 'line-width': 6 } });
    addLayer(map, { id: 'bridges', type: 'circle', source: 'bridges', minzoom: 8, paint: { 'circle-radius': 3.5, 'circle-color': ['case', ['get', 'limit'], '#9b1c1c', '#ffffff'], 'circle-stroke-color': '#7a4fa0', 'circle-stroke-width': 1.5 } });
    map.on('click', 'alts', (e) => {
      const id = e.features[0]?.properties?.id;
      const i = S.result?.routes.findIndex((r) => r.id === id);
      if (i >= 0) selectRoute(i);
    });
    map.on('mouseenter', 'alts', () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', 'alts', () => (map.getCanvas().style.cursor = ''));
    map.on('click', 'alerts-fill', (e) => {
      if (map.queryRenderedFeatures(e.point, { layers: ['alts', 'sel'] }).length) return;
      const p = e.features[0].properties;
      new Popup({ offset: 6 }).setLngLat(e.lngLat).setHTML(`<div class="pop"><div class="k">${esc(p.sender || 'Official alert')} · ${esc(p.severity)}</div><div class="t">${esc(p.event)}</div><div class="d">${esc(p.headline)}</div></div>`).addTo(map);
    });
    map.on('contextmenu', (e) => pinMenu(e.lngLat));
    map.on('click', (e) => {
      if (S.result) return;
      const hits = map.queryRenderedFeatures(e.point, { layers: ['alerts-fill'].filter((l) => map.getLayer(l)) });
      if (!hits.length) pinMenu(e.lngLat);
    });
  }

  function pinMenu(ll) {
    const pop = new Popup({ offset: 6 }).setLngLat(ll).setHTML(`<div class="pop"><div class="k">${ll.lat.toFixed(4)}, ${ll.lng.toFixed(4)}</div><div class="row" style="flex-wrap:wrap;margin-top:8px"><button class="btn btn-sm" data-p="from">Start here</button><button class="btn btn-sm" data-p="to">Go here</button><button class="btn btn-sm" data-p="report">${icon('report', 'icon-sm')} Report</button></div></div>`).addTo(map);
    pop.getElement().querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', async () => {
      pop.remove();
      if (b.dataset.p === 'report') return openReport({ lat: ll.lat, lon: ll.lng, onDone: () => setTimeout(() => refreshHazards(true), 1500) });
      const label = (await reverse(ll.lat, ll.lng)) || 'Pinned location';
      S[b.dataset.p] = { lat: ll.lat, lon: ll.lng, label };
      S.result = null;
      renderForm();
      drawOD();
    }));
  }

  // ——— form ———
  function renderForm() {
    clearRoutes();
    actions.style.display = 'none';
    const recents = store.recents();
    const v = VEHICLES[S.vehicle];
    scroll.innerHTML = `
      <div class="panel-section">
        <div class="row" style="justify-content:space-between;margin-bottom:14px">
          <div><div class="eyebrow">Plan a route</div><h3 style="font-size:20px;margin-top:4px">Where are you headed?</h3></div>
          ${navigator.onLine ? '' : `<span class="badge badge-moderate">${icon('offline', 'icon-sm')} Offline</span>`}
        </div>
        <form class="planner-form" id="pform" autocomplete="off">
          <div class="od">
            <div class="od-row from"><span class="pin"></span><input id="f-from" placeholder="Start — town, landmark or GPS" value="${esc(S.from?.label || '')}"></div>
            <div class="od-row to"><span class="pin"></span><input id="f-to" placeholder="Destination" value="${esc(S.to?.label || '')}"></div>
            <button type="button" class="btn btn-icon btn-sm od-swap" id="swap" title="Swap">${icon('swap', 'icon-sm')}</button>
          </div>
          <div class="grid-2">
            <div class="field"><label>Vehicle</label><select class="input" id="f-veh">${Object.values(VEHICLES).map((x) => `<option value="${x.id}" ${x.id === S.vehicle ? 'selected' : ''}>${x.label}</option>`).join('')}</select></div>
            <div class="field"><label>Gross weight (t)</label><input class="input num" type="number" id="f-wt" min="0.5" max="60" step="0.5" value="${S.weightT}"></div>
          </div>
          <div class="grid-2">
            <div class="field"><label>Cargo</label><select class="input" id="f-cargo">${Object.values(CARGO).map((x) => `<option value="${x.id}" ${x.id === S.cargo ? 'selected' : ''}>${x.label}</option>`).join('')}</select></div>
            <div class="field"><label>Departure</label><select class="input" id="f-dep"><option value="now">Leave now</option><option value="later" ${S.departMode === 'later' ? 'selected' : ''}>Leave later…</option></select></div>
          </div>
          <div class="field" id="f-when-wrap" style="${S.departMode === 'later' ? '' : 'display:none'}"><label>Departure time (next 48 h)</label><input class="input" type="datetime-local" id="f-when"></div>
          <details class="more"><summary>${icon('chevronDown', 'icon-sm')} More options</summary>
            <div class="grid-2" style="margin-top:10px">
              <div class="field"><label>Diesel price ₹/L</label><input class="input num" type="number" id="f-fuel" min="40" max="200" step="0.5" value="${store.settings.fuelPrice}"></div>
              <div class="field"><label>Cargo window (h)</label><input class="input num" type="number" id="f-clock" min="1" max="240" placeholder="${CARGO[S.cargo].clockH || '—'}"></div>
            </div>
          </details>
          <button class="btn btn-primary btn-lg" type="submit" style="margin-top:6px">${icon('route', 'icon-sm')} Find resilient routes</button>
        </form>
      </div>
      <div class="panel-section">
        <div class="label" style="margin-bottom:10px">Popular runs</div>
        <div class="row-wrap">${QUICK_TRIPS.map(([a, b]) => `<button class="chip" data-q="${a}-${b}">${NODE_BY_ID[a].name} → ${NODE_BY_ID[b].name}</button>`).join('')}</div>
      </div>
      ${recents.length ? `<div class="panel-section"><div class="label" style="margin-bottom:6px">Recent</div>${recents.map((t, i) => `<div class="list-item" style="cursor:pointer" data-r="${i}"><span class="km">${icon('clock', 'icon-sm')}</span><div style="flex:1"><div class="t">${esc(t.from.label)} → ${esc(t.to.label)}</div><div class="d">${esc(VEHICLES[t.vehicle]?.label || '')} · ${ago(t.at)}</div></div>${icon('chevronRight', 'icon-sm')}</div>`).join('')}</div>` : ''}
      <div class="panel-section" style="border-bottom:0">
        <div class="adv info">${icon('info')}<div>Tip: right-click (or long-press) the map to start, end or report a hazard at any point. Everything here works without an account.</div></div>
      </div>`;
    attachPlaceInput($('#f-from', scroll), { onSelect: (p) => { S.from = p; drawOD(); } });
    attachPlaceInput($('#f-to', scroll), { onSelect: (p) => { S.to = p; drawOD(); } });
    $('#swap', scroll).addEventListener('click', () => { [S.from, S.to] = [S.to, S.from]; renderForm(); drawOD(); });
    $('#f-veh', scroll).addEventListener('change', (e) => { S.vehicle = e.target.value; S.weightT = VEHICLES[S.vehicle].gvw; $('#f-wt', scroll).value = S.weightT; });
    $('#f-wt', scroll).addEventListener('change', (e) => (S.weightT = +e.target.value));
    $('#f-cargo', scroll).addEventListener('change', (e) => { S.cargo = e.target.value; $('#f-clock', scroll).placeholder = CARGO[S.cargo].clockH || '—'; });
    const when = $('#f-when', scroll);
    const pad = (n) => String(n).padStart(2, '0');
    const local = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    when.min = local(new Date());
    when.max = local(new Date(Date.now() + 48 * 3600e3));
    when.value = local(new Date(S.departAt || Date.now() + 3 * 3600e3));
    $('#f-dep', scroll).addEventListener('change', (e) => { S.departMode = e.target.value; $('#f-when-wrap', scroll).style.display = S.departMode === 'later' ? '' : 'none'; });
    $$('[data-q]', scroll).forEach((b) => b.addEventListener('click', () => {
      const [a, z] = b.dataset.q.split('-').map((id) => NODE_BY_ID[id]);
      S.from = { label: a.name, lat: a.lat, lon: a.lon };
      S.to = { label: z.name, lat: z.lat, lon: z.lon };
      plan();
    }));
    $$('[data-r]', scroll).forEach((el) => el.addEventListener('click', () => {
      const t = recents[+el.dataset.r];
      Object.assign(S, { from: t.from, to: t.to, vehicle: t.vehicle, weightT: t.weightT, cargo: t.cargo });
      plan();
    }));
    $('#pform', scroll).addEventListener('submit', (e) => {
      e.preventDefault();
      S.departAt = S.departMode === 'later' ? new Date(when.value).getTime() : null;
      S.fuelPrice = +$('#f-fuel', scroll).value || 92;
      S.clockH = +$('#f-clock', scroll).value || null;
      store.saveSettings({ vehicle: S.vehicle, weightT: S.weightT, cargo: S.cargo, fuelPrice: S.fuelPrice });
      plan();
    });
  }

  // back to the whole trip: the planned routes, else start and destination, else the region
  function goHome() {
    // leave room for the traffic switch at the top left and the buttons on the right
    const w = window.innerWidth < 860 ? { top: 122, bottom: 26, left: 26, right: 62 } : { top: 118, bottom: 60, left: 70, right: 80 };
    if (S.result) map.fitBounds(lineBounds(S.result.routes.flatMap((r) => r.coords)), { padding: w, bearing: 0, pitch: 0, duration: 700 });
    else if (S.from && S.to) map.fitBounds(lineBounds([[S.from.lon, S.from.lat], [S.to.lon, S.to.lat]]), { padding: 80, maxZoom: 9, bearing: 0, pitch: 0, duration: 600 });
    else map.fitBounds(NER_BOUNDS, { padding: 40, bearing: 0, pitch: 0, duration: 700 });
  }
  const recentre = addRecentre(map, $('.map-stage', root), goHome);

  function drawOD() {
    odMarkers.forEach((m) => m.remove());
    odMarkers = [];
    for (const k of ['from', 'to']) {
      const p = S[k];
      if (!p) continue;
      const el = document.createElement('div');
      el.className = 'od-marker' + (k === 'to' ? ' to' : '');
      odMarkers.push(new Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map));
    }
    if (S.from && S.to && !S.result) { recentre.hide(); goHome(); }
    else if (S.from && !S.to) map.flyTo({ center: [S.from.lon, S.from.lat], zoom: 8 });
  }

  // ——— planning ———
  const tripUrl = (go) => `/plan?${new URLSearchParams({ from: placeParam(S.from), to: placeParam(S.to), v: S.vehicle, w: S.weightT, c: S.cargo, ...(go ? { go: '1' } : {}) })}`;
  function show(result) {
    S.result = result;
    S.sel = Math.max(0, result.routes.findIndex((r) => r.tags.includes('recommended')));
    S.pick = 'recommended';
    S.tab = 'overview';
    renderResults();
    drawRoutes();
  }
  async function plan() {
    if (!S.from || !S.to) return toast('Choose a start and a destination.', { type: 'err' });
    drawOD();
    history.replaceState({}, '', tripUrl(true)); // go=1: a refresh or theme switch brings the results back
    const stepsTxt = ['Finding road corridors (OSM + A*)', 'Profiling terrain, gradients & bridges', 'Timing weather along the route', 'Checking official alerts & driver reports', 'Ranking by time and risk'];
    scroll.innerHTML = `<div class="panel-section"><div class="eyebrow">Planning</div><h3 style="font-size:19px;margin:6px 0 14px">${esc(S.from.label)} → ${esc(S.to.label)}</h3><div class="loading-steps">${stepsTxt.map((t, i) => `<div class="ls ${i === 0 ? 'on' : ''}"><span class="b"></span>${t}</div>`).join('')}</div></div>`;
    let k = 0;
    const tick = setInterval(() => {
      const ls = $$('.ls', scroll);
      if (k < ls.length - 1) { ls[k].className = 'ls done'; ls[k].querySelector('.b').innerHTML = icon('check', 'icon-sm'); k++; ls[k].className = 'ls on'; }
    }, 1300);
    const body = { from: S.from, to: S.to, vehicle: S.vehicle, weightT: S.weightT, cargo: S.cargo, fuelPrice: S.fuelPrice || store.settings.fuelPrice, clockH: S.clockH || undefined, departAt: S.departAt ? new Date(S.departAt).toISOString() : undefined };
    let result;
    try {
      if (!navigator.onLine) throw Object.assign(new Error('offline'), { offline: true });
      result = await api.route(body);
    } catch (e) {
      if (e.status && e.status < 500) {
        clearInterval(tick);
        toast(e.message, { type: 'err', ms: 6000 });
        return renderForm();
      }
      try {
        result = await offlinePlan({ ...body, departAt: S.departAt });
        toast(e.offline ? 'Offline — planned on your device with the last known risk.' : 'Live planner unreachable — showing an on-device estimate.', { ms: 5000 });
      } catch (e2) {
        clearInterval(tick);
        toast(e2.message || 'Could not plan this trip.', { type: 'err' });
        return renderForm();
      }
    }
    clearInterval(tick);
    if (!alive) return;
    for (const r of result.routes) r.coords ||= decodePolyline(r.geometry);
    store.addRecent({ from: S.from, to: S.to, vehicle: S.vehicle, weightT: S.weightT, cargo: S.cargo });
    lastPlan = { url: tripUrl(true), at: Date.now(), result };
    show(result);
  }

  // ——— results ———
  function renderResults() {
    const R = S.result;
    const sel = R.routes[S.sel];
    scroll.innerHTML = `
      <div class="panel-section" style="padding-bottom:14px">
        <button class="btn btn-ghost btn-sm" id="edit" style="margin-left:-10px">${icon('left', 'icon-sm')} Edit trip</button>
        <h3 style="font-size:19px;margin-top:6px">${esc(R.request.from.label || S.from.label)} → ${esc(R.request.to.label || S.to.label)}</h3>
        <div class="muted" style="font-size:13px;margin-top:2px">Departs ${fmtDayTime(R.request.departAt)}</div>
        <div class="trip-ctl">
          <label><span>Vehicle</span><select id="r-veh">${Object.values(VEHICLES).map((x) => `<option value="${x.id}" ${x.id === R.request.vehicle ? 'selected' : ''}>${x.label}</option>`).join('')}</select></label>
          <label><span>Weight (t)</span><input id="r-wt" class="num" type="number" min="0.5" max="60" step="0.5" value="${R.request.weightT}"></label>
          <label><span>Cargo</span><select id="r-cargo">${Object.values(CARGO).map((x) => `<option value="${x.id}" ${x.id === (R.request.cargo || 'general') ? 'selected' : ''}>${x.label}</option>`).join('')}</select></label>
        </div>
        <div class="row-wrap" style="margin-top:10px">
          ${R.offline ? `<span class="badge badge-moderate">${icon('offline', 'icon-sm')} On-device estimate</span>` : `<span class="badge badge-low">${icon('radio', 'icon-sm')} Live · ${fmtTime(R.generated)}</span>`}
          ${!R.offline ? `<span class="badge badge-neutral">Traffic: ${R.trafficProvider === 'tomtom' ? 'TomTom live' : 'pattern model'}</span>` : ''}
          ${R.sources && Object.values(R.sources).some((x) => !x) ? `<span class="badge badge-moderate" title="${esc(Object.entries(R.sources).filter(([, x]) => !x).map(([k]) => k).join(', '))}">Some feeds delayed</span>` : ''}
        </div>
      </div>
      <div class="panel-section">
        ${pickerBlock(R)}
        ${closedNote(R, sel)}
        ${routeCard(sel, S.sel)}
        ${R.routes.length > 1 ? `<div class="label" style="margin:16px 0 6px">Other ways, also on the map</div>${R.routes.map((r, i) => (i === S.sel ? '' : otherRow(r, i, sel))).join('')}` : '<p class="muted" style="font-size:13px;margin-top:12px">This is the only sensible road between these places. Other roads were longer than 1.6 times this one or crossed a border.</p>'}
      </div>
      ${R.advisor && !R.routes[byTag('recommended')].closedKm ? advisorBlock(R) : ''}
      <div class="tabs" id="tabs">${['overview', 'hazards', 'weather', 'directions', 'bridges'].map((t) => `<button data-tab="${t}" class="${S.tab === t ? 'on' : ''}">${{ overview: 'Overview', hazards: `Hazards${sel.hazards.length ? ` (${sel.hazards.length})` : ''}`, weather: 'Weather', directions: 'Directions', bridges: `Bridges (${sel.bridges.count})` }[t]}</button>`).join('')}</div>
      <div id="tabbody"></div>`;
    // change vehicle, weight or cargo in place; the trip is re-planned straight away
    const replan = (patch) => { Object.assign(S, patch); store.saveSettings({ vehicle: S.vehicle, weightT: S.weightT, cargo: S.cargo }); plan(); };
    $('#r-veh', scroll).addEventListener('change', (e) => replan({ vehicle: e.target.value, weightT: VEHICLES[e.target.value].gvw }));
    $('#r-wt', scroll).addEventListener('change', (e) => replan({ weightT: Math.min(60, Math.max(0.5, +e.target.value || VEHICLES[S.vehicle].gvw)) }));
    $('#r-cargo', scroll).addEventListener('change', (e) => replan({ cargo: e.target.value }));
    $('#edit', scroll).addEventListener('click', () => { S.result = null; history.replaceState({}, '', tripUrl(false)); renderForm(); drawOD(); });
    $$('[data-i]', scroll).forEach((c) => c.addEventListener('click', () => selectRoute(+c.dataset.i)));
    $$('[data-pick]', scroll).forEach((b) => b.addEventListener('click', () => selectRoute(byTag(b.dataset.pick), b.dataset.pick)));
    $$('[data-tab]', scroll).forEach((b) => b.addEventListener('click', () => { S.tab = b.dataset.tab; $$('[data-tab]', scroll).forEach((x) => x.classList.toggle('on', x === b)); renderTab(); }));
    $('#adv-apply', scroll)?.addEventListener('click', () => {
      S.departMode = 'later';
      S.departAt = R.advisor.best.departAt;
      plan();
    });
    renderTab();
    renderActions();
  }

  function advisorBlock(R) {
    const a = R.advisor;
    const better = a.best.offsetH > 0;
    return `<div class="panel-section">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap"><div class="label">${icon('calClock', 'icon-sm')} Departure advisor</div>${better ? `<span class="badge badge-low">Better window found</span>` : `<span class="badge badge-neutral">Now is fine</span>`}</div>
      <p style="font-size:13.5px;margin:8px 0 6px">${esc(a.message)}</p>
      ${advisorChart(a.slots, a.best)}
      ${better ? `<button class="btn btn-sm" id="adv-apply" style="margin-top:8px">${icon('clock', 'icon-sm')} Plan for ${fmtDayTime(a.best.departAt)}</button>` : ''}
    </div>`;
  }

  // ——— Balanced / Fastest / Safest ———
  const PICKS = [['recommended', 'Balanced'], ['fastest', 'Fastest'], ['safest', 'Safest']];
  const byTag = (t) => Math.max(0, S.result.routes.findIndex((r) => r.tags.includes(t)));
  const names = (r) => PICKS.filter(([t]) => r.tags.includes(t)).map(([, n]) => n);
  function pickerBlock(R) {
    const rec = R.routes[byTag('recommended')], both = names(rec).slice(1).map((x) => x.toLowerCase());
    return `<div class="picks" role="group" aria-label="Choose a route">${PICKS.map(([t, n]) => { const r = R.routes[byTag(t)]; return `<button type="button" data-pick="${t}" class="${S.pick === t ? 'on' : ''}" aria-pressed="${S.pick === t}"><b>${n}</b>${t === 'recommended' && !r.closedKm ? '<em>Recommended</em>' : ''}<span class="num">${fmtDur(r.etaMin)}</span><span>Risk ${r.score}</span></button>`; }).join('')}</div>
      ${both.length && !rec.closedKm ? `<p class="pick-note">${both.length === 2 ? 'One road wins all three right now: it is both the fastest and the safest.' : `The balanced road is also the ${both[0]} one right now.`}</p>` : ''}`;
  }
  /** A closed stretch comes before everything else on the panel. */
  function closedNote(R, r) {
    if (!r.closedKm) return '';
    const where = r.closures.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)), list = where.length > 1 ? `${where.slice(0, -1).join(', ')} and ${where.at(-1)}` : where[0];
    return `<div class="adv danger" role="alert" style="margin:12px 0">${icon('blocked')}<div><b>Road reported closed at km ${list}</b> (${r.closedKm} km in all, from TomTom). ${R.routes.every((x) => x.closedKm || x.blocked) ? 'Every road we found has a closed stretch, so ask locally before you set off.' : 'Another road below is open.'}</div></div>`;
  }
  const compare = (r, base) => {
    const dt = Math.round(r.etaMin - base.etaMin), dr = r.score - base.score;
    return `${Math.abs(dt) < 3 ? 'Same time' : `${fmtDur(Math.abs(dt))} ${dt > 0 ? 'longer' : 'quicker'}`}, ${Math.abs(dr) < 2 ? 'similar risk' : `${dr > 0 ? 'higher' : 'lower'} risk (${r.score})`}`;
  };
  function otherRow(r, i, base) {
    const n = names(r);
    return `<button type="button" class="other" data-i="${i}"><span><b>${n.length ? n.join(' · ') + ': ' : ''}${esc(r.name)}</b><small>${r.blocked ? 'Road reported blocked. ' : ''}${r.closedKm ? 'Part of this road is reported closed. ' : ''}${r.bridges.violations.length ? 'Bridge limit below your weight. ' : ''}${compare(r, base)}</small></span><span class="num">${fmtDur(r.etaMin)}</span></button>`;
  }

  function routeCard(r, i) {
    const eta = r.etaMin;
    return `<div class="route-card ${i === S.sel ? 'sel' : ''}" data-i="${i}">
      <span class="swatch" style="background:${i === S.sel ? 'var(--coral)' : 'var(--line-2)'}"></span>
      <div class="tags">${r.tags.map((t) => TAG_LABEL[t] ? `<span class="badge ${TAG_LABEL[t][1]}">${t === 'recommended' && r.closedKm ? 'Balanced' : TAG_LABEL[t][0]}</span>` : '').join('')}</div>
      <div class="nm">${esc(r.name)}</div>
      <div class="kpis">
        <div class="kpi"><div class="v">${Math.floor(eta / 60)}<small>h</small> ${String(Math.round(eta % 60)).padStart(2, '0')}<small>m</small></div><div class="l">ETA · arrive ${fmtTime(r.arrival)}</div></div>
        <div class="kpi"><div class="v">${Math.round(r.distanceKm)}<small>km</small></div><div class="l">Distance</div></div>
        <div class="kpi"><div class="v" style="color:${riskHex(r.score)}">${r.score}<small>/100</small></div><div class="l">Risk score</div></div>
      </div>
      <div class="foot">
        <span>${icon('fuel', 'icon-sm')} ${inr(r.fuel.cost)} <span class="muted">· ${r.fuel.litres} L</span></span>
        <span>${icon('mountain', 'icon-sm')} ${r.terrain.ascent.toLocaleString('en-IN')} m climb</span>
        ${r.closedKm ? '' : `<span class="badge badge-${r.risk.id}">${r.risk.label}</span>`}
      </div>
    </div>`;
  }

  /** How today's traffic compares with the usual for this hour, and where it is slow. */
  function trafficNote(r) {
    const t = r.traffic;
    if (t?.provider !== 'tomtom' || t.liveMin == null) return '';
    const d = t.liveMin - t.typicalMin, soon = S.result.request.departAt - Date.now() < 10 * 60e3;
    const than = Math.abs(d) < 3 ? 'about the usual for this hour' : `${fmtDur(Math.abs(d))} ${d > 0 ? 'slower' : 'quicker'} than usual for this hour`;
    const jams = (t.sections || []).filter((x) => x.delayMin >= 1).sort((a, b) => b.delayMin - a.delayMin).slice(0, 3);
    return `<div class="adv ${d >= 10 || jams.length ? 'warn' : 'info'}" style="margin-top:10px">${icon('activity')}<div>Traffic ${soon ? 'right now is' : 'is expected to be'} ${than}.${jams.map((j) => ` Slow at km ${Math.round(j.fromKm)}${Math.round(j.toKm) > Math.round(j.fromKm) ? `–${Math.round(j.toKm)}` : ''}: +${Math.round(j.delayMin)} min${j.speed ? ` at ${Math.round(j.speed)} km/h` : ''}.`).join('')}</div></div>`;
  }

  /** What is adding risk, and what was checked and found clear, each with the measured value behind it. */
  function riskBlock(r) {
    const C = r.components || {}, w = r.conditions, src = S.result.sources || {};
    if (!w || !Object.keys(C).length) return '';
    const hills = r.terrain.hillKm, km = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`), mm = `${Math.round(w.rain24)} mm of rain in 24 h`;
    const alerts = r.hazards.filter((x) => x.kind === 'official').length, reports = r.hazards.filter((x) => x.kind === 'crowd').length;
    const F = {
      landslide: ['Landslides', `${mm} on slopes`, !hills ? 'Flat road, no slopes to slip' : w.rain24 < 2.5 ? 'No rain on the slopes' : `Only ${mm}`],
      flood: ['Flooding', `${mm} on low ground`, w.rain24 < 2.5 ? 'No rain expected' : `${mm}, below flood level`],
      visibility: ['Fog and visibility', `Down to ${km(w.visibility ?? 0)}`, w.visibility == null ? null : `You can see at least ${km(w.visibility)}`],
      wind: ['Wind', `Gusts up to ${Math.round(w.gust ?? 0)} km/h`, w.gust == null ? null : `Gusts only up to ${Math.round(w.gust)} km/h`],
      terrain: ['Hill road', `${hills} km of hills, up to ${r.terrain.maxGrade}% steep`, `Steepest slope is ${r.terrain.maxGrade}%`],
      night: ['Driving hills at night', `${w.nightHillKm || 'Some'} km of hills after dark`, hills ? 'You pass the hills in daylight' : 'No hills on this road'],
      official: ['Official warnings', `${alerts || 'A'} warning${alerts === 1 ? '' : 's'} on this road`, src.official === false ? null : 'None for this road'],
      crowd: ['Driver reports', `${reports || 'A'} report${reports === 1 ? '' : 's'} on this road`, src.crowd === false ? null : 'Nobody has reported a problem'],
      quake: ['Recent earthquakes', 'Strong shaking nearby in the last 3 days', src.quakes === false ? null : 'No strong ones nearby in 3 days'],
    };
    const word = (v) => (v < 10 ? 'Slight' : v < 25 ? 'Low' : v < 45 ? 'Medium' : v < 65 ? 'High' : 'Severe');
    const on = [], clear = [], unknown = [];
    for (const [k, [name, why, ok]] of Object.entries(F)) { const v = C[k]?.peak ?? 0; if (v >= 1) on.push([v, name, why]); else (ok == null ? unknown : clear).push([name, ok]); }
    on.sort((a, b) => b[0] - a[0]);
    return `<div class="panel-section">
      <div class="label">What is adding risk</div>
      <p class="muted" style="font-size:13px;margin:4px 0 8px">${on.length ? 'Shown at the worst point of the road, from 0 (no effect) to 100 (severe).' : `Nothing right now. All ${clear.length} checks came back clear.`}</p>
      ${on.map(([v, n, why]) => `<div class="risk-row"><div><b>${n}</b><small>${esc(why)}</small></div><div class="meter"><span style="width:${Math.max(3, v)}%;background:${riskHex(v)}"></span></div><span class="risk-word">${word(v)} <span class="num">${v}</span></span></div>`).join('')}
      ${unknown.map(([n]) => `<div class="risk-ok unknown">${icon('alert', 'icon-sm')}<b>${n}</b><span>No data right now, so this was not checked</span></div>`).join('')}
      ${clear.length ? `<div class="label" style="margin:${on.length || unknown.length ? 14 : 4}px 0 4px">Checked and clear</div>${clear.map(([n, ok]) => `<div class="risk-ok">${icon('check', 'icon-sm')}<b>${n}</b><span>${esc(ok)}</span></div>`).join('')}` : ''}
    </div>`;
  }

  function renderTab() {
    const r = S.result.routes[S.sel];
    const el = $('#tabbody', scroll);
    if (S.tab === 'overview') {
      el.innerHTML = `
        <div class="panel-section">${r.advisories.length ? r.advisories.map((a) => `<div class="adv ${a.level}">${icon({ warn: 'alert', danger: 'blocked', ok: 'ok', info: 'info' }[a.level] || 'info')}<div>${esc(a.text)}</div></div>`).join('') : r.closedKm ? `<div class="adv info">${icon('info')}<div>Apart from the closed stretch, no significant hazards are expected for your departure time.</div></div>` : `<div class="adv ok">${icon('ok')}<div>No significant hazards expected on this route for your departure time.</div></div>`}</div>
        <div class="panel-section">
          <div class="label" style="margin-bottom:8px">Time breakdown</div>
          <div style="display:grid;gap:6px;font-size:13.5px">
            <div class="row" style="justify-content:space-between"><span class="muted">Driving on a clear road</span><span class="num">${fmtDur(r.breakdown.drive)}</span></div>
            <div class="row" style="justify-content:space-between"><span class="muted">Weather slow-down</span><span class="num">+${fmtDur(r.breakdown.weather)}</span></div>
            <div class="row" style="justify-content:space-between"><span class="muted">Traffic${r.traffic?.provider === 'tomtom' ? ' (live, TomTom)' : ' (estimate)'}</span><span class="num">+${fmtDur(r.breakdown.traffic)}</span></div>
            <div class="row" style="justify-content:space-between"><span class="muted">Reported incidents</span><span class="num">+${fmtDur(r.breakdown.reports)}</span></div>
            <div class="row" style="justify-content:space-between;border-top:1px solid var(--line);padding-top:6px;font-weight:600"><span>Total</span><span class="num">${fmtDur(r.etaMin)}</span></div>
          </div>
          ${trafficNote(r)}
        </div>
        ${r.profile?.length ? `<div class="panel-section"><div class="row" style="justify-content:space-between"><div class="label">Elevation & risk profile</div><span class="muted num" style="font-size:12px" id="prof-read">${r.terrain.maxElev.toLocaleString('en-IN')} m max · ${r.terrain.maxGrade}% max grade</span></div><div style="margin-top:8px" id="prof">${profileChart(r.profile)}</div><div class="muted" style="font-size:12px">Band below the profile = risk when you pass. Blue ticks = rain at time of passage.</div></div>` : ''}
        ${riskBlock(r)}
        <div class="panel-section" style="border-bottom:0">
          <div class="grid-3" style="font-size:13px">
            <div><div class="label">Diesel</div><div class="num" style="font-size:17px">${r.fuel.litres} L</div><div class="muted">${inr(r.fuel.cost)} @ ₹${r.fuel.price}</div></div>
            <div><div class="label">CO₂</div><div class="num" style="font-size:17px">${r.fuel.co2kg.toLocaleString('en-IN')} kg</div><div class="muted">tank-to-wheel</div></div>
            <div><div class="label">Hill road</div><div class="num" style="font-size:17px">${r.terrain.hillKm} km</div><div class="muted">${r.terrain.steepKm || 0} km steep</div></div>
          </div>
        </div>`;
      const svg = $('#prof svg', el);
      if (svg) bindProfileHover(svg, r.profile, (km, p) => {
        const read = $('#prof-read', el);
        if (km == null) { read.textContent = `${r.terrain.maxElev.toLocaleString('en-IN')} m max · ${r.terrain.maxGrade}% max grade`; hoverMarker(null); return; }
        read.textContent = `km ${Math.round(km)} · ${p[1]} m · risk ${p[2]} · ${fmtTime(S.result.request.departAt + p[4] * 60e3)}`;
        hoverMarker(pointAtKm(r.coords, r._cum || (r._cum = cumulativeKm(r.coords)), km * (r._cum.at(-1) / r.profile.at(-1)[0])));
      });
    } else if (S.tab === 'hazards') {
      el.innerHTML = `<div class="panel-section">${r.hazards.length ? r.hazards.map((h) => `<div class="list-item" data-ll="${h.lon},${h.lat}" style="cursor:pointer"><span class="km">km ${h.km}</span><div style="flex:1"><div class="t">${esc(h.title)}</div><div class="d">${esc(h.source)}${h.severity ? ' · ' + esc(h.severity) : ''}${h.t ? ' · when you pass ' + fmtTime(h.t) : ''}${h.confidence ? ` · ${Math.round(h.confidence * 100)}% confidence` : ''}</div>${h.detail ? `<div class="d" style="margin-top:4px">${esc(h.detail)}</div>` : ''}</div></div>`).join('') : `<div class="empty">${icon('shield')}No official alerts or driver reports on this route right now.</div>`}</div>
        <div class="panel-section" style="border-bottom:0"><button class="btn btn-sm" id="rep-here">${icon('report', 'icon-sm')} Report something on this route</button></div>`;
      $$('[data-ll]', el).forEach((x) => x.addEventListener('click', () => { map.flyTo({ center: x.dataset.ll.split(',').map(Number), zoom: 11 }); recentre.away(); }));
      $('#rep-here', el).addEventListener('click', reportAtMe);
    } else if (S.tab === 'weather') {
      el.innerHTML = r.checkpoints.length ? `<div class="panel-section"><div class="label" style="margin-bottom:10px">Weather when you pass each point</div><div class="timeline">${r.checkpoints.map((c) => `<div class="tl"><div class="time">${fmtTime(c.t)}</div><div class="place">${esc(c.place || 'km ' + c.km)}</div><div class="w">${icon(c.rain >= 2.5 ? 'rain' : c.vis != null && c.vis < 1000 ? 'fog' : 'sun', 'icon-sm')}${esc(c.label || '—')}</div><div class="muted num" style="font-size:11.5px;margin-top:2px">${c.rain} mm/h · ${c.rain24} mm/24h${c.temp != null ? ` · ${Math.round(c.temp)}°` : ''}</div><div style="margin-top:6px"><span class="badge badge-${riskId(c.risk)}">risk ${c.risk}</span></div></div>`).join('')}</div></div><div class="panel-section muted" style="font-size:12.5px;border-bottom:0">Hourly forecast from Open-Meteo (best-match global & regional models), sampled at the exact hour your vehicle reaches each checkpoint.</div>` : `<div class="empty">${icon('offline')}Weather timing needs a connection. Re-plan when you have signal.</div>`;
    } else if (S.tab === 'directions') {
      el.innerHTML = `<div class="panel-section">${r.steps.map((s) => `<div class="list-item"><span class="km">${icon(maneuverIcon(s.type, s.mod), 'icon-sm')}</span><div style="flex:1"><div class="t">${esc(instruction(s))}</div><div class="d">${s.dist ? fmtKm(s.dist / 1000) : ''}</div></div></div>`).join('')}</div>`;
    } else if (S.tab === 'bridges') {
      const b = r.bridges;
      el.innerHTML = `<div class="panel-section">
        <div class="grid-3" style="font-size:13px"><div><div class="label">On route</div><div class="num" style="font-size:20px">${b.count}</div></div><div><div class="label">Load-rated</div><div class="num" style="font-size:20px">${b.rated}</div></div><div><div class="label">Over your limit</div><div class="num" style="font-size:20px;color:${b.violations.length ? 'var(--sev)' : 'inherit'}">${b.violations.length}</div></div></div>
        ${b.violations.map((x) => `<div class="adv danger" style="margin-top:10px">${icon('bridge')}<div><strong>${esc(x.name || 'Bridge')}</strong> at km ${Math.round(x.km)} — limit ${x.limitT} t (${esc(x.source)})</div></div>`).join('')}
        <p class="muted" style="font-size:12.5px;margin-top:12px">Bridges come from OpenStreetMap; most have no published load rating, so always obey posted signs. Drivers can report a bridge restriction with its posted limit and it will be enforced for heavier vehicles.</p>
      </div>
      <div class="panel-section" style="border-bottom:0">${b.list.filter((x) => x[5]).slice(0, 60).map((x) => `<div class="list-item"><span class="km">km ${Math.round(x[0])}</span><div style="flex:1"><div class="t">${esc(x[5])}</div><div class="d">${x[4] ? `Limit ${x[4]} t` : 'No load rating in OSM'}</div></div></div>`).join('') || '<div class="muted" style="font-size:13px">No named bridges on this route.</div>'}</div>`;
    }
  }

  let hoverM = null;
  function hoverMarker(p) {
    if (!p) { hoverM?.remove(); hoverM = null; return; }
    if (!hoverM) { const el = document.createElement('div'); el.className = 'od-marker'; el.style.borderColor = 'var(--coral)'; el.style.width = el.style.height = '14px'; el.style.borderWidth = '3px'; hoverM = new Marker({ element: el }).setLngLat(p).addTo(map); }
    else hoverM.setLngLat(p);
  }

  function renderActions() {
    const r = S.result.routes[S.sel];
    actions.style.display = '';
    actions.innerHTML = `
      <button class="btn btn-primary btn-lg" id="a-drive">${icon('nav', 'icon-sm')} Start driving</button>
      <button class="btn btn-lg btn-icon" id="a-share" title="Share route">${icon('share')}</button>
      <a class="btn btn-lg btn-icon" id="a-gmaps" title="Open in Google Maps" target="_blank" rel="noopener">${icon('ext')}</a>`;
    $('#a-drive', actions).addEventListener('click', async () => {
      const { startNavigation } = await import('./navigate.js');
      startNavigation({ route: r, request: S.result.request, colour, onReplan: async (pos) => {
        const body = { ...S.result.request, from: { lat: pos.lat, lon: pos.lon, label: 'Current position' }, to: S.result.request.to, departAt: undefined };
        try { const res = navigator.onLine ? await api.route(body) : await offlinePlan(body); const nr = res.routes[0]; nr.coords ||= decodePolyline(nr.geometry); return nr; }
        catch { const res = await offlinePlan(body); return res.routes[0]; }
      } });
    });
    $('#a-share', actions).addEventListener('click', async () => {
      const url = `${location.origin}/plan?${new URLSearchParams({ from: placeParam(S.from), to: placeParam(S.to), v: S.vehicle, w: S.weightT, c: S.cargo, go: '1' })}`;
      const text = `${S.from.label} → ${S.to.label}: ${r.name}, ${fmtDur(r.etaMin)}, ${Math.round(r.distanceKm)} km, risk ${r.score}/100 (${r.risk.label}).`;
      if (navigator.share) navigator.share({ title: 'ResiliRoute trip', text, url }).catch(() => {});
      else { await navigator.clipboard?.writeText(`${text}\n${url}`); toast('Trip link copied.', { type: 'ok' }); }
    });
    const c = r.coords;
    const cum = r._cum || (r._cum = cumulativeKm(c));
    const vias = [0.2, 0.4, 0.6, 0.8].map((f) => pointAtKm(c, cum, cum.at(-1) * f)).map((p) => `${p[1].toFixed(5)},${p[0].toFixed(5)}`).join('|');
    $('#a-gmaps', actions).href = `https://www.google.com/maps/dir/?api=1&origin=${S.from.lat},${S.from.lon}&destination=${S.to.lat},${S.to.lon}&waypoints=${encodeURIComponent(vias)}&travelmode=driving`;
  }

  function selectRoute(i, pick) {
    S.sel = i;
    S.pick = pick || PICKS.find(([t]) => S.result.routes[i].tags.includes(t))?.[0] || null;
    const y = scroll.scrollTop;
    renderResults();
    scroll.scrollTop = y;
    drawRoutes(false);
  }

  // ——— map drawing ———
  function riskSegments(r) {
    const cum = r._cum || (r._cum = cumulativeKm(r.coords));
    const feats = [];
    let cur = null;
    for (let i = 1; i < r.coords.length; i++) {
      const km = (cum[i - 1] + cum[i]) / 2;
      const risk = r.riskKm[Math.min(r.riskKm.length - 1, Math.floor(km / r.stepKm))] ?? 0;
      const bucket = Math.round(risk / 5) * 5;
      if (!cur || cur.properties.risk !== bucket) {
        cur = { type: 'Feature', properties: { risk: bucket }, geometry: { type: 'LineString', coordinates: [r.coords[i - 1]] } };
        feats.push(cur);
      }
      cur.geometry.coordinates.push(r.coords[i]);
    }
    return fc(feats);
  }

  function drawRoutes(fit = true) {
    if (!map.getSource('alts')) return map.ready.then(() => setTimeout(() => drawRoutes(fit), 50));
    const R = S.result;
    const sel = R.routes[S.sel];
    setData(map, 'alts', fc(R.routes.filter((_, i) => i !== S.sel).map((r) => ({ type: 'Feature', properties: { id: r.id }, geometry: { type: 'LineString', coordinates: r.coords } }))));
    paintSelected();
    drawLabels(R);
    setData(map, 'bridges', fc((sel.bridges.list || []).map((b) => ({ type: 'Feature', properties: { limit: !!(b[4] && b[4] < R.request.weightT), name: b[5] || 'Bridge' }, geometry: { type: 'Point', coordinates: [b[1], b[2]] } }))));
    setVisible(map, 'bridges', S.layers.bridges);
    if (map.getLayer('corridors')) { map.setPaintProperty('corridors', 'line-opacity', 0.18); map.setPaintProperty('corridors-casing', 'line-opacity', 0.2); }
    if (fit) { recentre.hide(); goHome(); }
  }

  /** A clickable time bubble on each route, placed where that road is furthest from the others. */
  let labels = [];
  function drawLabels(R) {
    labels.forEach((m) => m.remove());
    const pts = R.routes.map((r) => { const cum = r._cum || (r._cum = cumulativeKm(r.coords)); return Array.from({ length: 40 }, (_, k) => pointAtKm(r.coords, cum, cum.at(-1) * (0.15 + (0.7 * k) / 39))); });
    const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
    labels = R.routes.map((r, i) => {
      let at = pts[i][20], best = -1;
      if (R.routes.length > 1) for (const p of pts[i]) { const m = Math.min(...pts.flatMap((o, j) => (j === i ? [] : o.map((q) => d2(p, q))))); if (m > best) { best = m; at = p; } }
      const el = document.createElement('button'), n = names(r);
      el.type = 'button';
      el.className = `rt-label${i === S.sel ? ' on' : ''}${r.blocked || r.closedKm ? ' blocked' : ''}`;
      el.innerHTML = `${r.blocked ? '<b>Blocked</b>' : r.closedKm ? '<b>Road closed</b>' : n.length ? `<b>${n.length === 3 ? 'Balanced · Fastest · Safest' : n.join(' · ')}</b>` : ''}<span class="num">${fmtDur(r.etaMin)}</span>`;
      el.addEventListener('click', (e) => { e.stopPropagation(); selectRoute(i); });
      const m = new Marker({ element: el, anchor: 'bottom', offset: [0, -8] }).setLngLat(at).addTo(map);
      if (i === S.sel) el.style.zIndex = 3;
      return m;
    });
  }

  function clearRoutes() {
    routeTraffic?.stop();
    labels.forEach((m) => m.remove());
    labels = [];
    if (!map.getSource('alts')) return;
    if (map.getLayer('corridors')) { map.setPaintProperty('corridors', 'line-opacity', 0.55); map.setPaintProperty('corridors-casing', 'line-opacity', 0.85); }
    setData(map, 'alts', fc());
    setData(map, 'sel', fc());
    setData(map, 'bridges', fc());
    hoverMarker(null);
  }

  // ——— map tools ———
  $('#t-layers', root).addEventListener('click', (e) => {
    const existing = $('.layers-pop', root);
    if (existing) { existing.remove(); return; }
    const pop = document.createElement('div');
    pop.className = 'layers-pop';
    const L = [
      ['alerts', 'Official alert areas'], ['reports', 'Driver reports & events'],
      ['radar', 'Rain radar (RainViewer)'], ['bridges', 'Bridges on route'],
    ];
    pop.innerHTML = `<div class="ttl">Layers</div>${L.map(([k, l]) => `<label><input type="checkbox" data-l="${k}" ${S.layers[k] ? 'checked' : ''}> ${l}</label>`).join('')}`;
    $('.map-stage', root).appendChild(pop);
    pop.addEventListener('change', async (ev) => {
      const k = ev.target.dataset.l;
      S.layers[k] = ev.target.checked;
      await applyLayer(k);
    });
  });
  let radarTime = null;
  async function applyLayer(k) {
    const on = S.layers[k];
    if (k === 'alerts') setVisible(map, ['alerts-fill', 'alerts-line'], on);
    if (k === 'reports') hzLayer.show(on);
    if (k === 'bridges') setVisible(map, 'bridges', on);
    if (k === 'radar') {
      if (on && !map.getSource('radar')) radarTime = await installRadar(map);
      setVisible(map, 'radar', on);
      $('#banner', root).innerHTML = on && radarTime ? `<div class="map-banner">${icon('radar', 'icon-sm')} Rain radar · ${fmtTime(radarTime)} IST</div>` : '';
    }
  }

  async function myPosition() {
    const pos = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 12000 }));
    return { lat: pos.coords.latitude, lon: pos.coords.longitude };
  }
  $('#t-locate', root).addEventListener('click', async () => {
    try {
      const p = await myPosition();
      meMarker?.remove();
      const el = document.createElement('div'); el.className = 'me-marker';
      meMarker = new Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map);
      map.flyTo({ center: [p.lon, p.lat], zoom: 11 });
      recentre.away();
    } catch { toast('Location unavailable — allow location access in your browser.', { type: 'err' }); }
  });
  async function reportAtMe() {
    try {
      const p = await myPosition();
      openReport({ ...p, onDone: () => setTimeout(() => refreshHazards(true), 1500) });
    } catch {
      toast('Turn on location to report at your position — or right-click the map to report anywhere.', { type: 'err', ms: 5000 });
    }
  }
  $('#t-report', root).addEventListener('click', reportAtMe);

  // ——— start ———
  renderForm();
  map.ready.then(drawOD);
  if (S.from && S.to && params.get('go') === '1') {
    // the same trip planned moments ago (theme switch, back button): show it again without a new request
    if (lastPlan && lastPlan.url === tripUrl(true) && Date.now() - lastPlan.at < 5 * 60e3) show(lastPlan.result);
    else plan();
  }

  return () => { alive = false; clearInterval(hzTimer); hzLayer.clear(); map.remove(); };
}

export function instruction(s) {
  const road = s.ref && s.name ? `${s.name} (${s.ref})` : s.name || s.ref || '';
  const on = road ? ` onto ${road}` : '';
  switch (s.type) {
    case 'depart': return `Head ${s.mod || 'out'}${road ? ' on ' + road : ''}`;
    case 'arrive': return `Arrive at destination${road ? ' — ' + road : ''}`;
    case 'roundabout': case 'rotary': return `At the roundabout take exit ${s.exit || ''}${on}`;
    case 'merge': return `Merge${on}`;
    case 'fork': return `Keep ${s.mod.replace('slight ', '')} at the fork${on}`;
    case 'on ramp': return `Take the ramp${on}`;
    case 'off ramp': return `Take the exit${on}`;
    case 'end of road': return `At the end of the road turn ${s.mod}${on}`;
    case 'continue': return s.mod === 'straight' || !s.mod ? `Continue${road ? ' on ' + road : ''}` : `Continue ${s.mod}${on}`;
    case 'new name': return `Continue${road ? ' on ' + road : ''}`;
    default: return s.mod ? `Turn ${s.mod}${on}` : `Continue${on}`;
  }
}
