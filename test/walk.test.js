'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { walk } = require('../src/core/walk');
const { isPackageName, packageAncestor } = require('../src/core/packages');
const { makeTree, rm } = require('./helpers');

function walked(root, opts) {
  const files = [];
  walk(root, (full) => files.push(path.relative(root, full)), opts);
  return files.sort();
}

function runWorker(workerData) {
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, '..', 'src', 'core', 'walk-worker.js'), { workerData });
    w.on('message', (m) => {
      if (m.type !== 'progress') resolve(m);
    });
    w.on('error', reject);
  });
}

test('package names cover the libraries and bundles people keep in their home folder', () => {
  for (const n of ['Photos Library.photoslibrary', 'iPhoto Library.photolibrary', 'Aperture Library.aplibrary', 'My Show.fcpbundle', 'Old.fcpxbundle', 'Song.logicx', 'Jam.band', 'iMovie Library.imovielibrary', 'Lightroom Library.lrlibrary', 'Catalog Previews.lrdata', 'Music Library.musiclibrary', 'TV Library.tvlibrary', 'Tool.app', 'Thing.bundle', 'Kit.framework', 'Synth.component', 'Synth.vst', 'Synth.vst3', 'Synth.aaxplugin', 'Setup.pkg', 'App.xcodeproj', 'Disk.sparsebundle']) {
    assert.ok(isPackageName(n), n);
  }
  for (const n of ['Photos', 'Applications', 'Final Cut Projects', 'app', 'notes.txt']) assert.ok(!isPackageName(n), n);
});

test('packageAncestor finds the package a path sits inside, not the package itself', () => {
  assert.equal(packageAncestor('/Users/x/Pictures/Photos Library.photoslibrary/originals/A/IMG_1.heic', { checkDisk: false }), '/Users/x/Pictures/Photos Library.photoslibrary');
  assert.equal(packageAncestor('/Users/x/Pictures/Photos Library.photoslibrary', { checkDisk: false }), null);
  assert.equal(packageAncestor('/Users/x/Movies/Show.fcpbundle/Event/Original Media/clip.mov', { checkDisk: false }), '/Users/x/Movies/Show.fcpbundle');
  assert.equal(packageAncestor('/Users/x/Pictures/Imported/IMG_1.heic', { checkDisk: false }), null);
});

test('the walk never enters packages (Photos, Final Cut, Logic, apps) or unknown bundles', () => {
  const root = makeTree({
    'Pictures/Imported/IMG_1.heic': 100,
    'Pictures/Photos Library.photoslibrary/originals/A/IMG_1.heic': 100,
    'Movies/Show.fcpbundle/Event/Original Media/clip.mov': 100,
    'Music/Song.logicx/Media/Audio Files/take.wav': 100,
    'Applications/Tool.app/Contents/MacOS/tool': 100,
    'Odd/Thing.whatever/Contents/Info.plist': 10,
    'Odd/Thing.whatever/Contents/Resources/big.bin': 100,
    'Movies/Final Cut Projects/notes.txt': 10,
  });
  try {
    assert.deepEqual(walked(root), ['Movies/Final Cut Projects/notes.txt', 'Pictures/Imported/IMG_1.heic']);
  } finally {
    rm(root);
  }
});

test('a root that is, or is inside, a package is not walked', () => {
  const root = makeTree({ 'Photos Library.photoslibrary/originals/A/IMG_1.heic': 100 });
  try {
    assert.deepEqual(walked(path.join(root, 'Photos Library.photoslibrary')), []);
    assert.deepEqual(walked(path.join(root, 'Photos Library.photoslibrary', 'originals')), []);
  } finally {
    rm(root);
  }
});

test('the read-only installer-copies search may still look inside packages', () => {
  const root = makeTree({ 'Lib.bundle/Samples/a.wav': 100, 'b.wav': 100 });
  try {
    assert.deepEqual(walked(root, { enterPackages: true }), ['Lib.bundle/Samples/a.wav', 'b.wav']);
  } finally {
    rm(root);
  }
});

test('the walk stays on the disk it started on', () => {
  const root = makeTree({ 'local/a.bin': 100, 'share/remote.bin': 100, 'b.bin': 100 });
  try {
    const share = path.join(root, 'share');
    // Pretend a network share or external drive is mounted at ./share.
    const lstat = (p) => {
      const st = fs.lstatSync(p);
      if (p === share || p.startsWith(share + path.sep)) return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { dev: st.dev + 1 });
      return st;
    };
    assert.deepEqual(walked(root, { lstat, bootVolumes: [] }), ['b.bin', 'local/a.bin']);
  } finally {
    rm(root);
  }
});

test('Duplicates never pair a photo with its copy inside a Photos library', async () => {
  const root = makeTree({});
  try {
    const photo = Buffer.alloc(200 * 1024, 7);
    const other = Buffer.alloc(200 * 1024, 9);
    const put = (rel, buf) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), buf);
    };
    put('Pictures/Imported/IMG_1.heic', photo);
    put('Pictures/Photos Library.photoslibrary/originals/A/IMG_1.heic', photo);
    put('Desktop/copy1.bin', other);
    put('Documents/copy2.bin', other);
    const res = await runWorker({ mode: 'dupes', roots: [root], minBytes: 1024 });
    assert.equal(res.type, 'done');
    const sets = res.groups.map((g) => g.files.map((f) => path.relative(root, f.path)).sort());
    assert.deepEqual(sets, [['Desktop/copy1.bin', 'Documents/copy2.bin']]);
  } finally {
    rm(root);
  }
});

test('Large Files never lists files inside packages', async () => {
  const root = makeTree({ 'Movies/Show.fcpbundle/Event/clip.mov': 300 * 1024, 'Movies/export.mov': 300 * 1024 });
  try {
    const res = await runWorker({ mode: 'large', roots: [root], minBytes: 1024, limit: 50 });
    assert.equal(res.type, 'done');
    assert.deepEqual(res.files.map((f) => path.relative(root, f.path)), ['Movies/export.mov']);
  } finally {
    rm(root);
  }
});
