const test = require('node:test');
const assert = require('node:assert/strict');
const { spansOf, joinPieces, splitAt, cutOut, packSources } = require('../public/combine.js');

const RATE = 1000; // so a fade is 5 samples
// Audio whose samples are first, first + 1, ... in every channel
function audio(size, first = 0, channels = 1) {
  const data = Array.from({ length: channels }, (_, c) => Float32Array.from({ length: size }, (_, i) => first + i + c * 0.5));
  return { numberOfChannels: channels, getChannelData: (c) => data[c] };
}
const source = (label, size, first, channels) => ({ label, audio: audio(size, first, channels), from: 0, to: size });
const piece = (source, start, end) => ({ source, start, end });
const ranges = (pieces) => pieces.map((p) => [p.start, p.end]);
const A = source('A', 100, 1000), B = source('B', 50, 5000);

test('splitting changes nothing you can hear', () => {
  const whole = [piece(A, 10, 90)], split = splitAt(splitAt(whole, 30), 50);
  assert.deepEqual(ranges(split), [[10, 40], [40, 60], [60, 90]]);
  assert.deepEqual(joinPieces(split, RATE), joinPieces(whole, RATE));
  assert.equal(splitAt(split, 30), split); // already a join
  assert.equal(splitAt(whole, 0), whole);
  assert.equal(splitAt(whole, 80), whole);
});

test('a range can be cut out across several pieces', () => {
  const pieces = [piece(A, 0, 20), piece(B, 0, 10), piece(A, 50, 80)];
  assert.deepEqual(ranges(cutOut(pieces, 15, 35)), [[0, 15], [55, 80]]);
  assert.deepEqual(ranges(cutOut([piece(A, 10, 90)], 20, 30)), [[10, 30], [40, 90]]);
  assert.deepEqual(cutOut(pieces, 0, 60), []);
  assert.deepEqual(ranges(pieces), [[0, 20], [0, 10], [50, 80]]); // the original list is untouched
});

test('pieces join in order, fading only where they were cut', () => {
  const pieces = [piece(B, 10, 30), piece(A, 0, 20), piece(A, 20, 40), piece(A, 0, 20)];
  const [out] = joinPieces(pieces, RATE);
  assert.equal(out.length, 80);
  assert.deepEqual(spansOf(pieces).at(-1), { start: 60, end: 80 });
  assert.equal(out[0], 5010); // no fade at the very start or end
  assert.equal(out[79], 1019);
  assert.equal(out[19], 0);
  assert.equal(out[20], 0);
  assert.deepEqual([...out.subarray(30, 50)], Array.from({ length: 20 }, (_, i) => 1010 + i)); // A runs on unbroken
  assert.equal(out[60], 0);
  assert.ok(joinPieces([piece(A, 0, 3), piece(B, 0, 3)], RATE)[0].every(Number.isFinite)); // shorter than a fade
});

test('mono pieces play on both sides next to stereo ones', () => {
  const stereo = source('S', 40, 0, 2);
  const [left, right] = joinPieces([piece(A, 0, 20), piece(stereo, 0, 20)], RATE);
  assert.equal(left[5], right[5]);
  assert.equal(right[30] - left[30], 0.5);
});

test('saving keeps only the audio in use, and the same result', () => {
  const pieces = [piece(B, 10, 20), piece(A, 40, 50), piece(B, 30, 35), piece(A, 45, 60)];
  const packed = packSources(pieces, 5);
  assert.deepEqual(packed.sources, [{ label: 'B', start: 0, end: 35 }, { label: 'A', start: 35, end: 65 }]);
  const saved = { numberOfChannels: 1, getChannelData: (c) => packed.channels[c] };
  const sources = packed.sources.map((s) => ({ label: s.label, audio: saved, from: s.start, to: s.end }));
  const reopened = packed.pieces.map((p) => piece(sources[p.source], p.start, p.end));
  assert.deepEqual(joinPieces(reopened, RATE), joinPieces(pieces, RATE));
  assert.deepEqual(packSources([piece(A, 0, 100)], 5).sources, [{ label: 'A', start: 0, end: 100 }]); // no extra past the ends
  assert.equal(packSources([piece(sources[0], 5, 15)], 99).sources[0].end, 35); // and none from the source next to it
});
