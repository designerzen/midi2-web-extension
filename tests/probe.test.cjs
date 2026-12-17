'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { probe } = require('../desktop/probe.cjs');
const library = import('../lib/midi2.js');
const text = (status, ...bytes) => {
  const b = [...bytes, ...Array(14).fill(0)].slice(0, 14), word = i => (b[i] << 24 | b[i + 1] << 16 | b[i + 2] << 8 | b[i + 3]) >>> 0;
  return [(0xf0000000 | status << 16 | b[0] << 8 | b[1]) >>> 0, word(2), word(6), word(10)];
};
function fake(answer) {
  let listener; const log = { opened: [], closed: [] };
  const backend = {
    openUmpInput(i, fn) { listener = fn; log.opened.push(['in', i]); }, closeUmpInput(i) { listener = null; log.closed.push(['in', i]); },
    openUmpOutput(i) { log.opened.push(['out', i]); }, closeUmpOutput(i) { log.closed.push(['out', i]); },
    sendUmp(i, words) { setImmediate(() => answer(Array.from(words), w => listener?.(0, w, 0))); }
  };
  return { backend, log };
}
const ports = { input: { index: 3, protocol: 2 }, output: { index: 4, protocol: 2 } };

test('a probe reports the endpoint, its blocks and MIDI-CI devices, then releases the ports', async () => {
  const { packets, ciMessages, parseCI } = await library, bytes = [];
  const { backend, log } = fake((words, reply) => {
    if (words[0] === 0xf0000101) { reply([0xf0010101, 0x01000300, 0, 0]); reply(text(0x03, ...Buffer.from('Synth'))); }
    else if (words[0] === 0xf010ff03) reply([0xf0118005, 0x00040100, 0, 0]);
    else if (words[0] >>> 28 === 3) {
      const count = words[0] >>> 16 & 15, part = words[0] >>> 20 & 15;
      if (part <= 1) bytes.length = 0;
      bytes.push(...[words[0] >>> 8 & 255, words[0] & 255, words[1] >>> 24, words[1] >>> 16 & 255, words[1] >>> 8 & 255, words[1] & 255].slice(0, count));
      if (part === 0 || part === 3) {
        const message = parseCI(bytes);
        for (const w of packets.sysex(ciMessages.discoveryReply({ source: 0x123456, destination: message.source, categories: 4 }))) reply(w);
      }
    }
  });
  const result = await probe({ backend, ...ports, timeout: 80 });
  assert.equal(result.name, 'Synth');
  assert.equal(result.functionBlocks.length, 1);
  assert.equal(result.ci.length, 1);
  assert.equal(result.ci[0].muid, 0x123456);
  assert.deepEqual(log.opened.sort(), log.closed.sort());
});

test('a probe refuses MIDI 1.0 and busy ports and reports a silent device', async () => {
  const { backend, log } = fake(() => {});
  await assert.rejects(probe({ backend, input: { index: 1, protocol: 1 }, output: ports.output }), /MIDI 2.0/);
  await assert.rejects(probe({ backend, ...ports, busy: () => true }), /in use/);
  assert.equal(log.opened.length, 0);
  await assert.rejects(probe({ backend, ...ports, timeout: 30 }), /did not answer/);
  assert.deepEqual(log.opened.sort(), log.closed.sort());
});
