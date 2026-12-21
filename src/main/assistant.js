'use strict';

/**
 * Ask Silt: a chat about this Mac's storage, answered by Claude.
 *
 * Two ways in, both on the user's own Claude account (no API key in Silt):
 *  1. Inside Silt: Silt starts the user's own Claude Code (`claude -p`) with
 *     Silt's tools served on a private 127.0.0.1 address, and shows the answer.
 *  2. In the Claude desktop app: Silt adds itself as a local connector
 *     (`Silt --mcp`), the same way Oliver Cut connects.
 *
 * Claude can read what Silt measured and propose a cleanup. It can't remove
 * anything: a proposal is a card in Silt, and only the user's click (and then
 * Silt's usual Trash confirmation) moves files.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createMcpServer, serveHttp, serveStdio } = require('../core/assistant/protocol');
const { createSiltTools, INSTRUCTIONS } = require('../core/assistant/tools');
const claudeCli = require('../core/assistant/claude-cli');
const desktop = require('../core/assistant/desktop-connector');

const SCAN_MAX_AGE_MS = 24 * 3600 * 1000;

const SYSTEM_PROMPT = `You are the assistant inside Silt, a Mac storage app. Answer only about this Mac's storage and Silt, using the silt tools for real numbers.
Keep answers short and plain: a sentence or two, then a few short lines if there are several items. Use GB with one decimal.
You cannot delete or move files. When something could be cleaned, call propose_cleanup so the user sees a card in Silt, and say it is waiting for them there.`;

function assistantDir(userData) {
  return path.join(userData, 'assistant');
}

// ---- last scan cache, so the desktop connector can answer without rescanning
function saveScan(userData, hidden) {
  try {
    const dir = assistantDir(userData);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'last-scan.json'), JSON.stringify(hidden), { mode: 0o600 });
  } catch { /* a convenience only */ }
}

function loadScan(userData) {
  try {
    const h = JSON.parse(fs.readFileSync(path.join(assistantDir(userData), 'last-scan.json'), 'utf8'));
    return h && Date.now() - h.scannedAt < SCAN_MAX_AGE_MS ? h : null;
  } catch {
    return null;
  }
}

// ---- proposals that arrive while Silt's window isn't the one asking (desktop connector)
const inboxDir = (userData) => path.join(assistantDir(userData), 'inbox');

function writeInbox(userData, proposal) {
  const dir = inboxDir(userData);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, `${proposal.id}.json`), JSON.stringify(proposal), { mode: 0o600 });
}

function drainInbox(userData) {
  const dir = inboxDir(userData);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /^[0-9a-f-]{36}\.json$/.test(n));
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')));
    } catch { /* half-written; next pass */ continue; }
    fs.rmSync(path.join(dir, n), { force: true });
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

