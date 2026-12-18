'use strict';

/**
 * A small, in-house Model Context Protocol server core (JSON-RPC 2.0).
 * Transport-agnostic: stdio (Claude desktop app) and local HTTP (Silt's own
 * chat, through the user's Claude Code) both hand messages to `handle`.
 * Only what Silt needs: initialize, ping, tools/list, tools/call.
 */

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

function createMcpServer({ name, version, instructions, tools }) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

  async function handleOne(msg) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return fail(msg?.id, -32600, 'Invalid request');
    }
    const isNotification = msg.id === undefined || msg.id === null;
    if (isNotification) return null; // notifications/initialized, cancelled …: nothing to answer
    const { id, method, params = {} } = msg;
    switch (method) {
      case 'initialize': {
        const asked = params.protocolVersion;
        return ok(id, {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name, version },
          instructions,
        });
      }
      case 'ping':
        return ok(id, {});
      case 'tools/list':
        return ok(id, {
          tools: tools.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })),
        });
      case 'tools/call': {
        const tool = byName.get(params.name);
        if (!tool) return fail(id, -32602, `Unknown tool: ${params.name}`);
        try {
          const data = await tool.run(params.arguments || {});
          return ok(id, { content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }], isError: false });
        } catch (err) {
          // Tool errors go back to Claude as results, so it can explain them to the user.
          return ok(id, { content: [{ type: 'text', text: err?.message || String(err) }], isError: true });
        }
      }
      default:
        return fail(id, -32601, `Method not found: ${method}`);
    }
  }

  /** One message or a batch. Returns the reply (or array of replies), or null when nothing is owed. */
  async function handle(message) {
    if (Array.isArray(message)) {
      const out = (await Promise.all(message.map(handleOne))).filter(Boolean);
      return out.length ? out : null;
    }
    return handleOne(message);
  }

  return { handle };
}

/** Newline-delimited JSON-RPC over a pair of streams (what the Claude app speaks to a local connector). */
function serveStdio(server, { input = process.stdin, output = process.stdout } = {}) {
  let buf = '';
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
        continue;
      }
      server.handle(msg).then((reply) => {
        if (reply) output.write(JSON.stringify(reply) + '\n');
      });
    }
  });
  return new Promise((resolve) => input.on('end', resolve));
}

/**
 * Local Streamable-HTTP endpoint on 127.0.0.1 for Silt's own chat. Every
 * request must carry the per-launch bearer token; anything else is refused.
 */
function serveHttp(server, { token, host = '127.0.0.1', port = 0, maxBody = 1e6 } = {}) {
  const http = require('http');
  const crypto = require('crypto');
  const expected = Buffer.from(`Bearer ${token}`);
  const authorized = (h) => {
    const got = Buffer.from(String(h || ''));
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  };
  const httpServer = http.createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, body ? { 'Content-Type': 'application/json' } : {});
      res.end(body ? JSON.stringify(body) : undefined);
    };
    if (req.url !== '/mcp') return send(404);
    if (!authorized(req.headers.authorization)) return send(401, { error: 'unauthorized' });
    if (req.method !== 'POST') return send(405);
    let body = '';
    let size = 0;
    req.setEncoding('utf8');
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBody) req.destroy();
      else body += c;
    });
    req.on('end', async () => {
      let msg;
      try {
        msg = JSON.parse(body);
      } catch {
        return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
      const reply = await server.handle(msg);
      if (!reply) return send(202);
      send(200, reply);
    });
  });
  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => resolve({ server: httpServer, url: `http://${host}:${httpServer.address().port}/mcp` }));
  });
}

module.exports = { createMcpServer, serveStdio, serveHttp, PROTOCOL_VERSIONS };
