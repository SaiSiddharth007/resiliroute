export function fmtDur(min) {
  if (!Number.isFinite(min)) return '—';
  min = Math.max(0, Math.round(min));
  const h = Math.floor(min / 60), m = min % 60;
  if (h >= 24) { const d = Math.floor(h / 24); return `${d}d ${h % 24}h`; }
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m} min`;
}
export function fmtDurParts(min) {
  min = Math.max(0, Math.round(min || 0));
  return { h: Math.floor(min / 60), m: min % 60 };
}
export function fmtKm(km) {
  if (!Number.isFinite(km)) return '—';
  if (km < 1) return `${Math.round(km * 1000 / 10) * 10} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString('en-IN')} km`;
}
const IST = { timeZone: 'Asia/Kolkata' };
export function fmtTime(ms) {
  return new Date(ms).toLocaleTimeString('en-IN', { ...IST, hour: '2-digit', minute: '2-digit', hour12: false });
}
export function fmtDayTime(ms) {
  const d = new Date(ms);
  const today = new Date();
  const dayDiff = Math.round((Date.parse(d.toLocaleDateString('en-CA', IST)) - Date.parse(today.toLocaleDateString('en-CA', IST))) / 86400e3);
  const day = dayDiff === 0 ? 'Today' : dayDiff === 1 ? 'Tomorrow' : dayDiff === -1 ? 'Yesterday' : d.toLocaleDateString('en-IN', { ...IST, weekday: 'short', day: 'numeric', month: 'short' });
  return `${day}, ${fmtTime(ms)}`;
}
export function fmtDate(ms) {
  return new Date(ms).toLocaleDateString('en-IN', { ...IST, day: 'numeric', month: 'short', year: 'numeric' });
}
export function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
export function inr(v) {
  return '₹' + Math.round(v).toLocaleString('en-IN');
}
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
export const riskColor = (score) => (score < 25 ? 'var(--low)' : score < 45 ? 'var(--mod)' : score < 65 ? 'var(--high)' : 'var(--sev)');
export const riskHex = (score) => (score < 25 ? '#3d8b57' : score < 45 ? '#cf8d22' : score < 65 ? '#d4552b' : '#9b1c1c');
export const riskId = (score) => (score < 25 ? 'low' : score < 45 ? 'moderate' : score < 65 ? 'high' : 'severe');