/** Inside the Silt window: chat through the user's Claude Code, plus the desktop connector switch. */
function startChatService({ app, ipcMain, send, getWindow, ctx, Notification, runProposal, dialog }) {
  const userData = app.getPath('userData');
  const dir = assistantDir(userData);
  let endpoint = null; // { url, token, configPath }
  let bin;
  let turn = null;
  let sessionId = null;
  const proposals = new Map(); // id → proposal Silt checked; only these can be run
  const remember = (p) => {
    proposals.set(p.id, p);
    if (proposals.size > 50) proposals.delete(proposals.keys().next().value);
    return p;
  };

  const tools = createSiltTools({
    ...ctx,
    propose: async (p) => {
      send('assistant:proposal', remember(p));
      return { shown: true };
    },
  });
  const server = createMcpServer({ name: 'silt', version: app.getVersion(), instructions: INSTRUCTIONS, tools });

  async function ensureEndpoint() {
    if (endpoint) return endpoint;
    const token = crypto.randomBytes(24).toString('hex');
    const { url } = await serveHttp(server, { token });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const configPath = path.join(dir, 'mcp.json');
    const cfg = { mcpServers: { silt: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } };
    fs.writeFileSync(configPath, JSON.stringify(cfg), { mode: 0o600 });
    endpoint = { url, configPath };
    return endpoint;
  }

  async function status() {
    if (bin === undefined || !bin) bin = await claudeCli.findClaude();
    return {
      claudeCode: !!bin,
      desktop: desktopStatus(),
      busy: !!turn,
    };
  }

  ipcMain.handle('assistant:status', status);

  ipcMain.handle('assistant:send', async (_e, text) => {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Type a question first.');
    if (turn) throw new Error('Silt is still answering.');
    await status();
    if (!bin) return { needsSetup: true };
    const { configPath } = await ensureEndpoint();
    const started = Date.now();
    let streamed = false;
    turn = claudeCli.runTurn({
      bin,
      message: text.slice(0, 4000),
      cwd: dir, // no project files around, so the chat stays about storage
      mcpConfigPath: configPath,
      systemPrompt: SYSTEM_PROMPT,
      sessionId,
      onEvent: (ev) => {
        if (ev.type === 'session') sessionId = ev.id;
        if (ev.type === 'delta') streamed = true;
        if (ev.type === 'text' && streamed) return; // already shown as it streamed
        if (ev.type === 'done') {
          if (ev.id) sessionId = ev.id;
          turn = null;
          const w = getWindow();
          if (!ev.error && Notification?.isSupported() && w && !w.isFocused() && Date.now() - started > 8000) {
            new Notification({ title: 'Silt answered', body: 'Your storage question has an answer.' }).show();
          }
        }
        send('assistant:event', ev);
      },
    });
    return { started: true };
  });

  ipcMain.handle('assistant:stop', async () => {
    turn?.stop();
    return { ok: true };
  });

  ipcMain.handle('assistant:new', async () => {
    turn?.stop();
    sessionId = null;
    return { ok: true };
  });

  // Connect to Claude: only when the person presses the button, and after they say yes.
  const where = () => ({ execPath: process.execPath, appPath: app.getAppPath(), packaged: app.isPackaged });
  const desktopStatus = () => desktop.status(where());
  ipcMain.handle('assistant:desktop-status', async () => desktopStatus());
  ipcMain.handle('assistant:desktop-snippet', async () => desktop.snippet(desktop.connectorEntry(where())));
  ipcMain.handle('assistant:connect-desktop', async (_e, { remove = false } = {}) => {
    const w = getWindow();
    if (dialog && w && !process.env.SILT_SNAP_DIR && !process.env.SILT_E2E) {
      const { response } = await dialog.showMessageBox(w, {
        type: 'question',
        message: remove ? 'Remove Silt from Claude?' : 'Add Silt to Claude?',
        detail: remove
          ? 'Claude will no longer be able to read your storage. Your other Claude settings stay as they are.'
          : 'Silt adds one entry to the Claude app’s settings so Claude can read what Silt measured and suggest cleanups. Your other Claude settings stay as they are, and a copy of the old file is kept next to it. Quit and reopen Claude afterwards.',
        buttons: [remove ? 'Remove from Claude' : 'Add to Claude', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
      });
      if (response !== 0) return { canceled: true, ...desktopStatus() };
    }
    return desktop.write({ ...where(), remove });
  });

  ipcMain.handle('assistant:inbox', async () => drainInbox(userData).map(remember));

  // The user's click on a card. Only cards Silt itself made can run, and only their own items.
  ipcMain.handle('assistant:run-proposal', async (_e, { id, keys } = {}) => {
    const p = proposals.get(id);
    if (!p) throw new Error('That suggestion is out of date. Ask again.');
    const chosen = new Set(Array.isArray(keys) ? keys : []);
    const items = p.items.filter((it) => chosen.has(it.kind === 'catalog' ? `c:${it.id}` : `p:${it.path}`));
    if (!items.length) return { moved: 0, failed: 0, bytes: 0, results: [] };
    const res = await runProposal(p, items, (prog) => send('assistant:progress', { id, ...prog }));
    if (!res.cancelled) {
      proposals.delete(id);
      const w = getWindow();
      if (res.moved && Notification?.isSupported() && w && !w.isFocused()) {
        new Notification({ title: 'Cleanup finished', body: `${res.moved} item${res.moved === 1 ? '' : 's'} moved to the Trash.` }).show();
      }
    }
    return res;
  });

  // Cards proposed from the Claude desktop app while Silt is open.
  try {
    fs.mkdirSync(inboxDir(userData), { recursive: true, mode: 0o700 });
    fs.watch(inboxDir(userData), () => {
      for (const p of drainInbox(userData)) send('assistant:proposal', remember(p));
    });
  } catch { /* the card still shows next launch */ }
}

/** `Silt --mcp`: the connector the Claude desktop app starts. No window; stdout carries only protocol messages. */
function runConnector({ app, ctx }) {
  console.log = console.info = (...a) => process.stderr.write(a.join(' ') + '\n');
  const userData = app.getPath('userData');
  const tools = createSiltTools({
    ...ctx,
    propose: async (p) => {
      writeInbox(userData, p);
      return { shown: false };
    },
  });
  const server = createMcpServer({ name: 'silt', version: app.getVersion(), instructions: INSTRUCTIONS, tools });
  return serveStdio(server);
}

module.exports = { startChatService, runConnector, saveScan, loadScan, drainInbox, SYSTEM_PROMPT };
