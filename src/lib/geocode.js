// Place search: instant local matches for NER towns (works offline) + Photon (OpenStreetMap) search.
import { NODES } from '../../shared/places.js';

const BIAS = { lat: 26.0, lon: 92.9 };
const BBOX = '86.5,20.5,98.5,30.5';

export function localPlaces(q) {
  const s = q.trim().toLowerCase();
  if (!s) return NODES.slice(0, 8).map(nodeToPlace);
  return NODES.filter((n) => n.name.toLowerCase().startsWith(s) || n.state.toLowerCase().startsWith(s) || n.name.toLowerCase().includes(s)).slice(0, 6).map(nodeToPlace);
}

export function nodeToPlace(n) {
  return { label: n.name, detail: n.state, lat: n.lat, lon: n.lon, kind: 'town' };
}

let ctrl;
export async function searchPlaces(q) {
  const s = q.trim();
  if (s.length < 2) return [];
  ctrl?.abort();
  ctrl = new AbortController();
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(s)}&limit=7&lat=${BIAS.lat}&lon=${BIAS.lon}&bbox=${BBOX}&lang=en`;
  const res = await fetch(url, { signal: ctrl.signal });
  const d = await res.json();
  return (d.features || []).map((f) => {
    const p = f.properties;
    const parts = [p.city || p.county, p.state].filter((x) => x && x !== p.name);
    return { label: p.name || p.street || p.city || 'Place', detail: [p.osm_value?.replace(/_/g, ' '), ...parts].filter(Boolean).join(' · '), lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], kind: p.osm_value };
  });
}

export async function reverse(lat, lon) {
  try {
    const res = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&limit=1&lang=en`);
    const d = await res.json();
    const p = d.features?.[0]?.properties;
    if (!p) return null;
    return [p.name || p.street, p.city || p.county || p.district].filter(Boolean).join(', ');
  } catch {
    return null;
  }
}
