// One-tap hazard reporting, shared by the planner, navigation and ops views.
import { modal, toast } from './ui.js';
import { icon, REPORT_ICON } from './icons.js';
import { REPORT_TYPES } from '../../shared/risk.js';
import { mesh } from './mesh.js';
import { esc } from './format.js';

const ORDER = ['landslide', 'blocked', 'flood', 'accident', 'bridge', 'traffic', 'fog', 'roadwork'];

export function openReport({ lat, lon, road = '', onDone, speak } = {}) {
  modal((box, close) => {
    let type = null;
    box.innerHTML = `
      <div class="row" style="justify-content:space-between;align-items:start">
        <div><h3>Report a hazard</h3><div class="sub">${lat.toFixed(4)}, ${lon.toFixed(4)}${road ? ' · ' + esc(road) : ''} — shared instantly with drivers on this road.</div></div>
        <button class="btn btn-ghost btn-icon btn-sm" data-x aria-label="Close">${icon('x')}</button>
      </div>
      <div class="report-grid">
        ${ORDER.map((t) => `<button class="report-opt" data-t="${t}"><span class="sw" style="background:${REPORT_TYPES[t].color}">${icon(REPORT_ICON[t], 'icon-sm')}</span>${REPORT_TYPES[t].label}</button>`).join('')}
      </div>
      <div id="extra" style="display:none;margin-top:14px" class="field"><label>Load limit posted on the bridge (tonnes, optional)</label><input class="input" type="number" min="1" max="80" step="0.5" id="wt" placeholder="e.g. 18"></div>
      <div class="field" style="margin-top:14px"><label>Note (optional)</label><input class="input" id="note" maxlength="200" placeholder="e.g. Debris on one lane near km stone 112"></div>
      <div class="row" style="margin-top:18px;justify-content:flex-end">
        <button class="btn" data-x>Cancel</button>
        <button class="btn btn-coral" id="send" disabled>${icon('megaphone', 'icon-sm')} Share report</button>
      </div>`;
    box.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', close));
    box.querySelectorAll('[data-t]').forEach((b) => b.addEventListener('click', () => {
      type = b.dataset.t;
      box.querySelectorAll('[data-t]').forEach((x) => x.classList.toggle('on', x === b));
      box.querySelector('#extra').style.display = type === 'bridge' ? '' : 'none';
      box.querySelector('#send').disabled = false;
    }));
    box.querySelector('#send').addEventListener('click', async () => {
      const btn = box.querySelector('#send');
      btn.disabled = true;
      const wt = parseFloat(box.querySelector('#wt').value);
      const res = await mesh.report({ type, lat, lon, note: box.querySelector('#note').value.trim(), road, weightT: Number.isFinite(wt) ? wt : null });
      close();
      toast(res.queued ? 'No signal — report saved and will be shared as soon as you reconnect.' : 'Report shared with drivers and the control room. Thank you.', { type: 'ok', ms: 5000 });
      speak?.(res.queued ? 'Report saved. It will be shared when signal returns.' : 'Report shared. Thank you.');
      onDone?.(res);
    });
  });
}
