const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Session } = require('../host/session.cjs');
const { createBackend } = require('../host/backend.cjs');
test('closing one client does not release another client’s matching note or sustain', () => {
  const backend = createBackend({ mock: true }), sent = [];
  backend.sendUmp = (_id, words) => sent.push([...words]);
  const session = new Session(backend, () => {});
  const call = (client, op, extra) => session.handle({ client, op, ...extra });
  const output = call('a', 'connect', { origin: 'https://a.example' }).outputs[0].id;
  call('b', 'connect', { origin: 'https://b.example' });
  for (const client of ['a', 'b']) {
    call(client, 'open', { port: output });
    call(client, 'send', { port: output, words: [0x40903c00, 0xffff0000] });
    call(client, 'send', { port: output, words: [0x40b04000, 0xffffffff] });
  }
  sent.length = 0; call('a', 'disconnect'); assert.equal(sent.length, 0);
  call('b', 'disconnect'); assert.deepEqual(sent, [[0x40803c00, 0], [0x40b04000, 0]]); session.destroy();
});
