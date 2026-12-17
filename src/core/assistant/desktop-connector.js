'use strict';

/**
 * Optional: add Silt to the Claude desktop app as a local connector, the same
 * way Oliver Cut connects. The chat then happens in Claude, on the user's
 * plan, with Silt's tools. Only Silt's own entry is touched; the old file is
 * kept next to it.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const configFile = (home = os.homedir()) => path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');

function mergeConfig(current, entry, name = 'silt') {
  const cfg = current && typeof current === 'object' && !Array.isArray(current) ? { ...current } : {};
  const servers = cfg.mcpServers && typeof cfg.mcpServers === 'object' ? { ...cfg.mcpServers } : {};
  servers[name] = entry;
  cfg.mcpServers = servers;
  return cfg;
}

function status({ home = os.homedir(), execPath } = {}) {
  const file = configFile(home);
  const appInstalled = fs.existsSync(path.dirname(file));
  let entry = null;
  try {
    entry = JSON.parse(fs.readFileSync(file, 'utf8'))?.mcpServers?.silt || null;
  } catch { /* no config yet */ }
  return { appInstalled, connected: !!entry, current: !!entry && entry.command === execPath };
}

function connect({ home = os.homedir(), execPath }) {
  if (!execPath.startsWith('/Applications/') && !execPath.startsWith(path.join(home, 'Applications') + '/')) {
    throw new Error('Move Silt into your Applications folder first, then connect it.');
  }
  const file = configFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let current = {};
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8');
    try {
      current = JSON.parse(text);
    } catch {
      throw new Error('Claude’s settings file can’t be read, so Silt left it alone.');
    }
    fs.writeFileSync(`${file}.before-silt`, text);
  }
  const next = mergeConfig(current, { command: execPath, args: ['--mcp'] });
  fs.writeFileSync(file, JSON.stringify(next, null, 2));
  return status({ home, execPath });
}

module.exports = { configFile, mergeConfig, status, connect };
