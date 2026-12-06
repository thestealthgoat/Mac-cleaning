'use strict';

/**
 * Folders Silt must not offer as "leftovers" even when no installed app claims
 * them: sound libraries (Kontakt, EXS, SFZ, UVI, samples) and anything holding
 * your own music projects. Kontakt and many sample libraries live in folders
 * named after the library, not the vendor, so name matching can't recognise
 * them. This looks inside instead, with a bounded walk so it stays fast.
 */
const fs = require('fs');
const path = require('path');

// Sample-library and instrument files.
const LIBRARY_EXT = new Set([
  'nki', 'nkx', 'nkc', 'nkr', 'nicnt', 'ncw', 'nkm', 'nksn', 'nksf', 'nkb', 'nksr',
  'exs', 'sfz', 'sf2', 'sf3', 'uvip', 'ufs', 'dsl', 'patchwork',
  'wav', 'aif', 'aiff', 'caf', 'flac', 'rex', 'rx2',
]);
// Your own work in DAWs and live rigs. One of these is enough to protect a folder.
const PROJECT_EXT = new Set(['logicx', 'als', 'ptx', 'ptf', 'cpr', 'npr', 'song', 'flp', 'rpp', 'bwproject', 'concert', 'band', 'gig', 'gpp', 'ableton', 'mid', 'midi']);

const extOf = (name) => {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
};

/**
 * Returns null when nothing protected was seen, or { kind, reason } when the
 * folder holds a sound library or music projects.
 */
function protectedContent(dir, { maxEntries = 4000, maxDepth = 5, minLibraryFiles = 3 } = {}) {
  let seen = 0;
  let libraryFiles = 0;
  const stack = [{ dir, depth: 0 }];
  while (stack.length && seen < maxEntries) {
    const { dir: d, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (++seen > maxEntries) break;
      const ext = extOf(e.name);
      // Bundles (.logicx, .band, .concert) are folders on disk.
      if (PROJECT_EXT.has(ext)) return { kind: 'projects', reason: 'Holds music projects or rigs. Silt never removes these from here.' };
      if (LIBRARY_EXT.has(ext) && ++libraryFiles >= minLibraryFiles) return { kind: 'library', reason: 'Looks like a sound library. Remove it with its vendor’s app or installer instead.' };
      if (e.isDirectory() && !e.isSymbolicLink() && depth < maxDepth) stack.push({ dir: path.join(d, e.name), depth: depth + 1 });
    }
  }
  return null;
}

module.exports = { protectedContent, LIBRARY_EXT, PROJECT_EXT };
