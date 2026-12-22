// MapLibre setup: OpenFreeMap vector basemap, tinted to the ResiliRoute palette, with SRTM hillshade
// so the hills that drive risk are visible. Shared sources/layers for corridors, alerts, routes, radar.
import { Map as MLMap, NavigationControl, AttributionControl, Marker, Popup, LngLatBounds, setWorkerUrl } from 'maplibre-gl';
import { icon } from '../lib/icons.js';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { MAP_STYLES, TERRAIN_TILES, NER_BOUNDS } from '../lib/config.js';

setWorkerUrl(workerUrl);
export { Marker, Popup, LngLatBounds };

export function currentTheme() {
  return document.documentElement.dataset.theme === 'night' ? 'night' : 'day';
}

function tint(map, theme) {
  const layers = map.getStyle().layers || [];
  for (const l of layers) {
    try {
      if (theme === 'day') {
        if (l.id === 'background') map.setPaintProperty(l.id, 'background-color', '#eef0e8');
        else if (l.type === 'fill' && /water/.test(l.id)) map.setPaintProperty(l.id, 'fill-color', '#c9dadb');
        else if (l.type === 'line' && /waterway|river/.test(l.id)) map.setPaintProperty(l.id, 'line-color', '#b9cfd2');
        else if (l.type === 'fill' && /park|wood|forest|grass|landcover|nature/.test(l.id)) map.setPaintProperty(l.id, 'fill-color', '#dfe8d9');
        else if (l.type === 'line' && /boundary/.test(l.id)) map.setPaintProperty(l.id, 'line-color', '#a7b3a9');
      }
    } catch {}
  }
}

function firstSymbolId(map) {
  return (map.getStyle().layers || []).find((l) => l.type === 'symbol')?.id;
}
function firstRoadId(map) {
  return (map.getStyle().layers || []).find((l) => /road|highway|transportation/.test(l.id) && l.type === 'line')?.id || firstSymbolId(map);
}

/** Create a map. Resolves once the style (and our overlay scaffolding) is ready. */
export function createMap(container, { bounds = NER_BOUNDS, interactive = true, hillshade = true, controls = true, padding } = {}) {
  const theme = currentTheme();
  const map = new MLMap({
    container,
    style: MAP_STYLES[theme],
    bounds,
    fitBoundsOptions: { padding: padding ?? 30 },
    interactive,
    attributionControl: false,
    maxPitch: 70,
    dragRotate: true,
    cooperativeGestures: false,
    fadeDuration: 150,
  });
  map._rrTheme = theme;
  if (controls) {
    map.addControl(new NavigationControl({ showCompass: true, visualizePitch: true }), 'bottom-right');
  }
  map.addControl(new AttributionControl({ compact: true, customAttribution: 'Terrain: AWS Open Data · Weather: Open-Meteo' }), 'bottom-left');
  map.ready = new Promise((resolve) => {
    map.once('load', () => {
      tint(map, theme);
      container.querySelector?.('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
      if (hillshade) addHillshade(map, theme);
      resolve(map);
    });
  });
  return map;
}

export function addHillshade(map, theme = currentTheme()) {
  if (map.getSource('dem')) return;
  map.addSource('dem', { type: 'raster-dem', tiles: [TERRAIN_TILES], encoding: 'terrarium', tileSize: 256, maxzoom: 12, attribution: 'Mapzen terrain tiles (AWS Open Data)' });
  map.addLayer({
    id: 'hillshade', type: 'hillshade', source: 'dem',
    paint: theme === 'night'
      ? { 'hillshade-exaggeration': 0.45, 'hillshade-shadow-color': '#000000', 'hillshade-highlight-color': '#2a3a32', 'hillshade-accent-color': '#0c1310' }
      : { 'hillshade-exaggeration': 0.42, 'hillshade-shadow-color': '#5f7466', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#8ea394' },
  }, firstRoadId(map));
}

export function setData(map, id, data) {
  const src = map.getSource(id);
  if (src) src.setData(data);
  else map.addSource(id, { type: 'geojson', data });
}

export const fc = (features = []) => ({ type: 'FeatureCollection', features });

export function addLayer(map, spec, before) {
  if (map.getLayer(spec.id)) return;
  map.addLayer(spec, before && map.getLayer(before) ? before : firstSymbolId(map));
}

export function setVisible(map, ids, on) {
  for (const id of [].concat(ids)) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
}

const RISK_COLOR = ['interpolate', ['linear'], ['get', 'risk'], 0, '#3d8b57', 24, '#7aa14a', 35, '#cf8d22', 50, '#d4552b', 70, '#9b1c1c'];
export { RISK_COLOR };

/** Corridor network coloured by live risk. */
export function installCorridors(map) {
  setData(map, 'corridors', fc());
  addLayer(map, { id: 'corridors-casing', type: 'line', source: 'corridors', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3.5, 9, 7], 'line-opacity': 0.85 } });
  addLayer(map, { id: 'corridors', type: 'line', source: 'corridors', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['case', ['get', 'blocked'], '#9b1c1c', RISK_COLOR], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 2, 9, 4.5], 'line-opacity': 0.95 } });
}

