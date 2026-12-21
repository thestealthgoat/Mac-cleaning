'use strict';

/**
 * Connect to Claude: add Silt to the Claude desktop app as a local connector,
 * the same way Kiln connects. The chat then happens in Claude, on the user's
 * plan, with Silt's tools; cleanups Claude suggests come back to Silt as cards.
 *
 * Pure helpers on the settings text, plus small file helpers. Only Silt's own
 * entry is touched, a file that can't be read is never overwritten, and the
 * old file is kept next to it as `.before-silt`.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const SERVER_NAME = 'silt';

/** Claude's settings file. SILT_CLAUDE_CONFIG overrides it (tests). */
function configFile(home = os.homedir(), env = process.env) {
  return env.SILT_CLAUDE_CONFIG || path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
}

/** Is the Claude desktop app on this Mac? Looks only; never opens it. */
function claudeInstalled(home = os.homedir(), env = process.env) {
  if (env.SILT_CLAUDE_CONFIG) return true;
  return ['/Applications/Claude.app', path.join(home, 'Applications', 'Claude.app'), path.join(home, 'Library', 'Application Support', 'Claude')].some((p) => fs.existsSync(p));
}

/** The mcpServers entry that starts this copy of Silt as the connector. */
function connectorEntry({ execPath, appPath = null, packaged = true }) {
  // A development build is the Electron binary plus the app folder.
  return packaged || !appPath ? { command: execPath, args: ['--mcp'] } : { command: execPath, args: [appPath, '--mcp'] };
}

/**
 * Where this copy runs from, if Claude couldn't start it from there later:
 * 'disk-image' (the installer disk), 'translocated' (macOS runs a downloaded
 * app from a temporary place until it's moved), or null when it's fine.
 */
function placeProblem(execPath, { packaged = true, home = os.homedir() } = {}) {
  if (!packaged) return null;
  const p = String(execPath);
  if (p.startsWith('/Volumes/')) return 'disk-image';
  if (p.includes('/AppTranslocation/')) return 'translocated';
  if (!p.startsWith('/Applications/') && !p.startsWith(path.join(home, 'Applications') + '/')) return 'not-applications';
  return null;
}

function parse(text) {
  if (text == null || !String(text).trim()) return {};
  const d = JSON.parse(text); // throws on a broken file: never overwrite what we can't read
  if (typeof d !== 'object' || Array.isArray(d) || d === null) throw new Error('not a settings object');
  return d;
}

/** 'missing' | 'current' | 'outdated' | 'unreadable' for Claude's settings text. */
function connectorState(text, entry) {
  let d;
  try {
    d = parse(text);
  } catch {
    return 'unreadable';
  }
  const have = d.mcpServers?.[SERVER_NAME];
  if (!have) return 'missing';
  return JSON.stringify(have) === JSON.stringify(entry) ? 'current' : 'outdated';
}

/** Settings text with Silt's entry added or updated; everything else kept as it was. */
function withConnector(text, entry) {
  const d = parse(text);
  d.mcpServers = { ...(d.mcpServers && typeof d.mcpServers === 'object' ? d.mcpServers : {}), [SERVER_NAME]: entry };
  return `${JSON.stringify(d, null, 2)}\n`;
}

/** Settings text with Silt's entry taken out. */
function withoutConnector(text) {
  const d = parse(text);
  if (d.mcpServers && typeof d.mcpServers === 'object') delete d.mcpServers[SERVER_NAME];
  return `${JSON.stringify(d, null, 2)}\n`;
}

/** What a person pastes by hand (Claude › Settings › Developer › Edit Config). */
function snippet(entry) {
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: entry } }, null, 2);
}

function readConfig(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function status({ home = os.homedir(), execPath, appPath = null, packaged = true, env = process.env }) {
  const entry = connectorEntry({ execPath, appPath, packaged });
  return {
    installed: claudeInstalled(home, env),
    state: connectorState(readConfig(configFile(home, env)), entry),
    place: placeProblem(execPath, { packaged, home }),
  };
}

/** Add (or with remove, take out) Silt's entry. Throws a readable message when it can't. */
function write({ home = os.homedir(), execPath, appPath = null, packaged = true, env = process.env, remove = false }) {
  const entry = connectorEntry({ execPath, appPath, packaged });
  if (!remove) {
    const place = placeProblem(execPath, { packaged, home });
    if (place) throw new Error(PLACE_TEXT[place]);
  }
  const file = configFile(home, env);
  const before = readConfig(file);
  let text;
  try {
    text = remove ? withoutConnector(before) : withConnector(before, entry);
  } catch {
    throw new Error('Claude’s settings file has a mistake in it, so Silt left it alone. Add Silt by hand instead.');
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (before != null) fs.writeFileSync(`${file}.before-silt`, before);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  return status({ home, execPath, appPath, packaged, env });
}

const PLACE_TEXT = {
  'disk-image': 'Silt is running from the installer disk. Drag it into your Applications folder, open it from there, then connect.',
  translocated: 'Move Silt into your Applications folder and open it from there, then connect.',
  'not-applications': 'Move Silt into your Applications folder and open it from there, then connect.',
};

module.exports = { SERVER_NAME, configFile, claudeInstalled, connectorEntry, placeProblem, connectorState, withConnector, withoutConnector, snippet, status, write, PLACE_TEXT };
