// Place autocomplete for an <input>. Local NER towns appear instantly (offline-safe), then OSM results.
import { localPlaces, searchPlaces, reverse } from './geocode.js';
import { icon } from './icons.js';
import { esc } from './format.js';
import { debounce, toast } from './ui.js';

export function attachPlaceInput(input, { onSelect, container = input.parentElement, allowLocate = true } = {}) {
  let box = null, items = [], hl = -1;
  const close = () => { box?.remove(); box = null; hl = -1; };
  const show = (list, loading = false) => {
    items = list;
    if (!box) { box = document.createElement('div'); box.className = 'suggest'; container.appendChild(box); }
    const rows = [];
    if (allowLocate && !input.value.trim()) rows.push(`<button data-i="loc">${icon('locate')}<div><div class="t">Use my current location</div><div class="d">GPS</div></div></button>`);
    list.forEach((p, i) => rows.push(`<button data-i="${i}" class="${i === hl ? 'hl' : ''}">${icon(p.kind === 'town' ? 'pin' : 'search')}<div><div class="t">${esc(p.label)}</div><div class="d">${esc(p.detail || '')}</div></div></button>`));
    if (loading) rows.push(`<div class="empty" style="padding:10px">Searching…</div>`);
    if (!rows.length) { close(); return; }
    box.innerHTML = rows.join('');
  };
  const pick = async (i) => {
    if (i === 'loc') {
      close();
      input.value = 'Locating…';
      try {
        const pos = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 12000 }));
        const { latitude: lat, longitude: lon } = pos.coords;
        const name = (await reverse(lat, lon)) || 'My location';
        input.value = name;
        onSelect({ label: name, lat, lon, kind: 'gps' });
      } catch {
        input.value = '';
        toast('Could not get your location. Allow location access or type a place.', { type: 'err' });
      }
      return;
    }
    const p = items[+i];
    if (!p) return;
    input.value = p.label;
    close();
    onSelect(p);
  };
  const remote = debounce(async (q) => {
    const local = localPlaces(q);
    try {
      const r = await searchPlaces(q);
      if (input.value.trim() !== q) return;
      const seen = new Set(local.map((p) => p.label.toLowerCase()));
      show([...local, ...r.filter((p) => !seen.has(p.label.toLowerCase()))].slice(0, 9));
    } catch (e) {
      if (e.name !== 'AbortError') show(local);
    }
  }, 220);
  input.addEventListener('input', () => {
    const q = input.value;
    hl = -1;
    show(localPlaces(q), q.trim().length >= 2 && navigator.onLine);
    if (q.trim().length >= 2 && navigator.onLine) remote(q.trim());
  });
  input.addEventListener('focus', () => { input.select(); show(localPlaces(input.value === '' ? '' : input.value)); });
  input.addEventListener('keydown', (e) => {
    if (!box) return;
    if (e.key === 'ArrowDown') { hl = Math.min(items.length - 1, hl + 1); show(items); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { hl = Math.max(0, hl - 1); show(items); e.preventDefault(); }
    else if (e.key === 'Enter') { if (items.length) { pick(hl >= 0 ? hl : 0); e.preventDefault(); } }
    else if (e.key === 'Escape') close();
  });
  container.addEventListener('mousedown', (e) => {
    const b = e.target.closest('.suggest button');
    if (b) { e.preventDefault(); pick(b.dataset.i); }
  });
  input.addEventListener('blur', () => setTimeout(close, 120));
  return { close };
}
