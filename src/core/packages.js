'use strict';

/**
 * macOS packages: folders that Finder shows as a single file (apps, plug-ins,
 * Photos/Final Cut/Logic libraries, disk images, project bundles…).
 *
 * Silt never looks inside these when it hunts for big or duplicate files, and
 * never moves a single file out of one: pulling one photo out of a Photos
 * library, or one file out of an app, breaks the whole thing.
 */
const fs = require('fs');
const path = require('path');

const PACKAGE_EXTENSIONS = [
  // Apps, app extensions and code bundles
  'app', 'appex', 'bundle', 'framework', 'plugin', 'kext', 'xpc', 'qlgenerator', 'mdimporter', 'saver', 'prefpane', 'wdgt', 'dsym',
  // Audio plug-ins
  'component', 'vst', 'vst3', 'aaxplugin', 'clap',
  // Photo libraries (Photos, iPhoto, Aperture, Lightroom, Capture One)
  'photoslibrary', 'photolibrary', 'migratedphotolibrary', 'aplibrary', 'lrlibrary', 'lrdata', 'cocatalog',
  // Music, TV and video libraries and projects
  'musiclibrary', 'tvlibrary', 'imovielibrary', 'theater', 'fcpbundle', 'fcpxbundle', 'logicx', 'logic', 'band', 'concert',
  // Developer bundles
  'xcodeproj', 'xcworkspace', 'xcarchive', 'playground',
  // Installers, disk images and virtual machines
  'pkg', 'mpkg', 'sparsebundle', 'vmwarevm', 'pvm', 'utm',
  // Documents saved as packages, and Safari downloads in progress
  'rtfd', 'pages', 'numbers', 'key', 'download',
];

const PACKAGE_RE = new RegExp(`\\.(${PACKAGE_EXTENSIONS.join('|')})$`, 'i');

/** True if a folder with this name is a macOS package. */
function isPackageName(name) {
  return PACKAGE_RE.test(String(name));
}

/**
 * True if a folder looks like a bundle from what is inside it: Contents/Info.plist
 * (apps and plug-ins with an extension Silt doesn't know). `names` is the
 * folder's directory listing when the caller already has it.
 */
function looksLikeBundle(dir, names = null) {
  if (names && !names.has('Contents')) return false;
  try {
    return fs.statSync(path.join(dir, 'Contents', 'Info.plist')).isFile();
  } catch {
    return false;
  }
}

/**
 * The package folder that `p` sits inside, or null. Only the folders above
 * `p` count, so a whole package (an app, a library) can still be named itself.
 * With `checkDisk`, folders holding Contents/Info.plist count too.
 */
function packageAncestor(p, { checkDisk = true } = {}) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) return null;
  const parts = path.resolve(p).split(path.sep).filter(Boolean);
  let current = path.sep;
  for (let i = 0; i < parts.length - 1; i++) {
    current = path.join(current, parts[i]);
    if (isPackageName(parts[i])) return current;
    if (checkDisk && looksLikeBundle(current)) return current;
  }
  return null;
}

module.exports = { PACKAGE_RE, PACKAGE_EXTENSIONS, isPackageName, looksLikeBundle, packageAncestor };
