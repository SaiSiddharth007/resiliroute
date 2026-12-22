// Small HTTP helpers shared by API functions and scripts.

const UA = 'ResiliRoute/1.0 (+https://github.com/SaiSiddharth007/resiliroute)';

export async function fetchWithTimeout(url, opts = {}, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(new Error(`timeout ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
  } finally {
    clearTimeout(t);
  }
}

export async function fetchJSON(url, { timeout = 12000, retries = 1, ...opts } = {}) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetchWithTimeout(url, opts, timeout);
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url.slice(0, 120)}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (i < retries) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
  }
  throw lastErr;
}

export async function fetchText(url, { timeout = 12000, retries = 1, ...opts } = {}) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetchWithTimeout(url, opts, timeout);
      if (!res.ok) throw new Error(`${res.status} for ${url.slice(0, 120)}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      if (i < retries) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
  }
  throw lastErr;
}

/** First URL that answers wins; used where a file may live at one of several addresses. */
export async function fetchFirstJSON(urls, opts) {
  let err;
  for (const u of urls) { try { return await fetchJSON(u, opts); } catch (e) { err = e; } }
  throw err;
}

/** Tiny in-memory TTL cache that also de-duplicates concurrent loads. Lives per warm instance. */
const store = new Map();
export async function cached(key, ttlMs, loader) {
  const hit = store.get(key);
  const now = Date.now();
  if (hit && hit.exp > now) return hit.promise;
  const promise = loader().catch((e) => {
    store.delete(key);
    if (hit && hit.value !== undefined) return hit.value; // serve stale on failure
    throw e;
  });
  store.set(key, { exp: now + ttlMs, promise, value: hit?.value });
  promise.then((v) => { const cur = store.get(key); if (cur) cur.value = v; }).catch(() => {});
  if (store.size > 2000) for (const [k, v] of store) if (v.exp < now) store.delete(k);
  return promise;
}

export function invalidate(key) { store.delete(key); }

// ——— Response helpers that work on Vercel's Node runtime and on the local dev server ———

export function send(res, status, body, { maxAge = 0, sMaxAge = 0, swr = 0 } = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (sMaxAge || maxAge) {
    res.setHeader('Cache-Control', `public, max-age=${maxAge}, s-maxage=${sMaxAge}, stale-while-revalidate=${swr || sMaxAge}`);
  } else {
    res.setHeader('Cache-Control', 'no-store');
  }
  res.end(JSON.stringify(body));
}

export function queryOf(req) {
  return Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
}

export async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

export function handleOptions(req, res) {
  if (req.method !== 'OPTIONS') return false;
  res.statusCode = 204;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.end();
  return true;
}
