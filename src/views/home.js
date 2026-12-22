import { icon } from '../lib/icons.js';
import { api, loadNetwork } from '../lib/api.js';
import { attachPlaceInput } from '../lib/placeInput.js';
import { createMap, addRecentre, installCorridors, corridorFeatures, setData, installAlerts, alertFeatures } from '../map/map.js';
import { HazardLayer } from '../map/markers.js';
import { QUICK_TRIPS, NODE_BY_ID } from '../../shared/places.js';
import { store } from '../lib/store.js';
import { VEHICLES } from '../../shared/risk.js';
import { REPO_URL, NER_BOUNDS } from '../lib/config.js';
import { esc, ago } from '../lib/format.js';
import { toast } from '../lib/ui.js';
import { reliefHTML, mountRelief } from './relief.js';

const STEPS = [
  ['Data collection', 'Hourly weather for 72 h back and 72 h ahead, official CAP alerts, satellite-detected events, earthquakes and driver reports.', 'Open-Meteo · NDMA SACHET · NASA EONET · GDACS · USGS'],
  ['Study zone & network', '38 strategic corridors, 4,841 km of NH roads with real geometry, 1-km elevation, gradient, curvature and 10,978 mapped bridges.', 'OpenStreetMap · SRTM terrain'],
  ['Cost / risk model', 'Rain intensity–duration triggers × terrain susceptibility, learned against 12 years of rainfall climatology per corridor.', 'Caine ID threshold · NASA POWER 2014–25'],
  ['Route optimisation', 'A* over the corridor graph proposes alternatives; every kilometre is then priced for the hour you will actually be there.', 'A* · generalised link cost'],
  ['Dynamic update', 'Link costs refresh continuously as alerts, rain and driver reports change. A history snapshot is recorded every hour.', 'Live corridor board · GitHub Actions'],
  ['Driver applications', 'Turn-by-turn voice guidance, hazard reporting, offline routing in dead zones and a dead-man switch for stranded vehicles.', 'PWA · Web Speech · Geolocation'],
];

const VEHICLE_PICKS = [['car', 'Car', 'car'], ['lcv', 'Light truck', 'package'], ['truck', '2-axle truck', 'truck'], ['multi', 'Multi-axle', 'truck'], ['tanker', 'Tanker', 'fuel'], ['bus', 'Bus', 'bus']];

