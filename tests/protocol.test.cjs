const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateUMP } = require('../shared/protocol.cjs');
test('UMP validates protocol word count, integer ranges and SysEx8', () => {
  assert.deepEqual(validateUMP([0x5005017d, 0x12345678, 0, 0]), [0x5005017d, 0x12345678, 0, 0]);
  for (const words of [[], [0x40903c00], [-1], [0x20903c7f, 0], [0x40903c00, 1.5]]) assert.throws(() => validateUMP(words));
});
