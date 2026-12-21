// Hand-built SVG charts — light, crisp and theme-aware.
import { riskHex, fmtDur } from './format.js';

const nice = (v) => {
  const p = 10 ** Math.floor(Math.log10(Math.max(1e-9, v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
};

/**
 * Elevation profile with per-km risk band and rain markers.
 * profile: [[km, elev, risk, rainMmH, etaMin, speed]]
 */
export function profileChart(profile, { width = 380, height = 170, onHover } = {}) {
  if (!profile?.length) return '';
  const padL = 34, padR = 6, padT = 10, padB = 34;
  const W = width - padL - padR, H = height - padT - padB;
  const maxKm = profile.at(-1)[0] || 1;
  const els = profile.map((p) => p[1]);
  const minE = Math.max(0, Math.floor(Math.min(...els) / 100) * 100);
  const maxE = Math.ceil(Math.max(...els, minE + 200) / 100) * 100;
  const x = (km) => padL + (km / maxKm) * W;
  const y = (e) => padT + H - ((e - minE) / (maxE - minE)) * H;
  const pts = profile.map((p) => `${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`);
  const area = `M${x(profile[0][0])},${padT + H} L${pts.join(' L')} L${x(maxKm)},${padT + H} Z`;
  const line = `M${pts.join(' L')}`;
  // risk band
  let band = '';
  for (let i = 0; i < profile.length; i++) {
    const x0 = x(i ? profile[i - 1][0] : 0), x1 = x(profile[i][0]);
    band += `<rect x="${x0.toFixed(1)}" y="${padT + H + 6}" width="${Math.max(0.8, x1 - x0 + 0.3).toFixed(1)}" height="7" fill="${riskHex(profile[i][2])}"/>`;
  }
  // rain ticks
  let rain = '';
  for (const p of profile) if (p[3] >= 1) rain += `<line x1="${x(p[0]).toFixed(1)}" x2="${x(p[0]).toFixed(1)}" y1="${padT}" y2="${(padT + Math.min(28, p[3] * 3)).toFixed(1)}" stroke="#2f6f9f" stroke-width="1.4" opacity=".7"/>`;
  const step = nice((maxE - minE) / 3);
  let grid = '';
  for (let e = Math.ceil(minE / step) * step; e <= maxE; e += step) grid += `<line class="grid" x1="${padL}" x2="${padL + W}" y1="${y(e)}" y2="${y(e)}"/><text x="${padL - 6}" y="${y(e) + 3}" text-anchor="end">${e >= 1000 ? (e / 1000).toFixed(1) + 'k' : e}</text>`;
  const kstep = nice(maxKm / 4);
  let xt = '';
  for (let k = 0; k <= maxKm; k += kstep) xt += `<text x="${x(k)}" y="${height - 6}" text-anchor="middle">${k} km</text>`;
  const id = 'g' + Math.random().toString(36).slice(2, 7);
  return `<svg class="chart" viewBox="0 0 ${width} ${height}" data-maxkm="${maxKm}" data-padl="${padL}" data-w="${W}">
    <defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#3d6b55" stop-opacity=".38"/><stop offset="1" stop-color="#3d6b55" stop-opacity=".04"/></linearGradient></defs>
    ${grid}<path d="${area}" fill="url(#${id})"/><path d="${line}" fill="none" stroke="#2b5340" stroke-width="1.6"/>${rain}${band}${xt}
    <line class="cursor" x1="0" x2="0" y1="${padT}" y2="${padT + H + 13}" stroke="var(--coral)" stroke-width="1.5" opacity="0"/>
  </svg>`;
}

export function bindProfileHover(svg, profile, onKm) {
  if (!svg) return;
  const maxKm = +svg.dataset.maxkm, padL = +svg.dataset.padl, W = +svg.dataset.w;
  const cursor = svg.querySelector('.cursor');
  const vb = svg.viewBox.baseVal;
  svg.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * vb.width;
    const km = Math.max(0, Math.min(maxKm, ((px - padL) / W) * maxKm));
    cursor.setAttribute('x1', px); cursor.setAttribute('x2', px); cursor.setAttribute('opacity', 1);
    const p = profile.reduce((a, b) => (Math.abs(b[0] - km) < Math.abs(a[0] - km) ? b : a));
    onKm?.(km, p);
  });
  svg.addEventListener('pointerleave', () => { cursor.setAttribute('opacity', 0); onKm?.(null); });
}

/** Vertical bars. values: number[], labels: string[] */
export function barChart(values, { width = 520, height = 160, color = '#3d6b55', labels = [], highlight = -1, unit = '', colorFn, everyLabel = 1, max } = {}) {
  const padL = 32, padB = 22, padT = 8;
  const W = width - padL - 4, H = height - padT - padB;
  const m = max ?? Math.max(1, ...values);
  const top = nice(m);
  const bw = W / values.length;
  let out = '';
  for (let g = 0; g <= top; g += top / 2) out += `<line class="grid" x1="${padL}" x2="${padL + W}" y1="${padT + H - (g / top) * H}" y2="${padT + H - (g / top) * H}"/><text x="${padL - 6}" y="${padT + H - (g / top) * H + 3}" text-anchor="end">${Math.round(g)}${unit}</text>`;
  values.forEach((v, i) => {
    const h = (Math.max(0, v) / top) * H;
    const c = colorFn ? colorFn(v, i) : i === highlight ? 'var(--coral)' : color;
    out += `<rect x="${(padL + i * bw + bw * 0.12).toFixed(1)}" y="${(padT + H - h).toFixed(1)}" width="${Math.max(0.6, bw * 0.76).toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(3, bw * 0.2).toFixed(1)}" fill="${c}"><title>${labels[i] ?? i}: ${Math.round(v * 10) / 10}${unit}</title></rect>`;
    if (labels[i] && i % everyLabel === 0) out += `<text x="${(padL + i * bw + bw / 2).toFixed(1)}" y="${height - 6}" text-anchor="middle">${labels[i]}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${width} ${height}">${out}</svg>`;
}

/** Departure advisor sparkline: score by departure offset. */
export function advisorChart(slots, best, { width = 380, height = 120 } = {}) {
  if (!slots?.length) return '';
  const padL = 26, padB = 22, padT = 10;
  const W = width - padL - 6, H = height - padT - padB;
  const maxH = slots.at(-1).offsetH || 1;
  const maxS = Math.max(30, ...slots.map((s) => s.score));
  const x = (h) => padL + (h / maxH) * W;
  const y = (s) => padT + H - (s / maxS) * H;
  const d = 'M' + slots.map((s) => `${x(s.offsetH).toFixed(1)},${y(s.score).toFixed(1)}`).join(' L');
  let dots = '';
  for (const s of slots) dots += `<circle cx="${x(s.offsetH)}" cy="${y(s.score)}" r="${s === best ? 5 : 2.6}" fill="${s === best ? 'var(--coral)' : riskHex(s.score)}"><title>Leave +${s.offsetH} h · risk ${s.score} · ${fmtDur(s.etaMin)}</title></circle>`;
  let xt = '';
  for (const h of [0, 6, 12, 24, 36, 48]) if (h <= maxH) xt += `<text x="${x(h)}" y="${height - 5}" text-anchor="middle">${h ? '+' + h + 'h' : 'now'}</text>`;
  const grid = [0, Math.round(maxS / 2), maxS].map((g) => `<line class="grid" x1="${padL}" x2="${padL + W}" y1="${y(g)}" y2="${y(g)}"/><text x="${padL - 5}" y="${y(g) + 3}" text-anchor="end">${g}</text>`).join('');
  return `<svg class="chart" viewBox="0 0 ${width} ${height}">${grid}<path d="${d}" fill="none" stroke="var(--ink-3)" stroke-width="1.4"/>${dots}${xt}</svg>`;
}

/** Line chart with multiple series [{values, color, label}] over shared x labels. */
export function lineChart(series, { width = 560, height = 180, labels = [], everyLabel = 7, max, unit = '' } = {}) {
  const padL = 30, padB = 22, padT = 8;
  const W = width - padL - 6, H = height - padT - padB;
  const n = Math.max(...series.map((s) => s.values.length));
  const m = max ?? Math.max(10, ...series.flatMap((s) => s.values));
  const top = nice(m);
  const x = (i) => padL + (i / Math.max(1, n - 1)) * W;
  const y = (v) => padT + H - (v / top) * H;
  let out = '';
  for (let g = 0; g <= top; g += top / 2) out += `<line class="grid" x1="${padL}" x2="${padL + W}" y1="${y(g)}" y2="${y(g)}"/><text x="${padL - 5}" y="${y(g) + 3}" text-anchor="end">${Math.round(g)}${unit}</text>`;
  for (const s of series) {
    const d = 'M' + s.values.map((v, i) => `${x(i).toFixed(1)},${y(v ?? 0).toFixed(1)}`).join(' L');
    if (s.fill) out += `<path d="${d} L${x(n - 1)},${padT + H} L${x(0)},${padT + H} Z" fill="${s.color}" opacity=".12"/>`;
    out += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 1.6}" stroke-linejoin="round"/>`;
  }
  labels.forEach((l, i) => { if (l && i % everyLabel === 0) out += `<text x="${x(i)}" y="${height - 5}" text-anchor="middle">${l}</text>`; });
  return `<svg class="chart" viewBox="0 0 ${width} ${height}">${out}</svg>`;
}