export function corridorFeatures(network, status) {
  const byId = new Map((status?.links || []).map((l) => [l.id, l]));
  return fc(network.links.map((l) => {
    const s = byId.get(l.id);
    return { type: 'Feature', id: undefined, properties: { id: l.id, label: l.label, risk: s ? Math.max(s.riskNow, Math.round(s.riskPeak * 0.8)) : 10, blocked: !!s?.blocked, status: s?.status?.label || 'Unknown' }, geometry: { type: 'LineString', coordinates: l.geom } };
  }));
}

/** Official alert polygons (NDMA SACHET). */
export function installAlerts(map) {
  setData(map, 'alerts', fc());
  addLayer(map, { id: 'alerts-fill', type: 'fill', source: 'alerts', paint: { 'fill-color': ['match', ['get', 'severity'], 'Extreme', '#9b1c1c', 'Severe', '#d4552b', 'Moderate', '#cf8d22', '#b5a04a'], 'fill-opacity': 0.13 } }, 'corridors-casing');
  addLayer(map, { id: 'alerts-line', type: 'line', source: 'alerts', paint: { 'line-color': ['match', ['get', 'severity'], 'Extreme', '#9b1c1c', 'Severe', '#d4552b', 'Moderate', '#cf8d22', '#b5a04a'], 'line-width': 1.2, 'line-dasharray': [3, 2], 'line-opacity': 0.7 } }, 'corridors-casing');
}
export function alertFeatures(alerts = []) {
  return fc(alerts.filter((a) => a.rings?.length).map((a) => ({ type: 'Feature', properties: { id: a.id, event: a.event, severity: a.severity, headline: a.headline, sender: a.sender }, geometry: { type: 'MultiPolygon', coordinates: a.rings.map((r) => [r]) } })));
}

/** Earthquakes as magnitude-scaled circles. */
export function installQuakes(map, id = 'quakes') {
  setData(map, id, fc());
  addLayer(map, { id, type: 'circle', source: id, paint: { 'circle-radius': ['interpolate', ['linear'], ['get', 'mag'], 3, 3, 5, 7, 7, 16], 'circle-color': '#7a4fa0', 'circle-opacity': 0.35, 'circle-stroke-color': '#7a4fa0', 'circle-stroke-width': 1.2 } });
}

/** RainViewer live precipitation radar (latest frame). */
export async function installRadar(map) {
  try {
    const d = await fetch('https://api.rainviewer.com/public/weather-maps.json').then((r) => r.json());
    const frame = d.radar?.past?.at(-1);
    if (!frame) return null;
    if (map.getSource('radar')) { map.removeLayer('radar'); map.removeSource('radar'); }
    map.addSource('radar', { type: 'raster', tiles: [`${d.host}${frame.path}/256/{z}/{x}/{y}/2/1_1.png`], tileSize: 256, maxzoom: 7, attribution: 'Radar © RainViewer' });
    addLayer(map, { id: 'radar', type: 'raster', source: 'radar', paint: { 'raster-opacity': 0.6 }, layout: { visibility: 'none' } }, 'corridors-casing');
    return frame.time * 1000;
  } catch {
    return null;
  }
}

/** Live traffic tiles through our API proxy (active only with a TomTom key). */
export function installTraffic(map) {
  if (map.getSource('traffic')) return;
  map.addSource('traffic', { type: 'raster', tiles: [`${location.origin}/api/traffic?z={z}&x={x}&y={y}&layer=flow`], tileSize: 256, minzoom: 6, maxzoom: 18, attribution: 'Traffic © TomTom' });
  addLayer(map, { id: 'traffic', type: 'raster', source: 'traffic', paint: { 'raster-opacity': 0.85 }, layout: { visibility: 'none' } }, 'corridors-casing');
}

export function lineBounds(coords) {
  const b = new LngLatBounds(coords[0], coords[0]);
  for (const c of coords) b.extend(c);
  return b;
}

/**
 * A "Re-centre" button that appears once the user has moved the map away.
 * goHome() puts the view back; onAway() runs when the user takes over. Call away() after moving the map in code.
 */
export function addRecentre(map, host, goHome, onAway) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'recentre';
  b.hidden = true;
  b.innerHTML = `${icon('crosshair', 'icon-sm')} Re-centre`;
  host.appendChild(b);
  const away = () => { b.hidden = false; onAway?.(); };
  // only gestures and the zoom buttons carry an original event; movements made in code do not
  for (const ev of ['movestart', 'moveend']) map.on(ev, (e) => { if (e.originalEvent) away(); });
  b.addEventListener('click', () => { b.hidden = true; goHome(); });
  return { away, hide: () => { b.hidden = true; } };
}
