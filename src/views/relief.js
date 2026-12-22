// "Turn up the rain" — the interactive 3D corridor section on the home page.
import { icon } from '../lib/icons.js';
import { loadNetwork } from '../lib/api.js';
import { esc, fmtDur, riskHex } from '../lib/format.js';
import { $, $$ } from '../lib/ui.js';
import { NODE_BY_ID } from '../../shared/places.js';
import { imdRainCategory, riskLabel } from '../../shared/risk.js';
import { whatIf } from '../lib/reliefModel.js';

const CORRIDORS = [
  { id: 'BML-TWG', name: 'Sela Pass', az: 0.5 },
  { id: 'SLG-GTK', name: 'Teesta Valley', az: 1.95 },
  { id: 'DMP-KOH', name: 'Dimapur–Kohima', az: -0.45 },
];

export const reliefHTML = () => `
  <section class="section wrap" id="relief">
    <div class="section-head">
      <h2>Turn up the rain. Watch the road change.</h2>
      <p>Real mountains, real roads, in 3D. Drag to look around, then move the rain slider to see where the danger builds and how much a truck slows down.</p>
    </div>
    <div class="relief">
      <div class="relief-stage" id="rl-stage" tabindex="0" role="img" aria-label="3D model of a mountain road. Use the arrow keys to rotate."></div>
      <div class="relief-labels" id="rl-labels" aria-hidden="true"><span></span><span></span><span></span><span class="truck"></span></div>
      <div class="seg relief-pick" role="group" aria-label="Corridor">${CORRIDORS.map((c, i) => `<button type="button" data-c="${i}" aria-pressed="${!i}" class="${i ? '' : 'on'}">${c.name}</button>`).join('')}</div>
      <button type="button" class="tool relief-play" id="rl-play" aria-label="Pause animation">${icon('pause')}</button>
      <div class="relief-panel">
        <div class="relief-rain">
          <div class="row" style="justify-content:space-between"><label for="rl-rain">Rain in 24 hours</label><output id="rl-mm" for="rl-rain"></output></div>
          <input id="rl-rain" type="range" min="0" max="250" step="5" value="0">
        </div>
        <div class="relief-nums">
          <div><div class="v num" id="rl-score"></div><div class="l" id="rl-risk"></div></div>
          <div><div class="v num" id="rl-time"></div><div class="l">Truck, one way</div></div>
          <div><div class="v num" id="rl-high"></div><div class="l">High-risk road</div></div>
        </div>
        <a class="btn btn-primary" id="rl-plan" data-link>Plan this route</a>
      </div>
    </div>
    <p class="relief-note">A what-if using ResiliRoute's own risk model, not live conditions. Terrain heights are doubled so the slopes are easier to read.</p>
  </section>`;

