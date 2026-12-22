// Control-room PIN. Guards everything that identifies a driver: trips, SOS and acknowledgements.
//
// The PIN lives only in the OPS_PIN environment variable. With no PIN set (or one under 6 characters)
// the control room stays locked; it never falls back to open. A correct PIN returns a signed,
// HttpOnly cookie. The signing key mixes in the PIN, so changing the PIN signs everyone out.
import crypto from 'node:crypto';
import { kv, storageMode } from './meshstore.js';

const COOKIE = 'rr_ops';
const SESSION_MS = 12 * 3600e3;
const WINDOW_S = 15 * 60;
const LIMIT = { ip: 5, all: 60 }; // attempts per window: one address / everyone together

const pin = () => (process.env.OPS_PIN || '').trim();
export const pinConfigured = () => pin().length >= 6;

const sha = (s) => crypto.createHash('sha256').update(s).digest();
const signingKey = () => crypto.createHmac('sha256', process.env.KV_REST_API_TOKEN || 'resiliroute-local').update(`ops:${pin()}`).digest();
const sign = (exp) => crypto.createHmac('sha256', signingKey()).update(String(exp)).digest('base64url');
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

function setCookie(res, value, maxAgeS) {
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeS}`);
}
export function startSession(res) {
  const exp = Date.now() + SESSION_MS;
  setCookie(res, `${exp}.${sign(exp)}`, SESSION_MS / 1000);
}
export const endSession = (res) => setCookie(res, '', 0);

/** Expiry time of a valid session, or 0. */
export function sessionExpiry(req) {
  if (!pinConfigured()) return 0;
  const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const [exp, mac] = (raw || '').split('.');
  return mac && Number(exp) > Date.now() && same(mac, sign(exp)) ? Number(exp) : 0;
}

/** True when signed in. An active screen is renewed, so a control room left open is not signed out mid-shift. */
export function authorised(req, res) {
  const exp = sessionExpiry(req);
  if (exp && exp - Date.now() < SESSION_MS / 2) startSession(res);
  return exp > 0;
}

// ——— guess limiting ———
const local = new Map(); // fallback counters when Redis is not available
async function bump(key) {
  if (storageMode() === 'redis') {
    try {
      const [, n] = await kv([['SET', key, '0', 'EX', String(WINDOW_S), 'NX'], ['INCR', key]]);
      return Number(n);
    } catch (e) { console.error('pin limiter', e.message); }
  }
  const now = Date.now();
  const c = local.get(key);
  if (!c || c.reset < now) { if (local.size > 5000) local.clear(); local.set(key, { n: 1, reset: now + WINDOW_S * 1000 }); return 1; }
  return ++c.n;
}
async function forgive(ipKey) {
  local.delete(ipKey);
  if (storageMode() === 'redis') await kv([['DEL', ipKey]]).catch(() => {});
}

/** Returns 'ok' | 'wrong' | 'limited'. The attempt is counted before the PIN is compared. */
export async function tryPin(req, guess) {
  const ip = req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown';
  const ipKey = `rr:pin:${crypto.createHmac('sha256', signingKey()).update(ip).digest('base64url').slice(0, 22)}`;
  if ((await bump(ipKey)) > LIMIT.ip) return 'limited';
  if ((await bump('rr:pin:all')) > LIMIT.all) return 'limited';
  if (!same(String(guess ?? '').trim(), pin())) return 'wrong';
  await forgive(ipKey);
  return 'ok';
}
