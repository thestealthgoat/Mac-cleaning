'use strict';

/**
 * The tools Claude gets for Silt. They read what Silt measured and can
 * propose a cleanup. None of them deletes, moves or changes anything:
 * propose_cleanup only puts a card in front of the user.
 *
 * `ctx` supplies the data, so the same tools run inside the Silt window
 * (live scans) and in the Claude desktop connector (`Silt --mcp`):
 *   overview()                → system:overview shape
 *   systemData({ refresh })   → scanHidden() result
 *   largeFiles({ minBytes, limit }) → { files: [{ path, bytes, mtimeMs }] }
 *   apps()                    → [{ name, path, bytes, lastUsed }]
 *   changes()                 → history view or null
 *   propose(proposal)         → { shown: boolean, where: string }
 */
const os = require('os');
const { formatBytes } = require('../format');
const { buildProposal, tilde } = require('./proposals');

const INSTRUCTIONS = `Silt is a free Mac app that shows where disk space went (including macOS's "System Data") and cleans it up safely.
Use these tools to answer the user's storage questions with real numbers from their Mac.
- Start with storage_overview; use system_data for caches, developer files, backups and other hidden data; large_files for big files in their home folder; apps for installed apps; what_changed for growth since the last scan.
- Explain sizes in GB and in plain words. Say how safe each item is (safety "safe" regrows on its own, "review" is the user's data, "info" is explained only).
- You cannot delete anything. To suggest a cleanup, call propose_cleanup: Silt shows the user a card listing every item, and only the user can press Move to Trash. Never tell the user something was removed; tell them it is waiting for them in Silt.
- Prefer catalog items (catalog_id from system_data) over raw paths. Never propose the user's documents, photos or projects unless they asked about that exact item.`;

const MB = 1024 * 1024;

function createSiltTools(ctx, { home = os.homedir() } = {}) {
  const t = (p) => (typeof p === 'string' ? tilde(p, home) : p);
  const size = (b) => ({ bytes: b, human: formatBytes(b || 0) });

  return [
    {
      name: 'storage_overview',
      title: 'Storage overview',
      description: 'Disk capacity, free space, Silt’s storage health score and its ranked findings.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      async run() {
        const o = await ctx.overview();
        return {
          disk: { total: size(o.capacity.total), free: size(o.capacity.free), purgeable: size(o.capacity.purgeable || 0) },
          health: { score: o.evaluation?.score, grade: o.grade, findings: (o.evaluation?.findings || []).slice(0, 10).map((f) => ({ id: f.id, severity: f.severity, title: f.title, detail: f.detail })) },
          fullDiskAccess: !!o.fullDiskAccess,
          machine: o.machine?.model || null,
        };
      },
    },
    {
      name: 'system_data',
      title: 'System Data and hidden storage',
      description: 'Every location Silt measures (caches, logs, developer files, backups, installers, leftovers…) with size, safety and whether Silt can clean it. Set refresh to rescan (takes about a minute).',
      inputSchema: { type: 'object', properties: { refresh: { type: 'boolean' }, min_mb: { type: 'number', description: 'Leave out items smaller than this (default 50).' } }, additionalProperties: false },
      annotations: { readOnlyHint: true },
      async run({ refresh = false, min_mb = 50 } = {}) {
        const h = await ctx.systemData({ refresh: !!refresh });
        const min = Math.max(0, Number(min_mb) || 0) * MB;
        return {
          scannedAt: h.scannedAt ? new Date(h.scannedAt).toISOString() : null,
          totals: Object.fromEntries(Object.entries(h.totals || {}).map(([k, v]) => [k, size(v)])),
          items: h.items
            .filter((i) => i.uniqueBytes >= min)
            .map((i) => ({
              catalog_id: i.id, name: i.name, group: i.groupLabel, ...size(i.uniqueBytes), safety: i.safety,
              cleanable: i.cleanable, regrows: i.regrows, why: i.why,
              paths: i.paths.slice(0, 5).map((r) => t(r.path)),
              largest: (i.breakdown || []).slice(0, 5).map((b) => ({ name: b.name, ...size(b.bytes), leftoverFromDeletedApp: !!b.orphan })),
            })),
        };
      },
    },
    {
      name: 'large_files',
      title: 'Large files',
      description: 'The biggest files in the home folder (files inside apps and libraries such as Photos are left out).',
      inputSchema: { type: 'object', properties: { min_mb: { type: 'number' }, limit: { type: 'number' } }, additionalProperties: false },
      annotations: { readOnlyHint: true },
      async run({ min_mb = 500, limit = 30 } = {}) {
        const res = await ctx.largeFiles({ minBytes: Math.max(1, Number(min_mb) || 500) * MB, limit: Math.min(100, Math.max(1, Number(limit) || 30)) });
        return { files: (res.files || []).map((f) => ({ path: t(f.path), ...size(f.bytes), lastModified: f.mtimeMs ? new Date(f.mtimeMs).toISOString().slice(0, 10) : null })) };
      },
    },
    {
      name: 'apps',
      title: 'Installed apps',
      description: 'Installed apps with their size and when each was last used. Uninstalling is done in Silt’s Uninstall view.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      async run() {
        const list = await ctx.apps();
        return { apps: list.slice(0, 200).map((a) => ({ name: a.name, ...size(a.bytes || 0), lastUsed: a.lastUsed ? new Date(a.lastUsed).toISOString().slice(0, 10) : null })) };
      },
    },
    {
      name: 'what_changed',
      title: 'What changed',
      description: 'What grew since about a day ago, how free space moved, and how much Silt has freed overall.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      async run() {
        return (await ctx.changes()) || { note: 'No earlier scan to compare with yet.' };
      },
    },
    {
      name: 'propose_cleanup',
      title: 'Propose a cleanup',
      description: 'Show the user a cleanup card in Silt. This deletes nothing: the user reviews every item and presses Move to Trash themselves. Items are catalog_id values from system_data, or full paths.',
      inputSchema: {
        type: 'object',
        required: ['title', 'items'],
        properties: {
          title: { type: 'string', description: 'Short, e.g. "Clear Xcode build files".' },
          reason: { type: 'string', description: 'One or two sentences on why this is safe.' },
          items: { type: 'array', maxItems: 50, items: { type: 'object', properties: { catalog_id: { type: 'string' }, path: { type: 'string' } }, additionalProperties: false } },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      async run(args) {
        const p = buildProposal(args, { home });
        if (!p.items.length) return { shown: false, refused: p.refused, note: 'Nothing in this proposal can be cleaned from Silt.' };
        const where = await ctx.propose(p);
        return {
          shown: !!where?.shown,
          note: where?.shown ? 'The card is in Silt. Nothing has been removed; the user decides.' : 'The card is waiting in Silt; it shows as soon as Silt is open. Nothing has been removed.',
          items: p.items.map((i) => i.name || i.display),
          refused: p.refused,
        };
      },
    },
  ];
}

module.exports = { createSiltTools, INSTRUCTIONS };
