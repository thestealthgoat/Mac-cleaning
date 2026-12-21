// Connect to Claude: adds Silt to the Claude desktop app as a local connector,
// the same way Kiln connects. Opened from Ask Silt (the header button, the
// "not signed in" message, and the setup card). Nothing changes until the
// person presses the button and says yes in the dialog.
import { h, icon, toast, errorText } from '../ui.js';

const api = window.silt;
let status = null; // { installed, state, place }
const listeners = new Set();

export function onConnectChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function loadConnectStatus() {
  try {
    status = await api.assistant.desktopStatus();
  } catch {
    status = null;
  }
  for (const fn of listeners) fn(status);
  return status;
}

export const connectStatus = () => status;

/** The small header button: its words say where things stand. */
export function connectButton() {
  const b = h('button', { class: 'btn ghost small ask-connect-btn', onclick: () => openConnectSheet() });
  const paint = (s) => {
    const on = s?.state === 'current';
    const stale = s?.state === 'outdated';
    b.replaceChildren(icon(on ? 'check' : 'link'), h('span', {}, on ? 'Connected to Claude' : stale ? 'Update Claude connection' : 'Connect to Claude'));
    b.classList.toggle('on', on);
  };
  paint(status);
  const off = onConnectChange((s) => (b.isConnected ? paint(s) : off()));
  if (!status) loadConnectStatus();
  return b;
}

export function openConnectSheet() {
  if (document.querySelector('.connect-sheet-backdrop')) return;
  const opener = document.activeElement;
  const body = h('div', { class: 'connect-body' });
  let message = null; // a failure from the last press
  let justAdded = false; // "quit and reopen Claude" shows only right after adding

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
    off();
    opener?.focus?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  async function press(btn, remove) {
    btn.disabled = true;
    try {
      const r = await api.assistant.connectDesktop({ remove });
      if (r?.canceled) {
        btn.disabled = false;
        return;
      }
      message = null;
      justAdded = !remove;
    } catch (err) {
      message = errorText(err);
    }
    await loadConnectStatus();
    body.querySelector('[data-key="main"]')?.focus();
  }

  const mainBtn = (label, remove, kind = 'primary', disabled = false) => {
    const b = h('button', { class: `btn ${kind}`.trim(), 'data-key': 'main', disabled }, label);
    b.addEventListener('click', () => press(b, remove));
    return b;
  };
  const removeBtn = () => {
    const b = h('button', { class: 'btn ghost' }, 'Remove from Claude');
    b.addEventListener('click', () => press(b, true));
    return b;
  };

  function byHand() {
    const pre = h('pre', { class: 'connect-config', tabindex: '0', 'aria-label': 'Claude settings for Silt' }, '…');
    api.assistant.desktopSnippet().then((t) => (pre.textContent = t), () => (pre.textContent = ''));
    const copy = h('button', { class: 'btn small' }, icon('copy'), h('span', {}, 'Copy the settings'));
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pre.textContent);
        toast('Copied the Claude settings.');
      } catch {
        toast('Select the settings text and copy it with Command-C.');
      }
    });
    return h(
      'details',
      { class: 'connect-hand' },
      h('summary', {}, 'Add it by hand instead'),
      h('ol', {}, h('li', {}, 'In Claude, open Settings › Developer and click Edit Config.'), h('li', {}, 'Add the “silt” entry below inside “mcpServers” (keep anything already there), and save.'), h('li', {}, 'Quit Claude and open it again.')),
      pre,
      h('div', { class: 'connect-row' }, copy),
    );
  }

  function render(s) {
    const parts = [];
    if (!s) {
      parts.push(h('p', { class: 'connect-note', role: 'status' }, 'Checking…'));
      body.replaceChildren(...parts);
      return;
    }
    if (message) parts.push(h('p', { class: 'connect-notice bad', role: 'alert' }, message));
    if (s.place === 'disk-image') parts.push(h('p', { class: 'connect-notice warn' }, 'Silt is running from the installer disk. Drag it into your Applications folder, open it from there, then connect.'));
    else if (s.place) parts.push(h('p', { class: 'connect-notice warn' }, 'Move Silt into your Applications folder and open it from there, then connect.'));
    else if (!s.installed) parts.push(h('p', { class: 'connect-notice warn' }, 'The Claude app isn’t on this Mac yet. Install it from claude.ai/download and sign in, then come back here.'));
    const can = !s.place;
    if (s.state === 'current') {
      parts.push(
        h('div', { class: 'connect-notice good', role: 'status' }, h('p', { class: 'connect-notice-title' }, icon('check'), 'Added to Claude'), justAdded ? h('p', {}, 'Quit Claude (Command-Q) and open it again, then ask Claude about your storage.') : null),
        h('div', { class: 'connect-row' }, (() => {
          const b = removeBtn();
          b.dataset.key = 'main';
          return b;
        })()),
      );
    } else if (s.state === 'outdated') {
      parts.push(h('p', { class: 'connect-notice warn' }, 'Silt has moved or been updated since you connected it, so Claude can’t start it.'), h('div', { class: 'connect-row' }, mainBtn('Update the Claude connection', false, 'primary', !can), removeBtn()));
    } else if (s.state === 'unreadable') {
      parts.push(h('p', { class: 'connect-notice bad' }, 'Claude’s settings file has a mistake in it, so Silt won’t change it. Add Silt by hand instead (below).'));
    } else {
      parts.push(h('p', { class: 'connect-state', role: 'status' }, 'Not added to Claude'), h('div', { class: 'connect-row' }, mainBtn('Add Silt to Claude', false, 'primary', !can)));
    }
    const hand = byHand();
    if (s.state === 'unreadable') hand.open = true;
    parts.push(hand);
    body.replaceChildren(...parts);
  }

  const sheet = h(
    'section',
    { class: 'ask-sheet connect-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'connect-title', 'aria-describedby': 'connect-about' },
    h('div', { class: 'ask-sheet-head' }, h('h2', { id: 'connect-title' }, 'Connect to Claude'), h('button', { class: 'btn ghost small', onclick: () => close() }, 'Done')),
    h('p', { class: 'connect-note', id: 'connect-about' }, 'Chat with Claude about your storage in the Claude app, on your Claude plan, with no extra bill. Claude sees sizes and folder names, never your files. Cleanups it suggests come back here for you to approve.'),
    body,
  );
  const backdrop = h('div', { class: 'ask-sheet-backdrop connect-sheet-backdrop', onmousedown: (e) => e.target === backdrop && close() }, sheet);
  const off = onConnectChange(render);
  render(status);
  document.body.append(backdrop);
  document.addEventListener('keydown', onKey, true);
  loadConnectStatus().then(() => (body.querySelector('[data-key="main"]') || sheet.querySelector('.ask-sheet-head .btn'))?.focus());
}
