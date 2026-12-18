'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { PassThrough } = require('stream');
const { createMcpServer, serveStdio, serveHttp } = require('../src/core/assistant/protocol');
const { buildProposal } = require('../src/core/assistant/proposals');
const { createSiltTools } = require('../src/core/assistant/tools');
const { parseLine, buildArgs, findClaude } = require('../src/core/assistant/claude-cli');
const { mergeConfig, connect } = require('../src/core/assistant/desktop-connector');
const { makeTree, rm } = require('./helpers');

const fakeCtx = (over = {}) => ({
  overview: async () => ({ capacity: { total: 500e9, free: 20e9, purgeable: 0 }, evaluation: { score: 61, findings: [{ id: 'f', severity: 'warn', title: 'Low', detail: 'd' }] }, grade: 'C', fullDiskAccess: true }),
  systemData: async () => ({ scannedAt: 1, totals: { reclaimableSafe: 9e9 }, items: [{ id: 'xcode-derived', name: 'Xcode DerivedData', groupLabel: 'Developer', uniqueBytes: 9e9, safety: 'safe', cleanable: true, regrows: true, why: 'Build files', paths: [{ path: '/Users/me/Library/Developer/Xcode/DerivedData' }] }, { id: 'tiny', name: 'Tiny', uniqueBytes: 10, paths: [] }] }),
  largeFiles: async () => ({ files: [{ path: '/Users/me/Movies/big.mov', bytes: 3e9, mtimeMs: 0 }] }),
  apps: async () => [{ name: 'GarageBand', bytes: 2e9, lastUsed: null }],
  changes: async () => null,
  propose: async () => ({ shown: true }),
  ...over,
});

test('MCP server answers initialize, tools/list and tools/call, and ignores notifications', async () => {
  const s = createMcpServer({ name: 'silt', version: '1', instructions: 'hi', tools: [{ name: 'echo', inputSchema: { type: 'object' }, run: async (a) => ({ got: a.x }) }] });
  const init = await s.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'silt');
  assert.equal(await s.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const list = await s.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(list.result.tools.map((t) => t.name), ['echo']);
  const call = await s.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { x: 5 } } });
  assert.deepEqual(JSON.parse(call.result.content[0].text), { got: 5 });
  const bad = await s.handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope' } });
  assert.equal(bad.error.code, -32602);
});

test('a tool that throws comes back as an error result, not a protocol error', async () => {
  const s = createMcpServer({ name: 's', version: '1', tools: [{ name: 'boom', run: async () => { throw new Error('kaput'); } }] });
  const r = await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'boom' } });
  assert.equal(r.result.isError, true);
  assert.equal(r.result.content[0].text, 'kaput');
});

test('stdio transport reads and writes one JSON message per line', async () => {
  const s = createMcpServer({ name: 's', version: '1', tools: [] });
  const input = new PassThrough();
  const output = new PassThrough();
  let out = '';
  output.on('data', (d) => (out += d));
  const done = serveStdio(s, { input, output });
  input.write('{"jsonrpc":"2.0","id":7,"method":"ping"}\nnot json\n');
  input.end();
  await done;
  await new Promise((r) => setTimeout(r, 10));
  const lines = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(lines.find((l) => l.id === 7 && l.result));
  assert.ok(lines.find((l) => l.error?.code === -32700));
});

test('HTTP transport refuses requests without the token', async () => {
  const s = createMcpServer({ name: 's', version: '1', tools: [] });
  const { server, url } = await serveHttp(s, { token: 'secret' });
  try {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
    const denied = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
    assert.equal(denied.status, 401);
    const wrong = await fetch(url, { method: 'POST', body, headers: { Authorization: 'Bearer nope!!' } });
    assert.equal(wrong.status, 401);
    const ok = await fetch(url, { method: 'POST', body, headers: { Authorization: 'Bearer secret' } });
    assert.equal(ok.status, 200);
    assert.deepEqual((await ok.json()).result, {});
    assert.ok(url.startsWith('http://127.0.0.1:'));
  } finally {
    server.close();
  }
});

test('proposals keep catalog items Silt can clean and refuse the rest', () => {
  const p = buildProposal({ title: 'Clean up', items: [{ catalog_id: 'user-caches' }, { catalog_id: 'user-caches' }, { catalog_id: 'not-a-thing' }] }, { check: () => ({ ok: true }) });
  assert.equal(p.items.length, 1);
  assert.equal(p.items[0].kind, 'catalog');
  assert.equal(p.refused.length, 1);
  assert.match(p.id, /^[0-9a-f-]{36}$/);
});

