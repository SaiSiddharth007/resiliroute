import { icon } from './icons.js';
import { esc } from './format.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

let toastRoot;
export function toast(msg, { type = 'info', ms = 3800 } = {}) {
  toastRoot ||= document.body.appendChild(h('<div class="toasts" role="status" aria-live="polite"></div>'));
  const ic = type === 'err' ? 'alert' : type === 'ok' ? 'ok' : 'info';
  const el = h(`<div class="toast ${type}">${icon(ic)}<div>${esc(msg)}</div></div>`);
  toastRoot.appendChild(el);
  setTimeout(() => { el.style.transition = 'opacity .25s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 260); }, ms);
}

/** Simple modal. render(el, close) fills the modal body. Returns close(). */
export function modal(render, { dismissable = true } = {}) {
  const scrim = h('<div class="scrim"><div class="modal" role="dialog" aria-modal="true"></div></div>');
  const box = scrim.firstElementChild;
  const close = () => { scrim.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape' && dismissable) close(); };
  if (dismissable) scrim.addEventListener('click', (e) => { if (e.target === scrim) close(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(scrim);
  render(box, close);
  return close;
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
