'use strict';

/**
 * Cleanup proposals from Claude. Claude can only *suggest*: a proposal is
 * checked here, shown in Silt as a card, and nothing moves until the user
 * presses the card's button (and then confirms Silt's usual Trash dialog).
 * Catalog items are re-resolved by Silt itself; free paths pass the same
 * checks as every other cleanup (protected locations, insides of packages).
 */
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { CATALOG } = require('../catalog');
const { checkCleanable } = require('../cleanup');

const MAX_ITEMS = 50;
const DIRECT = new Set(['trash-contents', 'trash-paths']);

function expand(p, home) {
  if (typeof p !== 'string') return null;
  const s = p.trim();
  if (s === '~') return home;
  if (s.startsWith('~/')) return path.join(home, s.slice(2));
  return path.isAbsolute(s) ? path.normalize(s) : null;
}

const tilde = (p, home) => (p === home || p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p);

/**
 * @param {object} input  { title, reason, items: [{ catalog_id } | { path }] }
 * @returns {{ id, title, reason, items, refused, createdAt }}
 */
function buildProposal(input, { home = os.homedir(), check = checkCleanable, now = Date.now() } = {}) {
  const raw = Array.isArray(input?.items) ? input.items : [];
  if (!raw.length) throw new Error('A proposal needs at least one item.');
  if (raw.length > MAX_ITEMS) throw new Error(`Propose at most ${MAX_ITEMS} items at once.`);
  const items = [];
  const refused = [];
  const seen = new Set();
  for (const it of raw) {
    if (it && typeof it.catalog_id === 'string') {
      const entry = CATALOG.find((e) => e.id === it.catalog_id);
      if (!entry) {
        refused.push({ ref: it.catalog_id, reason: 'Silt has no item with that id.' });
      } else if (!DIRECT.has(entry.action)) {
        refused.push({ ref: entry.id, name: entry.name, reason: entry.command ? 'Silt reclaims this with the tool that owns it, from its row in System Data.' : 'Silt only explains this one; it can’t be removed from Silt.' });
      } else if (!seen.has('c:' + entry.id)) {
        seen.add('c:' + entry.id);
        items.push({ kind: 'catalog', id: entry.id, name: entry.name, safety: entry.safety, regrows: !!entry.regrows });
      }
      continue;
    }
    const abs = expand(it?.path, home);
    if (!abs) {
      refused.push({ ref: String(it?.path ?? ''), reason: 'Give a full path (or one starting with ~/).' });
      continue;
    }
    const res = check(abs, home);
    if (!res.ok) {
      refused.push({ ref: tilde(abs, home), reason: res.reason || 'Silt protects this location.' });
    } else if (!seen.has('p:' + abs)) {
      seen.add('p:' + abs);
      items.push({ kind: 'path', path: abs, display: tilde(abs, home), name: path.basename(abs) });
    }
  }
  return {
    id: crypto.randomUUID(),
    title: String(input.title || 'Suggested cleanup').slice(0, 120),
    reason: String(input.reason || '').slice(0, 600),
    items,
    refused,
    createdAt: now,
  };
}

module.exports = { buildProposal, expand, tilde, MAX_ITEMS };