export async function mount(root) {
  const veh = { id: VEHICLES[store.settings.vehicle] ? store.settings.vehicle : 'truck', weightT: store.settings.weightT };
  root.innerHTML = `
  <div class="home">
    <section class="wrap hero">
      <div style="display:flex;flex-direction:column;justify-content:center">
        <div class="hero-meta">
          <span class="badge badge-neutral">North Eastern Region</span>
          <span class="badge badge-neutral" id="hero-live">${icon('radio', 'icon-sm')} Connecting…</span>
        </div>
        <h1>Move what matters.<br><span class="accent">Safely.</span></h1>
        <p class="lede">Route essential cargo through the North East with terrain-aware guidance, live disaster intelligence and offline resilience — so every driver knows what is ahead before the next hairpin.</p>
        <form class="hero-search" id="hero-form" autocomplete="off">
          <div class="slot"><span class="glyph">${icon('dot', 'icon-sm')}</span><div style="min-width:0;flex:1"><small>Starting from</small><input id="h-from" placeholder="Guwahati, Assam" /></div></div>
          <div class="slot"><span class="glyph" style="color:var(--coral)">${icon('pin', 'icon-sm')}</span><div style="min-width:0;flex:1"><small>Destination</small><input id="h-to" placeholder="Imphal, Manipur" /></div></div>
          <button class="btn btn-primary btn-lg" type="submit">Find live routes ${icon('nav', 'icon-sm')}</button>
          <fieldset class="veh-pick">
            <legend>Vehicle</legend>
            ${VEHICLE_PICKS.map(([id, label, ic]) => `<label><input type="radio" name="veh" value="${id}" ${id === veh.id ? 'checked' : ''}><span>${icon(ic, 'icon-sm')}${label}</span></label>`).join('')}
            <span class="veh-wt"><label for="h-wt">Loaded weight</label><input id="h-wt" class="num" type="number" min="0.5" max="60" step="0.5" value="${veh.weightT}"> t</span>
          </fieldset>
        </form>
        <div class="quick"><span class="label">Popular runs</span>${QUICK_TRIPS.map(([a, b]) => `<button class="chip" data-q="${a}-${b}">${NODE_BY_ID[a].name} → ${NODE_BY_ID[b].name}</button>`).join('')}</div>
      </div>
      <div class="hero-map">
        <div class="map" id="hero-map"></div>
        <div class="overlay-card" id="hero-card">
          <div class="eyebrow">Live corridor network</div>
          <div style="font-weight:600;margin-top:4px">Loading live risk…</div>
        </div>
        <div class="legend">
          <span class="chip"><span class="risk-dot" style="background:#3d8b57"></span>Open</span>
          <span class="chip"><span class="risk-dot" style="background:#cf8d22"></span>Caution</span>
          <span class="chip"><span class="risk-dot" style="background:#d4552b"></span>High</span>
          <span class="chip"><span class="risk-dot" style="background:#9b1c1c"></span>Severe / blocked</span>
        </div>
      </div>
    </section>

    <section class="livebar"><div class="wrap" id="livebar">
      ${['Corridors monitored', 'Official alerts', 'Driver reports (12 h)', 'Corridors needing caution', 'Wettest corridor · next 24 h'].map((l) => `<div class="stat"><div class="eyebrow">${l}</div><div class="v">—</div><div class="s">&nbsp;</div></div>`).join('')}
    </div></section>

    ${reliefHTML()}

    <section class="section wrap" id="how" style="padding-top:0">
      <div class="section-head">
        <h2>From raw signals to a route you can trust.</h2>
        <p>ResiliRoute turns weather, official warnings, terrain and what other drivers are seeing into a single cost for every kilometre — then finds the route with the best balance of time and safety.</p>
      </div>
      <div class="pipeline">
        ${STEPS.map((s, i) => `<div class="step"><span class="n">0${i + 1}</span><h3>${s[0]}</h3><p>${s[1]}</p><div class="src">${s[2]}</div></div>`).join('')}
      </div>
    </section>

    <section class="section wrap" style="padding-top:0">
      <div class="section-head">
        <h2>Built for drivers on mountain roads.</h2>
        <p>No sign-up. Open it, pick where you are going, and drive. Everything works on a phone, in the cab, with or without signal.</p>
      </div>
      <div class="features">
        <div class="feature wide dark">
          <div class="ico">${icon('clock')}</div>
          <h3>Risk for the hour you actually pass</h3>
          <p>Most apps show today's weather at your destination. ResiliRoute simulates your trip kilometre by kilometre — the rain that will be falling on the Haflong ghat at 2 a.m., the fog on the Kohima climb at dawn — and tells you if leaving a few hours later is safer.</p>
          <div class="foot"><span class="chip">72-h hourly forecast</span><span class="chip">Departure advisor</span><span class="chip">Night hill driving</span></div>
        </div>
        <div class="feature"><div class="ico">${icon('megaphone')}</div><h3>Official alerts, on the map</h3><p>IMD and State Disaster Management Authority warnings from NDMA's SACHET feed, with their exact district polygons, checked against your route.</p></div>
        <div class="feature"><div class="ico">${icon('offline')}</div><h3>Works in dead zones</h3><p>The corridor network lives on your phone. Lose signal and routing falls back to on-device A* with the last known risk on every link.</p></div>
        <div class="feature"><div class="ico">${icon('report')}</div><h3>Driver hazard mesh</h3><p>One tap reports a landslide, flood or blockage. Reports made offline are queued and shared the moment you reconnect; other drivers confirm or clear them.</p></div>
        <div class="feature"><div class="ico">${icon('siren')}</div><h3>Dead-man switch</h3><p>If your vehicle stops moving where it shouldn't, ResiliRoute checks on you. No answer and it alerts the control room with your last position and a search window.</p></div>
        <div class="feature full">
          <div class="ico">${icon('bridge')}</div>
          <h3>Bridges, gradients and cargo clocks</h3>
          <p>Every route is checked against mapped bridges and reported load limits for your vehicle weight, priced for climbs and gradient-limited speeds, and timed against the shelf-life of perishables and vaccines.</p>
          <div class="foot"><span class="chip">${icon('truck', 'icon-sm')} 6 vehicle classes</span><span class="chip">${icon('fuel', 'icon-sm')} Diesel & CO₂</span><span class="chip">${icon('hourglass', 'icon-sm')} Cold-chain window</span></div>
        </div>
      </div>
    </section>

    <footer class="footer"><div class="wrap">
      <div class="cols">
        <div>
          <div class="brand" style="margin-bottom:10px">ResiliRoute</div>
          <p style="max-width:420px">An advisory tool. Always follow instructions from NDMA, SDMAs, district administration and traffic police. In an emergency call <strong>112</strong>; NHAI highway helpline <strong>1033</strong>; disaster helplines <strong>1070</strong> (state) and <strong>1077</strong> (district).</p>
        </div>
        <div>
          <h4>Live data</h4>
          <ul>
            <li><a href="https://sachet.ndma.gov.in" target="_blank" rel="noopener">NDMA SACHET (CAP alerts)</a></li>
            <li><a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo weather</a></li>
            <li><a href="https://eonet.gsfc.nasa.gov" target="_blank" rel="noopener">NASA EONET</a> · <a href="https://www.gdacs.org" target="_blank" rel="noopener">GDACS</a> · <a href="https://earthquake.usgs.gov" target="_blank" rel="noopener">USGS</a></li>
            <li><a href="https://www.rainviewer.com" target="_blank" rel="noopener">RainViewer radar</a></li>
          </ul>
        </div>
        <div>
          <h4>Maps & history</h4>
          <ul>
            <li><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a> · <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a></li>
            <li><a href="https://project-osrm.org" target="_blank" rel="noopener">OSRM routing</a></li>
            <li><a href="https://power.larc.nasa.gov" target="_blank" rel="noopener">NASA POWER rainfall</a> · <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">AWS terrain tiles</a></li>
            <li><a href="${REPO_URL}" target="_blank" rel="noopener">Source code on GitHub</a></li>
          </ul>
        </div>
      </div>
    </div></footer>
  </div>`;

  // search
  const sel = { from: null, to: null };
  attachPlaceInput(root.querySelector('#h-from'), { onSelect: (p) => (sel.from = p) });
  attachPlaceInput(root.querySelector('#h-to'), { onSelect: (p) => (sel.to = p) });
  const wt = root.querySelector('#h-wt');
  const saveVeh = () => store.saveSettings({ vehicle: veh.id, weightT: veh.weightT });
  root.querySelectorAll('[name="veh"]').forEach((r) => r.addEventListener('change', () => { veh.id = r.value; veh.weightT = VEHICLES[r.value].gvw; wt.value = veh.weightT; saveVeh(); }));
  wt.addEventListener('change', () => { veh.weightT = Math.min(60, Math.max(0.5, +wt.value || VEHICLES[veh.id].gvw)); wt.value = veh.weightT; saveVeh(); });
  const go = (from, to) => {
    const q = new URLSearchParams({ from: `${from.lat.toFixed(5)},${from.lon.toFixed(5)},${from.label}`, to: `${to.lat.toFixed(5)},${to.lon.toFixed(5)},${to.label}`, v: veh.id, w: veh.weightT, go: '1' });
    window.__navigate(`/plan?${q}`);
  };
  root.querySelector('#hero-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!sel.from || !sel.to) {
      if (!root.querySelector('#h-from').value && !root.querySelector('#h-to').value) return window.__navigate('/plan');
      return toast('Pick a start and a destination from the suggestions.', { type: 'err' });
    }
    go(sel.from, sel.to);
  });
  root.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => {
    const [a, z] = b.dataset.q.split('-').map((id) => NODE_BY_ID[id]);
    go({ label: a.name, lat: a.lat, lon: a.lon }, { label: z.name, lat: z.lat, lon: z.lon });
  }));

  // live map
  const map = createMap(root.querySelector('#hero-map'), { controls: false, padding: 24 });
  map.scrollZoom.disable();
  addRecentre(map, root.querySelector('.hero-map'), () => map.fitBounds(NER_BOUNDS, { padding: 24, bearing: 0, pitch: 0, duration: 700 }));
  const hzLayer = new HazardLayer(map);
  let alive = true;
  const load = async () => {
    const [net, status, hz] = await Promise.all([loadNetwork(), api.corridors().catch(() => null), api.hazards().catch(() => null)]);
    if (!alive) return;
    await map.ready;
    installAlerts(map);
    installCorridors(map);
    setData(map, 'corridors', corridorFeatures(net, status));
    if (hz) { setData(map, 'alerts', alertFeatures(hz.official)); hzLayer.set(hz); }
    paintStats(root, status, hz);
  };
  load().catch(() => {});
  const timer = setInterval(() => load().catch(() => {}), 5 * 60e3);
  const closeRelief = mountRelief(root);
  return () => { alive = false; closeRelief(); clearInterval(timer); map.remove(); };
}

