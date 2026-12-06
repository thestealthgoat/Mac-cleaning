'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { protectedContent } = require('../src/core/content-guard');

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'silt-guard-'));
  for (const f of files) {
    const p = path.join(root, f);
    if (f.endsWith('/')) fs.mkdirSync(p, { recursive: true });
    else {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, 'x');
    }
  }
  return root;
}

test('a Kontakt-style library folder is protected', () => {
  const root = tree(['Una Corda/Instruments/Una Corda.nki', 'Una Corda/Samples/a.ncw', 'Una Corda/Samples/b.ncw', 'Una Corda/Una Corda.nicnt']);
  assert.equal(protectedContent(root).kind, 'library');
});

test('a folder holding a DAW project or live rig is protected', () => {
  assert.equal(protectedContent(tree(['Backups/Sunday.logicx/'])).kind, 'projects');
  assert.equal(protectedContent(tree(['Rigs/Keys.concert/'])).kind, 'projects');
  assert.equal(protectedContent(tree(['old/set.als'])).kind, 'projects');
});

test('an ordinary app support folder is not protected', () => {
  assert.equal(protectedContent(tree(['Cache/data.db', 'Cache/a.json', 'Logs/x.log', 'click.wav'])), null);
});

test('a missing folder is not protected (and does not throw)', () => {
  assert.equal(protectedContent('/nonexistent/silt/test'), null);
});
