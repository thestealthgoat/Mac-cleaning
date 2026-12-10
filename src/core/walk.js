'use strict';

/**
 * The folder walk behind Large Files and Duplicates (run in walk-worker.js).
 *
 * It stays out of three kinds of places:
 *   - macOS packages (apps, Photos/Final Cut/Logic libraries, plug-ins…): a
 *     single file pulled out of one breaks the whole package
 *   - other disks: a network share, an external drive or a disk image mounted
 *     inside the folder being scanned
 *   - the folders in `skip` / `skipNames` and ALWAYS_SKIP below
 */
const fs = require('fs');
const path = require('path');
const { isPackageName, looksLikeBundle, packageAncestor } = require('./packages');

// Never descend into these: other volumes, the sealed system, virtual filesystems,
// and cloud-backed folders where reading file contents could trigger downloads.
const ALWAYS_SKIP = ['/System', '/Volumes', '/dev', '/private/var/vm', '/private/var/db', '/cores', '/Network'];

// The two halves of the startup disk (the sealed system volume and the Data
// volume it is firmlinked to) count as one disk.
const BOOT_VOLUMES = ['/', '/System/Volumes/Data'];

function allocated(st) {
  return st.blocks > 0 ? st.blocks * 512 : 0;
}

/** Device ids the walk of `root` may enter. */
function allowedDevices(rootDev, { lstat = fs.lstatSync, bootVolumes = BOOT_VOLUMES } = {}) {
  const boot = new Set();
  for (const v of bootVolumes) {
    try {
      boot.add(lstat(v).dev);
    } catch {
      /* not on this system */
    }
  }
  return boot.has(rootDev) ? new Set([...boot, rootDev]) : new Set([rootDev]);
}

/**
 * Iterative depth-first walk of one root. Calls onFile(fullPath, stat, bytes)
 * for regular files and onDir(dir) for each folder read.
 * `lstat` and `bootVolumes` can be injected (tests).
 */
function walk(root, onFile, { skip = [], skipNames = [], onDir, isCancelled = () => false, enterPackages = false, lstat = fs.lstatSync, bootVolumes = BOOT_VOLUMES } = {}) {
  const skipSet = new Set(skip);
  const skipNameSet = new Set(skipNames);
  const seenInodes = new Set();

  let rootStat;
  try {
    rootStat = lstat(root);
  } catch {
    return;
  }
  if (!rootStat.isDirectory()) return;
  // A root inside a package (or a package itself) is never walked.
  if (!enterPackages && (isPackageName(path.basename(root)) || packageAncestor(root))) return;
  const devices = allowedDevices(rootStat.dev, { lstat, bootVolumes });

  const stack = [root];
  while (stack.length && !isCancelled()) {
    const dir = stack.pop();
    if (skipSet.has(dir) || ALWAYS_SKIP.includes(dir)) continue;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    // Bundles with an extension Silt doesn't know (Contents/Info.plist inside).
    if (!enterPackages && looksLikeBundle(dir, new Set(entries.map((e) => e.name)))) continue;
    onDir?.(dir);
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (skipNameSet.has(e.name) || (!enterPackages && isPackageName(e.name))) continue;
        let st;
        try {
          st = lstat(full);
        } catch {
          continue;
        }
        // A disk mounted inside this folder (network share, external drive, disk image).
        if (!devices.has(st.dev)) continue;
        stack.push(full);
        continue;
      }
      if (!e.isFile()) continue;
      let st;
      try {
        st = lstat(full);
      } catch {
        continue;
      }
      if (!devices.has(st.dev)) continue;
      // Hard links share storage; only count each inode once.
      if (st.nlink > 1) {
        const key = `${st.dev}:${st.ino}`;
        if (seenInodes.has(key)) continue;
        seenInodes.add(key);
      }
      onFile(full, st, allocated(st));
    }
  }
}

module.exports = { walk, allowedDevices, allocated, ALWAYS_SKIP };
