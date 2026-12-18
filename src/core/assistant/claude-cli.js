'use strict';

/**
 * Silt's chat runs through the user's own Claude Code, installed and signed
 * in by them through Anthropic's own sign-in. Silt never sees, stores or
 * passes Claude credentials: it starts the unmodified `claude` program,
 * gives it Silt's tools (and only those) and shows the answer.
 * Usage is the user's own, on their Claude plan or API key.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// Built-in Claude Code tools the chat must never use: Silt's tools are the only way in.
const DENIED_TOOLS = ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'Task', 'TodoWrite', 'KillShell', 'BashOutput'];

function candidatePaths(home = os.homedir()) {
  return [
    path.join(home, '.local', 'bin', 'claude'),
    path.join(home, '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    path.join(home, '.npm-global', 'bin', 'claude'),
    path.join(home, '.bun', 'bin', 'claude'),
    path.join(home, '.volta', 'bin', 'claude'),
  ];
}

function isExecutable(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile() || fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Where `claude` is, or null. Apps opened from the Dock don't get the shell's PATH, so known spots come first. */
async function findClaude({ home = os.homedir(), check = isExecutable, shellLookup = loginShellLookup } = {}) {
  for (const p of candidatePaths(home)) if (check(p)) return p;
  const viaShell = await shellLookup().catch(() => null);
  return viaShell && check(viaShell) ? viaShell : null;
}

function loginShellLookup() {
  return new Promise((resolve) => {
    const sh = process.env.SHELL && path.isAbsolute(process.env.SHELL) ? process.env.SHELL : '/bin/zsh';
    const child = spawn(sh, ['-lc', 'command -v claude'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('close', () => {
      const line = out.trim().split('\n').pop();
      resolve(line && path.isAbsolute(line) ? line : null);
    });
    child.on('error', () => resolve(null));
  });
}

function buildArgs({ mcpConfigPath, systemPrompt, sessionId = null }) {
  const args = [
    '-p', // non-interactive; the message comes in on stdin
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--mcp-config', mcpConfigPath,
    '--strict-mcp-config', // only Silt's tools, not the user's other connectors
    '--allowedTools', 'mcp__silt',
    '--disallowedTools', DENIED_TOOLS.join(','),
    '--append-system-prompt', systemPrompt,
  ];
  if (sessionId && /^[0-9a-f-]{36}$/i.test(sessionId)) args.push('--resume', sessionId);
  return args;
}

const SIGNIN_RE = /(not (logged|signed) in|please run \/login|invalid api key|authentication|oauth token|credit balance)/i;

/**
 * One line of `--output-format stream-json` → zero or more Silt events:
 *   { type: 'session', id } · { type: 'delta', text } · { type: 'text', text }
 *   { type: 'tool', name } · { type: 'done', id, error?, signin? }
 */
function parseLine(line) {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return [];
  }
  const out = [];
  if (m.type === 'system' && m.subtype === 'init' && m.session_id) out.push({ type: 'session', id: m.session_id });
  if (m.type === 'stream_event' && m.event?.type === 'content_block_delta' && m.event.delta?.type === 'text_delta') {
    out.push({ type: 'delta', text: m.event.delta.text });
  }
  if (m.type === 'assistant' && Array.isArray(m.message?.content)) {
    for (const c of m.message.content) {
      if (c.type === 'text' && c.text) out.push({ type: 'text', text: c.text });
      if (c.type === 'tool_use') out.push({ type: 'tool', name: String(c.name || '').replace(/^mcp__silt__/, '') });
    }
  }
  if (m.type === 'result') {
    const msg = typeof m.result === 'string' ? m.result : '';
    const error = m.is_error || m.subtype !== 'success' ? msg || 'Claude stopped without an answer.' : null;
    out.push({ type: 'done', id: m.session_id || null, error, signin: !!(error && SIGNIN_RE.test(error)) });
  }
  return out;
}

/**
 * Run one chat turn. `onEvent` gets the parsed events; resolves when Claude
 * finishes. Returns { stop() } synchronously through `handle`.
 */
function runTurn({ bin, message, cwd, mcpConfigPath, systemPrompt, sessionId, onEvent, env = process.env }) {
  const child = spawn(bin, buildArgs({ mcpConfigPath, systemPrompt, sessionId }), {
    cwd,
    env: { ...env, PATH: [path.dirname(bin), env.PATH || '/usr/bin:/bin'].join(':') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  let errText = '';
  let finished = false;
  const done = new Promise((resolve) => {
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        for (const ev of parseLine(line)) {
          if (ev.type === 'done') finished = true;
          onEvent(ev);
        }
      }
    });
    child.stderr.on('data', (d) => (errText = (errText + d).slice(-4000)));
    child.on('error', (e) => {
      if (!finished) onEvent({ type: 'done', error: e.message, signin: false });
      finished = true;
      resolve();
    });
    child.on('close', (code, signal) => {
      if (!finished) {
        const error = signal ? 'Stopped.' : errText.trim().split('\n').pop() || `Claude Code exited (${code}).`;
        onEvent({ type: 'done', error, signin: SIGNIN_RE.test(errText), stopped: !!signal });
      }
      resolve();
    });
  });
  child.stdin.end(message);
  return { done, stop: () => child.kill('SIGINT') };
}

module.exports = { findClaude, candidatePaths, buildArgs, parseLine, runTurn, DENIED_TOOLS };
