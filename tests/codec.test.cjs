const { test } = require('node:test');
const assert = require('node:assert/strict');
const { encode, decoder } = require('../extension/codec.js');
test('MIDI byte lengths and multiple complete messages survive conversion', () => {
  const bytes = [0xc1, 42, 0xd1, 99, 0xf1, 12, 0xf2, 1, 2, 0xf8, 0x91, 60, 100, 0x81, 60, 0];
  const decode = decoder();
  assert.deepEqual(encode(bytes, false).flatMap(decode), bytes);
});
test('SysEx7 packetization reassembles payloads at message boundaries', () => {
  for (const length of [0, 1, 6, 7, 12, 13, 100]) {
    const bytes = [0xf0, ...Array.from({ length }, (_, i) => i & 127), 0xf7], decode = decoder();
    assert.deepEqual(encode(bytes, true).map(decode).filter(Boolean), [bytes]);
  }
  assert.throws(() => encode([0xf0, 1, 0xf7], false), /access denied/);
  assert.throws(() => encode([0xf0, 1], true), /Unterminated/);
});
test('MIDI 2 reduction preserves nonzero note-on velocity and pitch center', () => {
  const decode = decoder();
  assert.deepEqual(decode([0x40903c00, 0x00010000]), [0x90, 60, 1]);
  assert.deepEqual(decode([0x40e00000, 0x80000000]), [0xe0, 0, 64]);
  assert.deepEqual(decode([0x40b04a00, 0xffffffff]), [0xb0, 74, 127]);
  assert.equal(decode([0x4f903c00, 0xffff0000]), null);
  assert.equal(decode([0x40103c01, 0xdeadbeef]), null);
});
test('invalid bytes, running status and malformed packets are rejected', () => {
  for (const bytes of [[0x90, 60], [60, 100], [0x90, 128, 1], [256], [-1], [0xf9]]) assert.throws(() => encode(bytes, false));
  assert.throws(() => decoder()([0x40903c00]));
});
