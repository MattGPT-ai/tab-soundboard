const test = require('node:test');
const assert = require('node:assert/strict');
const { isSoundFile, labelFor, fingerprintOf } = require('../public/folder.js');

test('sound files are picked out and named', () => {
  const picked = (name, type = '') => isSoundFile({ name, type });
  assert.ok(picked('a.MP3') && picked('b.wav') && picked('odd', 'audio/mpeg'));
  assert.ok(!picked('.DS_Store') && !picked('._a.mp3', 'audio/mpeg') && !picked('cover.jpg', 'image/jpeg') && !picked('clip.mp4', 'video/mp4'));
  assert.deepEqual(['giga-chad-sigma.mp3', 'Vine_Boom.v2.wav', '--.mp3'].map(labelFor), ['giga chad sigma', 'Vine Boom.v2', 'Imported sound']);
});

test('fingerprints depend only on the contents', () => {
  const bytes = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) % 256);
  assert.equal(fingerprintOf(bytes), fingerprintOf(bytes.slice()));
  assert.match(fingerprintOf(bytes), /^1388-[0-9a-f]{16}$/);
  const seen = new Set([fingerprintOf(bytes)]);
  for (let i = 0; i < 2000; i++) { // any one-byte change gives another fingerprint
    const changed = bytes.slice();
    changed[i * 2] ^= 1;
    seen.add(fingerprintOf(changed));
  }
  assert.equal(seen.size, 2001);
});
