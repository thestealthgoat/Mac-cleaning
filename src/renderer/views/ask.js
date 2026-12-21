// Ask Silt: a chat about this Mac's storage, answered by Claude through the
// user's own Claude Code. Two places show the same conversation: its own view
// in the sidebar, and a sheet over any view (⌘K). Claude can only suggest a
// cleanup; a card here is the only way anything moves, after Silt's usual
// Trash confirmation.
import { h, icon, bytes, toast, errorToast, errorText, cleanupToast } from '../ui.js';
import { connectButton, openConnectSheet } from './claude-connect.js';

const api = window.silt;
const chat = { messages: [], busy: false, status: null, activity: null, progress: new Map() };
const panes = new Set();
let ctxRef = null;

function notify() {
  for (const p of [...panes]) {
    if (!p.node.isConnected) panes.delete(p);
    else p.update();
  }
}

const last = () => chat.messages[chat.messages.length - 1];

const TOOL_WORDS = {
  storage_overview: 'Reading your disk',
  system_data: 'Reading System Data',
  large_files: 'Looking for large files',
  apps: 'Reading your apps',
  what_changed: 'Checking what changed',
  propose_cleanup: 'Making a cleanup card',
};

api.assistant.onEvent((ev) => {
  if (ev.type === 'tool') chat.activity = TOOL_WORDS[ev.name] || 'Working';
  if (ev.type === 'delta' || ev.type === 'text') {
    let m = last();
    if (!m || m.role !== 'assistant' || m.closed) {
      m = { role: 'assistant', text: '' };
      chat.messages.push(m);
    }
    m.text = ev.type === 'delta' ? m.text + ev.text : ev.text;
    chat.activity = null;
  }
  if (ev.type === 'tool') {
    const m = last();
    if (m?.role === 'assistant') m.closed = true; // text after a tool call starts a new bubble
  }
  if (ev.type === 'done') {
    chat.busy = false;
    chat.activity = null;
    const m = last();
    if (m?.role === 'assistant') m.closed = true;
    if (ev.error && !ev.stopped) chat.messages.push({ role: 'error', text: ev.signin ? 'Claude Code isn’t signed in.' : ev.error, signin: ev.signin });
  }
  notify();
});

api.assistant.onProposal((p) => {
  chat.messages.push({ role: 'proposal', proposal: p, keep: new Set(p.items.map(keyOf)), state: 'pending' });
  notify();
});

api.assistant.onProgress((p) => {
  chat.progress.set(p.id, p);
  const bar = document.querySelectorAll(`[data-ask-progress="${p.id}"]`);
  bar.forEach((el) => el.replaceChildren(...progressParts(p)));
});

const keyOf = (it) => (it.kind === 'catalog' ? `c:${it.id}` : `p:${it.path}`);

async function refreshStatus() {
  try {
    chat.status = await api.assistant.status();
  } catch {
    chat.status = { claudeCode: false };
  }
  notify();
}

async function send(text) {
  const q = text.trim();
  if (!q || chat.busy) return;
  chat.messages.push({ role: 'user', text: q });
  chat.busy = true;
  chat.activity = 'Thinking';
  notify();
  try {
    const r = await api.assistant.send(q);
    if (r?.needsSetup) {
      chat.busy = false;
      chat.activity = null;
      chat.messages.pop();
      await refreshStatus();
    }
  } catch (err) {
    chat.busy = false;
    chat.activity = null;
    chat.messages.push({ role: 'error', text: errorText(err) });
    notify();
  }
}

function newChat() {
  api.assistant.newChat();
  chat.messages = [];
  chat.busy = false;
  chat.activity = null;
  notify();
}

