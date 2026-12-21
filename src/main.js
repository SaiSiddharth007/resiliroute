import './styles/main.css';
import { icon, LOGO } from './lib/icons.js';
import { store } from './lib/store.js';
import { flushOutbox } from './lib/mesh.js';
import { toast } from './lib/ui.js';

const ROUTES = {
  '/': () => import('./views/home.js'),
  '/plan': () => import('./views/plan.js'),
  '/ops': () => import('./views/ops.js'),
  '/insights': () => import('./views/insights.js'),
};

function autoTheme() {
  const pref = store.settings.theme;
  if (pref === 'day' || pref === 'night') return pref;
  const h = new Date(Date.now() + 5.5 * 3600e3).getUTCHours();
  return h >= 18 || h < 5 ? 'night' : 'day';
}
export function applyTheme() {
  document.documentElement.dataset.theme = autoTheme();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', autoTheme() === 'night' ? '#0c1310' : '#1e3a2c');
}

const app = document.getElementById('app');
app.innerHTML = `
  <header class="topnav">
    <a class="brand" href="/" data-link>${LOGO}<span>ResiliRoute</span></a>
    <nav id="mainnav">
      <a href="/plan" data-link>Plan a route</a>
      <a href="/ops" data-link>Live operations</a>
      <a href="/insights" data-link>Insights</a>
    </nav>
    <div class="spacer"></div>
    <span class="net-pill" id="netpill"><span class="dot"></span><span>Live</span></span>
    <button class="btn btn-ghost btn-icon btn-sm" id="themebtn" title="Day / night map"></button>
    <button class="btn btn-ghost btn-icon btn-sm nav-burger" id="burger" aria-label="Menu">${icon('menu')}</button>
  </header>
  <main id="view"></main>`;

const view = document.getElementById('view');
let cleanup = null;
let currentPath = null;

async function render(path, hash) {
  const load = ROUTES[path] || ROUTES['/'];
  document.querySelectorAll('#mainnav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === path));
  document.getElementById('mainnav').classList.remove('open');
  if (path !== currentPath || !hash) {
    try { cleanup?.(); } catch {}
    cleanup = null;
    currentPath = path;
    view.innerHTML = '';
    const mod = await load();
    cleanup = await mod.mount(view, new URLSearchParams(location.search));
    if (!hash) window.scrollTo(0, 0);
  }
  if (hash) requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' }));
  document.body.dataset.view = path.slice(1) || 'home';
}

export function navigate(url, { replace = false } = {}) {
  const u = new URL(url, location.origin);
  if (replace) history.replaceState({}, '', u.pathname + u.search + u.hash);
  else history.pushState({}, '', u.pathname + u.search + u.hash);
  render(u.pathname, u.hash.slice(1));
}
window.__navigate = navigate;

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  navigate(a.getAttribute('href'));
});
window.addEventListener('popstate', () => render(location.pathname, location.hash.slice(1)));

document.getElementById('burger').addEventListener('click', () => document.getElementById('mainnav').classList.toggle('open'));

const themeBtn = document.getElementById('themebtn');
function paintThemeBtn() { themeBtn.innerHTML = icon(document.documentElement.dataset.theme === 'night' ? 'sun' : 'moon'); }
themeBtn.addEventListener('click', () => {
  store.saveSettings({ theme: document.documentElement.dataset.theme === 'night' ? 'day' : 'night' });
  applyTheme();
  paintThemeBtn();
  const p = currentPath; currentPath = null;
  render(p, '');
});

function netStatus() {
  const pill = document.getElementById('netpill');
  pill.classList.toggle('offline', !navigator.onLine);
  pill.lastElementChild.textContent = navigator.onLine ? 'Live' : 'Offline mode';
}
window.addEventListener('online', async () => { netStatus(); const n = await flushOutbox(); if (n) toast(`Back online — ${n} queued report${n > 1 ? 's' : ''} shared.`, { type: 'ok' }); });
window.addEventListener('offline', () => { netStatus(); toast('No signal — switching to offline routing with your last downloaded network.'); });

applyTheme();
paintThemeBtn();
netStatus();
render(location.pathname, location.hash.slice(1));
flushOutbox();

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