test('proposals run paths through the same protection as every cleanup', () => {
  const home = makeTree({ 'Downloads/old.dmg': 10, 'Documents/thesis.docx': 10 });
  try {
    const p = buildProposal({ title: 't', items: [{ path: '~/Downloads/old.dmg' }, { path: '/System/Library' }, { path: 'relative/path' }, { path: home + '/Documents/thesis.docx' }] }, { home });
    assert.deepEqual(p.items.map((i) => i.display), ['~/Downloads/old.dmg', '~/Documents/thesis.docx']);
    assert.equal(p.refused.length, 2);
    assert.ok(p.refused.every((r) => r.reason));
  } finally {
    rm(home);
  }
});

test('proposals refuse more than 50 items and empty lists', () => {
  assert.throws(() => buildProposal({ items: [] }), /at least one/);
  assert.throws(() => buildProposal({ items: Array.from({ length: 51 }, () => ({ catalog_id: 'user-caches' })) }), /at most 50/);
});

test('tools report sizes, hide the home folder and never delete', async () => {
  let proposed = null;
  const tools = createSiltTools(fakeCtx({ propose: async (p) => ((proposed = p), { shown: true }) }), { home: '/Users/me' });
  const by = Object.fromEntries(tools.map((t) => [t.name, t]));
  const sd = await by.system_data.run({});
  assert.equal(sd.items.length, 1);
  assert.equal(sd.items[0].paths[0], '~/Library/Developer/Xcode/DerivedData');
  assert.equal(sd.items[0].human, '9.0 GB');
  const lf = await by.large_files.run({});
  assert.equal(lf.files[0].path, '~/Movies/big.mov');
  const res = await by.propose_cleanup.run({ title: 'Clear caches', items: [{ catalog_id: 'user-caches' }] });
  assert.equal(res.shown, true);
  assert.match(res.note, /Nothing has been removed/);
  assert.equal(proposed.items[0].id, 'user-caches');
  assert.ok(tools.filter((t) => t.name !== 'propose_cleanup').every((t) => t.annotations.readOnlyHint));
});

test('stream-json lines become chat events', () => {
  assert.deepEqual(parseLine('{"type":"system","subtype":"init","session_id":"abc"}'), [{ type: 'session', id: 'abc' }]);
  assert.deepEqual(parseLine('{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}}'), [{ type: 'delta', text: 'Hi' }]);
  assert.deepEqual(parseLine('{"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__silt__system_data"}]}}'), [{ type: 'tool', name: 'system_data' }]);
  const ok = parseLine('{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"abc"}');
  assert.deepEqual(ok, [{ type: 'done', id: 'abc', error: null, signin: false }]);
  const signin = parseLine('{"type":"result","subtype":"success","is_error":true,"result":"Invalid API key · Please run /login"}');
  assert.equal(signin[0].signin, true);
  assert.deepEqual(parseLine('garbage'), []);
});

test('Claude Code gets Silt’s tools only, and the message never goes on the command line', () => {
  const args = buildArgs({ mcpConfigPath: '/tmp/m.json', systemPrompt: 'sp', sessionId: '123e4567-e89b-12d3-a456-426614174000' });
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'mcp__silt');
  assert.match(args[args.indexOf('--disallowedTools') + 1], /Bash/);
  assert.equal(args[args.indexOf('--resume') + 1], '123e4567-e89b-12d3-a456-426614174000');
  assert.ok(!buildArgs({ mcpConfigPath: 'x', systemPrompt: 's', sessionId: '--evil' }).includes('--resume'));
});

test('findClaude checks the usual install spots before asking the shell', async () => {
  const found = await findClaude({ home: '/Users/me', check: (p) => p === '/opt/homebrew/bin/claude', shellLookup: async () => '/x/claude' });
  assert.equal(found, '/opt/homebrew/bin/claude');
  const none = await findClaude({ home: '/Users/me', check: () => false, shellLookup: async () => null });
  assert.equal(none, null);
});

test('desktop connector adds only Silt’s entry and keeps a backup', () => {
  assert.deepEqual(mergeConfig({ mcpServers: { other: { command: 'x' } }, theme: 'dark' }, { command: 'S' }), { mcpServers: { other: { command: 'x' }, silt: { command: 'S' } }, theme: 'dark' });
  const home = makeTree({ 'Library/Application Support/Claude/': 0 });
  try {
    const file = path.join(home, 'Library/Application Support/Claude/claude_desktop_config.json');
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { a: { command: 'a' } } }));
    assert.throws(() => connect({ home, execPath: '/Volumes/Silt/Silt.app/Contents/MacOS/Silt' }), /Applications/);
    const st = connect({ home, execPath: '/Applications/Silt.app/Contents/MacOS/Silt' });
    assert.equal(st.connected, true);
    assert.ok(fs.existsSync(file + '.before-silt'));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.a, { command: 'a' });
  } finally {
    rm(home);
  }
});
