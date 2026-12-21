// DOM markers + popups for live hazards (driver reports, events, quakes).
import { Marker, Popup } from './map.js';
import { icon, REPORT_ICON } from '../lib/icons.js';
import { esc, ago, fmtDayTime } from '../lib/format.js';
import { REPORT_TYPES } from '../../shared/risk.js';
import { mesh } from '../lib/mesh.js';
import { toast } from '../lib/ui.js';
import { store } from '../lib/store.js';

const EVENT_COLOR = { Flood: '#2f6f9f', Floods: '#2f6f9f', 'Severe Storms': '#5b6b8a', 'Tropical cyclone': '#5b6b8a', Earthquake: '#7a4fa0', Landslides: '#b3401f' };

export class HazardLayer {
  constructor(map, { onChange } = {}) {
    this.map = map;
    this.markers = new Map();
    this.visible = true;
    this.onChange = onChange;
  }

  set(hz) {
    const items = [];
    for (const r of hz.crowd || []) items.push({ key: r.id, kind: 'crowd', r });
    for (const e of [...(hz.eonet || []), ...(hz.gdacs || [])]) if (e.category !== 'wildfires') items.push({ key: e.id, kind: 'event', r: e });
    const keep = new Set(items.map((i) => i.key));
    for (const [k, m] of this.markers) if (!keep.has(k)) { m.remove(); this.markers.delete(k); }
    for (const it of items) {
      if (this.markers.has(it.key)) continue;
      const m = it.kind === 'crowd' ? this.crowdMarker(it.r) : this.eventMarker(it.r);
      if (this.visible) m.addTo(this.map);
      this.markers.set(it.key, m);
    }
  }

  show(on) {
    this.visible = on;
    for (const m of this.markers.values()) on ? m.addTo(this.map) : m.remove();
  }

  crowdMarker(r) {
    const T = REPORT_TYPES[r.type];
    const el = document.createElement('div');
    el.className = 'hz-marker' + (T.blocks ? ' pulse' : '');
    el.style.background = T.color;
    el.innerHTML = icon(REPORT_ICON[r.type] || 'alert');
    el.title = T.label;
    const mine = store.myReports().includes(r.id);
    const pop = new Popup({ offset: 16, maxWidth: '300px' }).setHTML(`
      <div class="pop">
        <div class="k">Driver report · ${Math.round(r.confidence * 100)}% confidence</div>
        <div class="t">${esc(T.label)}</div>
        <div class="d">${r.road ? esc(r.road) + '<br>' : ''}${r.note ? '“' + esc(r.note) + '”<br>' : ''}Reported ${ago(r.published)} · ${r.confirmations} driver${r.confirmations > 1 ? 's' : ''} confirmed${r.weightT ? `<br>Load limit reported: ${r.weightT} t` : ''}</div>
        ${mine ? '<div class="d muted" style="margin-top:6px">You reported this.</div>' : `<div class="row"><button class="btn btn-sm btn-primary" data-a="confirm">Still there</button><button class="btn btn-sm" data-a="clear">Cleared</button></div>`}
      </div>`);
    pop.on('open', () => {
      pop.getElement()?.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', async () => {
        const res = b.dataset.a === 'confirm' ? await mesh.confirm(r.id) : await mesh.clear(r.id);
        toast(res.queued ? 'Saved — will sync when you are back online.' : b.dataset.a === 'confirm' ? 'Thanks — confirmation shared with drivers.' : 'Thanks — marked as cleared.', { type: 'ok' });
        pop.remove();
        this.onChange?.();
      }));
    });
    return new Marker({ element: el }).setLngLat([r.lon, r.lat]).setPopup(pop);
  }

  eventMarker(e) {
    const el = document.createElement('div');
    el.className = 'hz-marker';
    el.style.background = EVENT_COLOR[e.event] || '#6b7870';
    el.innerHTML = icon(/flood/i.test(e.event) ? 'flood' : /quake/i.test(e.event) ? 'activity' : /storm|cyclone/i.test(e.event) ? 'rain' : 'alert');
    const pop = new Popup({ offset: 16 }).setHTML(`<div class="pop"><div class="k">${esc(e.source)}</div><div class="t">${esc(e.event)}</div><div class="d">${esc(e.headline || '')}<br>${fmtDayTime(e.published)}</div>${e.url ? `<div class="row"><a class="btn btn-sm" href="${esc(e.url)}" target="_blank" rel="noopener">Source ${icon('ext', 'icon-sm')}</a></div>` : ''}</div>`);
    return new Marker({ element: el }).setLngLat([e.lon, e.lat]).setPopup(pop);
  }

  clear() {
    for (const m of this.markers.values()) m.remove();
    this.markers.clear();
  }
}
