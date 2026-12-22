// The guide's voice: pre-recorded clips played back to back, identical on every phone and available
// offline. Falls back to the device's own voice only if a clip cannot be loaded or decoded.
import { LINES } from './voiceLines.js';

const url = (id) => `/voice/${id.replace('@', '-at-')}.m4a`;
const clips = new Map(); // id → Promise<AudioBuffer|null>
let ctx = null, out = null, queue = [], current = null, token = 0;

/** Call from a tap: browsers only allow sound after one. */
export function wake() {
  try {
    if (navigator.audioSession) navigator.audioSession.type = 'playback'; // iPhone: play even on silent
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const comp = ctx.createDynamicsCompressor(), gain = ctx.createGain();
      comp.threshold.value = -20; comp.ratio.value = 3; gain.gain.value = 1.5; // clear over cab noise
      gain.connect(comp); comp.connect(ctx.destination); out = gain;
    }
    ctx.resume?.();
  } catch { ctx = null; }
}
function load(id) {
  if (!clips.has(id)) clips.set(id, fetch(url(id)).then((r) => { if (!r.ok || !/audio|mp4|octet/.test(r.headers.get('content-type') || '')) throw new Error(r.status); return r.arrayBuffer(); }).then((b) => ctx.decodeAudioData(b)).catch(() => { clips.delete(id); return null; }));
  return clips.get(id);
}
/** Fetch clips ahead of time so they are ready, and cached for dead zones. */
export async function preload(ids) {
  if (!ctx) return;
  const list = [...new Set(ids)].filter((i) => LINES[i]);
  for (let i = 0; i < list.length; i += 6) await Promise.all(list.slice(i, i + 6).map(load));
}

function deviceVoice(text) {
  return new Promise((done) => {
    if (!('speechSynthesis' in window)) return done();
    const vs = speechSynthesis.getVoices(), u = new SpeechSynthesisUtterance(text);
    u.voice = vs.find((v) => /^en/.test(v.lang) && /samantha|ava|allison|zoe|aria|jenny|neerja|heera|veena|isha|female|google uk english female/i.test(v.name)) || vs.find((v) => v.lang === 'en-IN') || vs.find((v) => /^en/.test(v.lang)) || null;
    u.rate = 0.95; u.pitch = 1.05;
    const t = setTimeout(done, 1500 + text.length * 90);
    u.onend = u.onerror = () => { clearTimeout(t); done(); };
    speechSynthesis.speak(u);
  });
}
async function playOne(id) {
  const buf = ctx && (await load(id));
  if (!buf || ctx.state !== 'running') return deviceVoice(LINES[id]);
  return new Promise((done) => { const s = ctx.createBufferSource(); s.buffer = buf; s.connect(out); s.onended = done; current = s; s.start(); });
}
async function pump() {
  const mine = ++token;
  while (queue.length && mine === token) { const item = queue[0]; for (const id of item.ids) { if (mine !== token) return; await playOne(id); } if (mine === token) queue.shift(); }
}
/** Say one or more lines. urgent: interrupt whatever is playing. */
export function speak(ids, { urgent = false } = {}) {
  ids = [].concat(ids).filter((i) => LINES[i]);
  if (!ids.length) return;
  if (urgent) hush();
  const idle = !queue.length;
  // never let old directions pile up behind a new one
  if (queue.length > 1) queue.length = 1;
  queue.push({ ids });
  if (idle) pump();
}
export function hush() {
  token++; queue = [];
  try { current?.stop(); } catch {}
  current = null;
  window.speechSynthesis?.cancel?.();
}