// ---- answer text: plain lines, "- " lists and **bold**, built as text nodes (never HTML)
function inline(text) {
  return text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((part) => (part.startsWith('**') && part.endsWith('**') ? h('b', {}, part.slice(2, -2)) : part));
}
function richText(text) {
  const out = [];
  let list = null;
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*(?:[-•*]|\d+\.)\s+(.*)$/);
    if (bullet) {
      if (!list) out.push((list = h('ul', {})));
      list.append(h('li', {}, inline(bullet[1])));
      continue;
    }
    list = null;
    if (line.trim()) out.push(h('p', {}, inline(line.replace(/^#+\s*/, ''))));
  }
  return out;
}

// ---- cleanup cards
function itemSize(it) {
  if (it.kind !== 'catalog') return it.bytes ?? null;
  const found = ctxRef?.state.hidden?.items.find((x) => x.id === it.id);
  return found ? found.uniqueBytes : null;
}

function sizePaths(m) {
  for (const it of m.proposal.items) {
    if (it.kind === 'path' && it.bytes === undefined) {
      it.bytes = null;
      api.sizeOf(it.path).then((r) => {
        it.bytes = r?.bytes ?? null;
        notify();
      }, () => {});
    }
  }
}

function fmtTime(s) {
  if (!Number.isFinite(s) || s <= 0) return 'Almost done';
  if (s < 60) return `About ${Math.max(1, Math.round(s))} seconds left`;
  const m = Math.round(s / 60);
  return `About ${m} minute${m === 1 ? '' : 's'} left`;
}

function progressParts(p) {
  const frac = p.bytesTotal ? p.bytesDone / p.bytesTotal : p.total ? p.done / p.total : 0;
  const elapsed = (Date.now() - p.started) / 1000;
  const left = frac > 0.02 ? (elapsed / frac) * (1 - frac) : NaN;
  return [
    h('div', { class: 'ask-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(frac * 100)) }, h('div', { style: { width: `${Math.max(2, frac * 100)}%` } })),
    h('div', { class: 'ask-bar-text' }, `${bytes(p.bytesDone)} of ${bytes(p.bytesTotal)} · ${frac > 0.02 ? fmtTime(left) : 'Starting'}`),
  ];
}

function proposalCard(m) {
  const p = m.proposal;
  sizePaths(m);
  if (m.state === 'done') {
    return h('div', { class: 'ask-card done' }, h('div', { class: 'ask-card-title' }, p.title), h('div', { class: 'ask-card-note' }, m.result));
  }
  if (m.state === 'dismissed') {
    return h('div', { class: 'ask-card done' }, h('div', { class: 'ask-card-title' }, p.title), h('div', { class: 'ask-card-note' }, 'Not now. Nothing was moved.'));
  }
  const kept = p.items.filter((it) => m.keep.has(keyOf(it)));
  const total = kept.reduce((s, it) => s + (itemSize(it) || 0), 0);
  const running = m.state === 'running';
  const run = async () => {
    m.state = 'running';
    notify();
    try {
      const res = await api.assistant.runProposal({ id: p.id, keys: kept.map(keyOf) });
      if (res?.cancelled) {
        m.state = 'pending';
      } else {
        m.state = 'done';
        m.result = res.moved
          ? `Moved ${res.moved} item${res.moved === 1 ? '' : 's'} (${bytes(res.bytes)}) to the Trash${res.failed ? `. ${res.failed} skipped` : ''}. Empty the Trash to free the space.`
          : 'Nothing could be moved.';
        cleanupToast(res);
        ctxRef?.refreshOverview?.().catch(() => {});
      }
    } catch (err) {
      m.state = 'pending';
      errorToast(errorText(err));
    }
    notify();
  };
  return h(
    'div',
    { class: 'ask-card' },
    h('div', { class: 'ask-card-head' }, h('div', { class: 'ask-card-title' }, p.title), h('div', { class: 'ask-card-total num' }, total ? bytes(total) : '')),
    p.reason ? h('div', { class: 'ask-card-note' }, p.reason) : null,
    h(
      'div',
      { class: 'ask-items' },
      p.items.map((it) => {
        const id = `ask-${p.id}-${keyOf(it)}`;
        const size = itemSize(it);
        return h(
          'label',
          { class: 'ask-item', for: id },
          h('input', {
            type: 'checkbox', id, checked: m.keep.has(keyOf(it)), disabled: running,
            onchange: (e) => {
              if (e.target.checked) m.keep.add(keyOf(it));
              else m.keep.delete(keyOf(it));
              notify();
            },
          }),
          h('span', { class: 'ask-item-name' }, it.name || it.display, it.display && it.kind === 'path' ? h('span', { class: 'ask-item-path' }, it.display) : null),
          it.safety ? h('span', { class: `ask-safety ${it.safety}` }, it.safety === 'safe' ? 'Safe' : 'Review') : null,
          h('span', { class: 'num ask-item-size' }, size == null ? '' : bytes(size)),
        );
      }),
    ),
    p.refused?.length ? h('div', { class: 'ask-card-note' }, `${p.refused.length} item${p.refused.length === 1 ? '' : 's'} left out because Silt protects ${p.refused.length === 1 ? 'it' : 'them'}.`) : null,
    running ? h('div', { class: 'ask-progress', 'data-ask-progress': p.id }, chat.progress.has(p.id) ? progressParts(chat.progress.get(p.id)) : []) : null,
    h(
      'div',
      { class: 'ask-card-actions' },
      h('button', { class: 'btn primary', disabled: running || !kept.length, onclick: run }, running ? 'Moving…' : 'Move to Trash…'),
      h('button', { class: 'btn ghost', disabled: running, onclick: () => ((m.state = 'dismissed'), notify()) }, 'Not now'),
    ),
  );
}

// ---- setup (no Claude Code found)
function setupCard() {
  return h(
    'div',
    { class: 'ask-setup' },
    h('div', { class: 'ask-card' },
      h('div', { class: 'ask-card-title' }, 'Chat in the Claude app'),
      h('div', { class: 'ask-card-note' }, 'Connect Silt to the Claude desktop app and ask there. Cleanups Claude suggests come back here for you to approve.'),
      h('div', { class: 'ask-card-actions' }, h('button', { class: 'btn primary', onclick: () => openConnectSheet() }, 'Connect to Claude'))),
    h('div', { class: 'ask-card' },
      h('div', { class: 'ask-card-title' }, 'Or chat here with Claude Code'),
      h('div', { class: 'ask-card-note' }, 'Silt didn’t find Claude Code on this Mac. Install it from claude.com/code and sign in once in Terminal. Silt finds it after that.'),
      h('div', { class: 'ask-card-actions' }, h('button', { class: 'btn', onclick: refreshStatus }, 'Check again'))),
  );
}

function signinError() {
  return h(
    'div',
    { class: 'ask-msg error', role: 'alert' },
    h('p', {}, 'Claude Code isn’t signed in, so Silt can’t answer here.'),
    h('p', { class: 'ask-card-note' }, 'Connect Silt to the Claude app and ask there instead, or open Terminal, type claude, sign in, and ask again.'),
    h('div', { class: 'ask-card-actions' }, h('button', { class: 'btn primary small', onclick: () => openConnectSheet() }, 'Connect to Claude')),
  );
}

const STARTERS = ['Why is my System Data so big?', 'What grew since yesterday?', 'Which apps haven’t I used in months?', 'What are my biggest files?'];

function emptyState(compact) {
  return h(
    'div',
    { class: 'ask-empty' },
    compact ? null : h('p', {}, 'Ask anything about your storage. Claude answers with what Silt measured on this Mac and can suggest cleanups for you to approve.'),
    h('div', { class: 'ask-starters' }, STARTERS.map((s) => h('button', { class: 'ask-chip', onclick: () => send(s) }, s))),
    h('p', { class: 'ask-fine' }, 'Answers come from Claude through your own Claude Code. Silt sends it sizes and folder names, never your files.'),
  );
}

function messageNode(m) {
  if (m.role === 'user') return h('div', { class: 'ask-msg user' }, m.text);
  if (m.role === 'assistant') return h('div', { class: 'ask-msg assistant' }, richText(m.text));
  if (m.role === 'error') return m.signin ? signinError() : h('div', { class: 'ask-msg error', role: 'alert' }, m.text);
  if (m.role === 'proposal') return proposalCard(m);
  return null;
}

function composer(compact, onSent) {
  const field = h('textarea', { class: 'ask-input', rows: '1', placeholder: 'Ask about your storage', 'aria-label': 'Ask about your storage' });
  const grow = () => {
    field.style.height = 'auto';
    field.style.height = `${Math.min(140, field.scrollHeight)}px`;
  };
  const submit = () => {
    const v = field.value;
    if (!v.trim() || chat.busy) return;
    field.value = '';
    grow();
    send(v);
    onSent?.();
  };
  field.addEventListener('input', grow);
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  const sendBtn = h('button', { class: 'ask-send', 'aria-label': 'Send', onclick: submit }, icon('up'));
  const stopBtn = h('button', { class: 'ask-send stop', 'aria-label': 'Stop answering', onclick: () => api.assistant.stop() }, icon('stop'));
  const wrap = h('div', { class: `ask-composer ${compact ? 'compact' : ''}` }, field, sendBtn, stopBtn);
  return {
    node: wrap,
    field,
    sync() {
      sendBtn.hidden = chat.busy;
      stopBtn.hidden = !chat.busy;
    },
  };
}

function chatPane({ compact = false, onSent } = {}) {
  const list = h('div', { class: 'ask-list', 'aria-live': 'polite' });
  const comp = composer(compact, onSent);
  const node = h('div', { class: `ask-pane ${compact ? 'compact' : ''}` }, list, comp.node);
  const pane = {
    node,
    focus: () => comp.field.focus(),
    update() {
      const ready = chat.status?.claudeCode;
      const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
      if (chat.status && !ready) list.replaceChildren(setupCard());
      else if (!chat.messages.length) list.replaceChildren(emptyState(compact));
      else {
        const nodes = chat.messages.map(messageNode);
        if (chat.activity) nodes.push(h('div', { class: 'ask-activity' }, h('span', { class: 'ask-dot', 'aria-hidden': 'true' }), `${chat.activity}…`));
        list.replaceChildren(...nodes.filter(Boolean));
      }
      comp.node.hidden = !!chat.status && !ready;
      comp.sync();
      if (stick) list.scrollTop = list.scrollHeight;
    },
  };
  panes.add(pane);
  pane.update();
  if (!chat.status) refreshStatus();
  return pane;
}

/** The Ask Silt view in the sidebar. */
export function renderAsk(ctx) {
  ctxRef = ctx;
  const pane = chatPane();
  const head = h(
    'div',
    { class: 'view-head ask-head' },
    h('div', {}, h('h1', {}, 'Ask Silt')),
    h('div', { class: 'actions' }, chat.messages.length ? h('button', { class: 'btn ghost', onclick: newChat }, 'New chat') : null, connectButton()),
  );
  const node = h('div', { class: 'ask-view' }, head, pane.node);
  queueMicrotask(() => pane.focus());
  return node;
}

/** The sheet over any view (⌘K). Esc or a click outside closes it; the conversation is the same one. */
export function openAskSheet(ctx) {
  ctxRef = ctx;
  const existing = document.querySelector('.ask-sheet-backdrop');
  if (existing) return existing.querySelector('.ask-input')?.focus();
  if (ctx.state.route === 'ask') return document.querySelector('.ask-view .ask-input')?.focus();
  const opener = document.activeElement;
  const pane = chatPane({ compact: true });
  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
    opener?.focus?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      if (document.querySelector('.connect-sheet-backdrop')) return; // Esc closes Connect to Claude first
      e.preventDefault();
      close();
    }
  };
  const sheet = h(
    'section',
    { class: 'ask-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Ask Silt' },
    h(
      'div',
      { class: 'ask-sheet-head' },
      h('h2', {}, 'Ask Silt'),
      h('button', { class: 'btn ghost small', onclick: () => (close(), ctx.go('ask')) }, 'Open in Ask Silt'),
    ),
    pane.node,
  );
  const backdrop = h('div', { class: 'ask-sheet-backdrop', onmousedown: (e) => e.target === backdrop && close() }, sheet);
  document.body.append(backdrop);
  document.addEventListener('keydown', onKey, true);
  pane.focus();
}

// Cards suggested from the Claude desktop app while Silt was closed.
api.assistant.inbox().then((list) => {
  for (const p of list || []) chat.messages.push({ role: 'proposal', proposal: p, keep: new Set(p.items.map(keyOf)), state: 'pending' });
  if (list?.length) notify();
}, () => {});