function paintStats(root, status, hz) {
  const live = root.querySelector('#hero-live');
  if (status) live.innerHTML = `${icon('radio', 'icon-sm')} ${status._offline ? 'Offline copy' : 'Live'} · updated ${ago(status.updated)}`;
  const s = status?.summary;
  const card = root.querySelector('#hero-card');
  if (s) {
    const c = s.counts || {};
    const risky = (c.caution || 0) + (c.high || 0) + (c.severe || 0) + (c.disrupted || 0);
    card.innerHTML = `<div class="eyebrow">Live corridor network</div>
      <div style="font-weight:620;margin-top:4px;font-size:15px">${risky ? `${risky} of ${s.corridors} corridors need caution` : `All ${s.corridors} corridors open`}</div>
      <div class="muted" style="font-size:12.5px;margin-top:2px">${s.km.toLocaleString('en-IN')} km scored against live weather, alerts and reports</div>`;
  }
  const stats = root.querySelectorAll('#livebar .stat');
  const set = (i, v, sub) => { stats[i].querySelector('.v').textContent = v; stats[i].querySelector('.s').textContent = sub; };
  if (s) {
    set(0, s.corridors, `${s.km.toLocaleString('en-IN')} km of NH network`);
    const c = s.counts || {};
    set(3, (c.caution || 0) + (c.high || 0) + (c.severe || 0) + (c.disrupted || 0), `${c.high || 0} high · ${c.severe || 0} severe · ${c.disrupted || 0} disrupted`);
    set(4, s.wettest && s.wettest.rain24 > 0 ? `${s.wettest.rain24} mm` : 'Dry', s.wettest && s.wettest.rain24 > 0 ? s.wettest.label : 'No significant rain forecast');
  }
  if (hz) {
    set(1, hz.official.length, hz.official.length ? `${[...new Set(hz.official.map((a) => a.event))].slice(0, 2).join(', ')}` : 'NDMA SACHET · none active');
    set(2, hz.crowd.length, hz.crowd.length ? `${hz.crowd.filter((r) => r.type === 'blocked').length} blockages` : 'No live driver reports');
  }
}
