// API client with an offline fallback: the last good corridor board and hazard feed are kept on the
// device so the planner keeps working in valley dead zones.
import { store } from './store.js';

async function getJSON(url, { timeout = 20000, cacheKey } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
    if (cacheKey) store.set('cache:' + cacheKey, { at: Date.now(), data });
    return data;
  } catch (e) {
    if (cacheKey) {
      const c = store.get('cache:' + cacheKey, null);
      if (c) return { ...c.data, _offline: true, _cachedAt: c.at };
    }
    throw e;
  } finally {
    clearTimeout(t);
  }
}

export const api = {
  corridors: () => getJSON('/api/corridors', { cacheKey: 'corridors' }),
  hazards: (fresh = false) => getJSON(`/api/hazards${fresh ? '?fresh=1' : ''}`, { cacheKey: 'hazards' }),
  insights: (kind, extra = '') => getJSON(`/api/insights?kind=${kind}${extra}`, { cacheKey: `ins:${kind}${extra}`, timeout: 30000 }),
  traffic: () => getJSON('/api/traffic', { cacheKey: 'traffic' }),
  async route(body) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 60000);
    try {
      const res = await fetch('/api/route', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(data.error || `Route planning failed (${res.status})`), { status: res.status });
      return data;
    } finally {
      clearTimeout(t);
    }
  },
};

let networkPromise;
export function loadNetwork() {
  networkPromise ||= fetch('/data/network.json').then((r) => r.json()).catch((e) => { networkPromise = null; throw e; });
  return networkPromise;
}