export function mountRelief(root) {
  const sec = $('#relief', root), stage = $('#rl-stage', root), slider = $('#rl-rain', root);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [lA, lPeak, lB, lTruck] = $$('#rl-labels span', root);
  let view = null, net = null, link = null, gone = false, touched = false, playing = !reduced, sweep = 0;

  const place = (el, [x, y], below) => { el.style.transform = `translate(${x.toFixed(1)}px, ${(y + (below ? 24 : 0)).toFixed(1)}px) translate(-50%, ${below ? 0 : -100}%)`; };
  const onFrame = (f) => {
    place(lA, f.marks[0], true); place(lPeak, f.marks[1]); place(lB, f.marks[2], true); place(lTruck, f.truck);
    const [px, py] = f.marks[1], hits = ([x, y], h) => Math.abs(px - x) < 135 && Math.abs(py - 20 - (y + h)) < 32;
    lPeak.style.opacity = hits(f.truck, -20) || hits(f.marks[0], 36) || hits(f.marks[2], 36) ? 0 : 1;
    lTruck.innerHTML = `<i style="background:${riskHex(f.risk * 100)}"></i>${f.elev.toLocaleString('en-IN')} m`;
  };
  function update() {
    if (!link) return;
    const mm = +slider.value, m = whatIf(link, mm), dry = whatIf(link, 0), cat = imdRainCategory(mm).label;
    const rain = mm < 2.5 ? 'Dry' : `${cat} rain`;
    $('#rl-mm', root).textContent = mm ? `${mm} mm · ${rain}` : 'Dry';
    slider.setAttribute('aria-valuetext', `${mm} millimetres, ${rain}`);
    slider.style.setProperty('--p', `${(mm / 250) * 100}%`);
    $('#rl-score', root).textContent = m.score;
    $('#rl-score', root).dataset.risk = riskLabel(m.score).id;
    $('#rl-risk', root).textContent = riskLabel(m.score).label.replace('Moderate', 'Moderate risk').replace('Severe', 'Severe risk');
    $('#rl-time', root).textContent = fmtDur(m.minutes);
    $('#rl-time', root).title = `${fmtDur(dry.minutes)} when dry`;
    $('#rl-high', root).textContent = `${m.highKm} km`;
    view?.setModel(m, mm);
  }
  async function pick(i) {
    const c = CORRIDORS[i];
    $$('[data-c]', root).forEach((b) => { const on = +b.dataset.c === i; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    const grid = await fetch(`/data/relief/${c.id}.json`).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
    if (gone || !$(`[data-c="${i}"].on`, root)) return;
    link = net.links.find((l) => l.id === c.id);
    const A = NODE_BY_ID[link.a], B = NODE_BY_ID[link.b];
    lA.textContent = A.name; lB.textContent = B.name;
    lPeak.textContent = `Highest point ${(Math.round(link.terrain.maxElev / 10) * 10).toLocaleString('en-IN')} m`;
    lPeak.hidden = link.elev[0] >= link.terrain.maxElev - 60 || link.elev.at(-1) >= link.terrain.maxElev - 60;
    const q = (n) => `${n.lat},${n.lon},${n.name}`;
    $('#rl-plan', root).href = `/plan?${new URLSearchParams({ from: q(A), to: q(B), go: '1' })}`;
    view.setCorridor(link, grid, c.az);
    update();
  }
  const fail = () => { sec.classList.add('no3d'); };

  async function start() {
    try {
      const [{ createRelief }, n] = await Promise.all([import('../lib/relief3d.js'), loadNetwork()]);
      if (gone) return;
      net = n;
      view = createRelief(stage, { theme: document.documentElement.dataset.theme === 'night' ? 'night' : 'day', reduced, onFrame });
      await pick(0);
      sec.classList.add('ready');
    } catch (e) { console.warn('3D view unavailable', e); fail(); }
  }
  const near = new IntersectionObserver(([x]) => { if (x.isIntersecting) { near.disconnect(); start(); } }, { rootMargin: '700px' });
  near.observe(sec);

  // first time it is properly on screen, bring the rain in once to show what the slider does
  const demo = new IntersectionObserver(([x]) => {
    if (!x.isIntersecting) return;
    demo.disconnect();
    if (reduced) return;
    const go = () => { if (gone || touched) return; if (!link) return setTimeout(go, 200); const t0 = performance.now() + 1700;
      const step = (t) => { if (gone || touched) return; const k = Math.min(1, Math.max(0, (t - t0) / 2600)); slider.value = 120 * (k * k * (3 - 2 * k)); update(); if (k < 1) sweep = requestAnimationFrame(step); }; sweep = requestAnimationFrame(step); };
    go();
  }, { threshold: 0.45 });
  demo.observe(stage);

  slider.addEventListener('input', () => { touched = true; update(); });
  $$('[data-c]', root).forEach((b) => b.addEventListener('click', () => view && pick(+b.dataset.c).catch(fail)));
  const play = $('#rl-play', root);
  const paintPlay = () => { play.innerHTML = icon(playing ? 'pause' : 'play'); play.setAttribute('aria-label', playing ? 'Pause animation' : 'Play animation'); };
  play.addEventListener('click', () => { playing = !playing; view?.setPlaying(playing); paintPlay(); });
  paintPlay();
  slider.style.setProperty('--p', '0%');
  return () => { gone = true; cancelAnimationFrame(sweep); near.disconnect(); demo.disconnect(); view?.dispose(); };
}
