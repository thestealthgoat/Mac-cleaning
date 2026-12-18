import { h, icon, bytes, setHome, toast, errorToast, errorText } from './ui.js';
import { maybePromptForFda } from './views/fda-prompt.js';
import { renderOverview } from './views/overview.js';
import { renderHidden } from './views/hidden.js';
import { renderExplorer } from './views/explorer.js';
import { renderLarge } from './views/large.js';
import { renderDupes } from './views/dupes.js';
import { renderAbout } from './views/about.js';
import { renderProjects } from './views/projects.js';
import { renderUninstall } from './views/uninstall.js';
import { renderAsk, openAskSheet } from './views/ask.js';

const api = window.silt;

// Shared, in-memory app state. Views read from and write to this.
export const state = {
  overview: null,
  hidden: null,
  hiddenScanning: false,
  hiddenProgress: null,
  explorerPath: null,
  large: null,
  dupes: null,
  projects: null,
  plugins: null,
  jobProgress: null,
  route: 'overview',
  update: null,
};

const ROUTES = [
  { id: 'overview', label: 'Overview', icon: 'overview', render: renderOverview, key: 1 },
  { id: 'hidden', label: 'System Data', icon: 'hidden', render: renderHidden, key: 2 },
  { id: 'projects', label: 'Projects', icon: 'projects', render: renderProjects, key: 3 },
  { id: 'explorer', label: 'Explorer', icon: 'explorer', render: renderExplorer, key: 4 },
  { id: 'large', label: 'Large Files', icon: 'large', render: renderLarge, key: 5 },
  { id: 'dupes', label: 'Duplicates', icon: 'dupes', render: renderDupes, key: 6 },
  { id: 'uninstall', label: 'Uninstall', icon: 'uninstall', render: renderUninstall, key: 7 },
  { id: 'ask', label: 'Ask Silt', icon: 'ask', render: renderAsk, key: 8, divider: true },
  { id: 'about', label: 'About', icon: 'about', render: renderAbout },
];

export function go(route, opts = {}) {
  state.route = route;
  Object.assign(state, opts);
  renderNav();
  render();
}

export function render() {
  const view = document.getElementById('view');
  const r = ROUTES.find((x) => x.id === state.route) || ROUTES[0];
  const same = view.dataset.route === r.id;
  const scroll = same ? view.scrollTop : 0;
  const node = r.render({ api, state, go, render, refreshOverview, runHiddenScan, refreshBreakdown, start });
  if (!same) node.classList.add('view-enter'); // animate only when switching screens
  view.replaceChildren(node);
  view.dataset.route = r.id;
  view.scrollTop = scroll;
}

function renderNav() {
  const nav = document.getElementById('nav');
  nav.replaceChildren(
    ...ROUTES.map((r) => {
      let badge = null;
      if (r.id === 'hidden' && state.hidden) badge = bytes(state.hidden.totals.reclaimableSafe, 0);
      if (r.id === 'hidden' && state.hiddenScanning) badge = '…';
      return [r.divider ? h('div', { class: 'nav-divider', role: 'separator' }) : null, h(
        'button',
        { class: `nav-item ${state.route === r.id ? 'active' : ''}`, onclick: () => go(r.id), title: r.key ? `${r.label}  ⌘${r.key}` : r.label },
        icon(r.icon),
        h('span', {}, r.label),
        badge ? h('span', { class: 'badge' }, badge) : null,
      )];
    }).flat().filter(Boolean),
  );
  const foot = document.getElementById('sidebar-foot');
  const c = state.overview?.capacity;
  if (c) {
    const used = c.total - c.free;
    foot.replaceChildren(
      h('div', {}, `${bytes(c.free)} free of ${bytes(c.total)}`),
      h('div', { class: 'mini-bar' }, h('div', { style: { width: `${(used / c.total) * 100}%` } })),
      h('div', {}, `Macintosh HD · ${Math.round((used / c.total) * 100)}% used`),
    );
  }
}

export async function refreshOverview() {
  try {
    state.overview = await api.overview();
    state.overviewError = null;
  } catch (err) {
    state.overviewError = errorText(err);
    errorToast(`Couldn’t read your disk: ${state.overviewError}`);
    render();
    throw err;
  }
  setHome(state.overview.home);
  if (!state.explorerPath) state.explorerPath = state.overview.home;
  renderNav();
  render();
}

