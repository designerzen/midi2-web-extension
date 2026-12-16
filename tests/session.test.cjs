const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Session } = require('../host/session.cjs');
const { createBackend } = require('../host/backend.cjs');
function setup() {
  const backend = createBackend({ mock: true }), events = [], sends = [];
  const original = backend.sendUmp; backend.sendUmp = (id, words) => { sends.push([...words]); original(id, words); };
  const session = new Session(backend, event => events.push(event));
  const call = (client, op, extra = {}) => session.handle({ client, op, ...extra });
  const connect = (id, sysex = false) => call(id, 'connect', { origin: 'https://music.example', sysex });
  return { backend, session, events, sends, call, connect };
}
test('shared input ownership survives one client closing; full UMP values survive', () => {
  const { session, events, call, connect } = setup();
  const ports = connect('a'); connect('b'); const input = ports.inputs[0].id, output = ports.outputs[0].id;
  call('a', 'open', { port: input }); call('b', 'open', { port: input }); call('a', 'open', { port: output });
  const words = [0x4f123c4a, 0xdeadbeef]; call('a', 'send', { port: output, words });
  assert.deepEqual(events.map(e => e.client), ['a', 'b']); assert.deepEqual(events[0].words, words);
  assert.equal(events[0].hostTime, events[1].hostTime, 'all subscribers share the capture timestamp');
  call('a', 'close', { port: input }); events.length = 0; call('a', 'send', { port: output, words });
  assert.deepEqual(events.map(e => e.client), ['b']); session.destroy();
});
test('SysEx access is enforced on both output and input', () => {
  const { session, events, call, connect } = setup();
  const ports = connect('untrusted'); connect('trusted', true);
  const input = ports.inputs[0].id, output = ports.outputs[0].id, words = [0x5005017d, 0x12345678, 0, 0];
  for (const client of ['untrusted', 'trusted']) { call(client, 'open', { port: input }); call(client, 'open', { port: output }); }
  assert.throws(() => call('untrusted', 'send', { port: output, words }), /denied/);
  call('trusted', 'send', { port: output, words }); assert.deepEqual(events.map(e => e.client), ['trusted']); session.destroy();
});
test('clear and disconnect cancel future sends and release held notes', async () => {
  const { session, sends, call, connect } = setup(); const output = connect('a').outputs[0].id;
  call('a', 'open', { port: output }); call('a', 'send', { port: output, words: [0x40903c00, 0xffff0000] });
  call('a', 'send', { port: output, words: [0x40b04a00, 123], at: performance.now() + 30 });
  call('a', 'clear', { port: output }); call('a', 'disconnect');
  await new Promise(resolve => setTimeout(resolve, 55));
  assert.deepEqual(sends, [[0x40903c00, 0xffff0000], [0x40803c00, 0]]); assert.equal(session.queue.size, 0); session.destroy();
});
test('scheduled sends are delivered and malformed/unauthorized operations fail', async () => {
  const { session, sends, call, connect } = setup(); const output = connect('a').outputs[0].id;
  assert.throws(() => call('a', 'send', { port: output, words: [0x20903c7f] }), /not open/);
  call('a', 'open', { port: output });
  assert.throws(() => call('a', 'send', { port: output, words: [0x40903c00] }), /length/);
  call('a', 'send', { port: output, words: [0x20b04a7f], at: performance.now() + 10 });
  assert.equal(sends.length, 0); await new Promise(resolve => setTimeout(resolve, 40));
  assert.deepEqual(sends, [[0x20b04a7f]]);
  assert.throws(() => call('a', 'send', { port: output, words: [0x20b04a7f], at: Infinity }), /Schedule/);
  assert.throws(() => call('b', 'open', { port: output }), /not connected/); session.destroy();
});
test('unplug removes open references and scheduled work', () => {
  const { backend, session, call, connect, events } = setup(); const output = connect('a').outputs[0].id;
  call('a', 'open', { port: output }); call('a', 'send', { port: output, words: [0x20b04a7f], at: performance.now() + 1000 });
  backend.getUmpOutputs = () => []; session.refresh();
  assert.equal(session.owners.size, 0); assert.equal(session.queue.size, 0); assert.equal(events.at(-1).outputs.length, 0); session.destroy();
});
test('secure-origin checks reject HTTP internet sites and opaque origins', () => {
  const { session, call } = setup();
  for (const origin of ['http://example.com', 'null', 'file:///C:/demo.html']) assert.throws(() => call('a', 'connect', { origin }));
  assert.equal(call('a', 'connect', { origin: 'http://localhost:8787' }).inputs.length, 1); session.destroy();
});
test('device reindexing closes the old handle before permitting a new route', () => {
  const { backend, session, call, connect, events } = setup(), opened = [], closed = [];
  backend.openUmpOutput = id => opened.push(id); backend.closeUmpOutput = id => closed.push(id);
  const output = connect('a').outputs[0].id; call('a', 'open', { port: output });
  backend.getUmpOutputs = () => [{ index: 7, id: 'demo-loopback', name: 'Reindexed device' }];
  call('a', 'ports'); // Discovery must not replace the live native handle.
  session.refresh();
  assert.deepEqual(closed, [0]); assert.equal(session.owners.size, 0);
  assert.equal(events.at(-2).outputs.length, 0);
  call('a', 'open', { port: output }); assert.deepEqual(opened, [0, 7]); session.destroy();
});
test('MIDI 2.0 velocity-zero note-ons are released; MIDI 1.0 ones count as note-offs', () => {
  const { session, sends, call, connect } = setup(); const output = connect('a').outputs[0].id;
  call('a', 'open', { port: output });
  for (const words of [[0x40903c00, 0], [0x20903d40], [0x20903d00]]) call('a', 'send', { port: output, words });
  sends.length = 0; call('a', 'disconnect');
  assert.deepEqual(sends, [[0x40803c00, 0]]); session.destroy();
});
test('devices without a stable ID do not inherit a grant after replacement', () => {
  const { backend, session, connect } = setup();
  backend.getUmpOutputs = () => [{ index: 0, id: '', name: 'Granted synth' }];
  const before = connect('a').outputs[0].id;
  backend.getUmpOutputs = () => [{ index: 0, id: '', name: 'Another synth' }];
  assert.notEqual(session.ports().outputs[0].id, before); session.destroy();
});
test('a failed SysEx packet abandons the rest of that message but not the next one', () => {
  const { backend, session, sends, call, connect } = setup(); const output = connect('a', true).outputs[0].id;
  call('a', 'open', { port: output });
  const original = backend.sendUmp; let failures = 1;
  backend.sendUmp = (id, words) => { if ((words[0] >>> 20 & 15) === 2 && failures-- > 0) throw new Error('driver busy'); original(id, words); };
  const packet = (status, group = 0) => [((0x30000000 | group << 24 | status << 20 | 6 << 16) >>> 0), 0];
  call('a', 'send', { port: output, words: packet(1) });
  assert.throws(() => call('a', 'send', { port: output, words: packet(2) }), /busy/);
  assert.throws(() => call('a', 'send', { port: output, words: packet(2) }), /abandoned/);
  call('a', 'send', { port: output, words: packet(1, 1) });
  assert.throws(() => call('a', 'send', { port: output, words: packet(3) }), /abandoned/);
  call('a', 'send', { port: output, words: packet(0) });
  call('a', 'send', { port: output, words: packet(1) }); call('a', 'send', { port: output, words: packet(2) }); call('a', 'send', { port: output, words: packet(3) });
  assert.deepEqual(sends.map(words => words[0] >>> 20 & 15), [1, 1, 0, 1, 2, 3], 'only the abandoned tail was withheld');
  session.destroy();
});