/**
 * Measured disk breakdown (Applications, System Data, your files) and then the
 * slower search for installer copies. Runs after the System Data scan so the
 * two don't compete for the disk.
 */
export async function refreshBreakdown() {
  if (state.breakdownLoading) return;
  state.breakdownLoading = true;
  render();
  try {
    state.breakdown = await api.diskBreakdown({ refresh: !!state.breakdown });
    render();
    const copies = await api.installerCopies();
    if (Array.isArray(copies) && state.breakdown) state.breakdown.installerCopies = copies;
  } catch (err) {
    state.breakdownError = err.message || String(err);
  } finally {
    state.breakdownLoading = false;
  }
  await refreshOverview().catch(() => {});
}

export async function runHiddenScan() {
  if (state.hiddenScanning) return;
  state.hiddenScanning = true;
  state.hiddenProgress = { done: 0, total: 1 };
  state.hiddenError = null;
  renderNav();
  render();
  try {
    state.hidden = await api.scanHidden();
  } catch (err) {
    // Shown on the Overview with a Retry button instead of an endless "Analyzing".
    state.hiddenError = errorText(err);
    errorToast(`Couldn’t finish the scan: ${state.hiddenError}`);
  } finally {
    state.hiddenScanning = false;
  }
  if (state.hiddenError) {
    renderNav();
    render();
    return;
  }
  await refreshOverview().catch(() => {}); // re-evaluates the score with the new data
  if (!state.breakdown) refreshBreakdown();
}

api.onHiddenProgress((p) => {
  state.hiddenProgress = p;
  const bar = document.querySelector('[data-hidden-progress]');
  if (bar) bar.style.width = `${(p.done / p.total) * 100}%`;
});

function progressText(p) {
  const n = (x) => (x ?? 0).toLocaleString();
  if (p.mode === 'projects') return p.phase === 'sizes' ? `${n(p.filesSeen)} folders checked · measuring project sizes…` : `${n(p.filesSeen)} folders checked`;
  if (p.mode === 'plugins') return p.phase === 'sizes' ? 'Measuring sound libraries…' : `${n(p.done)} of ${n(p.total)} plug-ins identified`;
  const hashing = p.phase === 'quick-hash' || p.phase === 'full-hash' ? ` · comparing ${n(p.hashed)} candidates` : '';
  return `${n(p.filesSeen)} files · ${bytes(p.bytesSeen ?? 0)} scanned${hashing}`;
}

api.onJobProgress((p) => {
  state.jobProgress = p;
  const el = document.querySelector('[data-job-progress]');
  if (el) {
    el.textContent = progressText(p);
  }
  if (p.mode === 'by-app') {
    const bar = document.querySelector('[data-byapp-progress]');
    if (bar && p.total) bar.style.width = `${Math.max(8, ((p.done ?? 0) / p.total) * 100)}%`;
  }
  const cur = document.querySelector('[data-job-current]');
  if (cur && p.current) cur.textContent = p.current.replace(state.overview?.home ?? '', '~');
});

function renderUpdateBanner() {
  const el = document.getElementById('update-banner');
  const u = state.update;
  if (!u || u.status !== 'ready') return el.replaceChildren();
  el.replaceChildren(
    h(
      'div',
      { class: 'update-banner' },
      h('img', { src: 'assets/icon.png', alt: '' }),
      h('div', { class: 'grow' }, h('b', {}, `Silt ${u.version} is ready.`), ' Restart to finish updating — it takes a few seconds.'),
      h('button', { class: 'btn small primary', onclick: () => api.installUpdate() }, 'Restart to Update'),
    ),
  );
}

api.onUpdate((u) => {
  state.update = u;
  renderUpdateBanner();
  if (state.route === 'about') render();
});
api.updateStatus().then((u) => {
  state.update = u;
  renderUpdateBanner();
});

api.onMenu(async (m) => {
  if (m.action === 'go') go(m.route);
  else if (m.action === 'ask-sheet') openAskSheet({ api, state, go, render, refreshOverview });
  else if (m.action === 'rescan') runHiddenScan();
  else if (m.action === 'export') {
    const r = await api.exportReport();
    if (r?.ok) toast('Report saved.');
  }
});

renderNav();
render();
api.getSettings().then((s) => (state.settings = s)).catch(() => {});
/** First load; also behind the Overview's Retry button when it failed. */
export function start() {
  return refreshOverview().then(
    () => {
      maybePromptForFda(api, state.overview);
      runHiddenScan();
    },
    () => {},
  );
}
start();
