'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Session } = require('../host/session.cjs');
const { createBackend } = require('../host/backend.cjs');
const library = import('../lib/midi2.js');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function fire(target, type, values) { const event = new Event(type); Object.assign(event, values); target.dispatchEvent(event); }
function fakeAccess() {
  const access = new EventTarget();
  const input = Object.assign(new EventTarget(), { id: 'in', name: 'Keys', type: 'input', state: 'connected', connection: 'closed', async open() { this.connection = 'open'; }, async close() {} });
  return Object.assign(access, { inputs: new Map([['in', input]]), outputs: new Map(), sysexEnabled: false, capabilities: {}, async close() { this.closed = true; } });
}
test('packet layouts, MIDI 1 and 2 semantics, signed controllers and scaling', async () => {
  const { packets: p, parseUMP: parse, scaleValue, toPitch32, normalizePitch } = await library;
  assert.deepEqual(p.noteOn(60, { group: 2, channel: 3, velocity16: 0xabcd, attributeType: 3, attribute: 0x1234 }), [0x42933c03, 0xabcd1234]);
  assert.equal(parse(p.noteOn(60, { velocity16: 0 })).type, 'noteon');
  assert.equal(parse([0x20903c00]).type, 'noteoff');
  assert.equal(parse([0x20d04000]).value, 64);
  assert.equal(parse([0x20e00040]).valueNormalized, 0);
  assert.deepEqual(Array.from(parse([0x10f20001]).data), [0, 1]);
  assert.equal(parse([0x10f80000]).data.length, 0);
  assert.deepEqual(p.programChange(12, { bank: 257 }), [0x40c00001, 0x0c000201]);
  assert.equal(parse(p.programChange(12, { bank: 257 })).bank, 257);
  assert.deepEqual(p.registeredController(257, -2, { relative: true }), [0x40400201, 0xfffffffe]);
  assert.equal(parse(p.assignableController(257, -2, { relative: true })).delta, -2);
  assert.equal(parse(p.perNoteController(64, 74, 1, { registered: false })).registered, false);
  assert.equal(parse(p.perNoteController(64, 255, 1)).index, 255);
  assert.deepEqual(p.perNoteController(64, 255, 1), [0x400040ff, 0xffffffff]);
  assert.equal(parse(p.perNoteManagement(60, { detach: true })).detach, true);
  for (const [from, to] of [[7, 16], [7, 32], [14, 32], [16, 32]]) {
    assert.equal(scaleValue(0, from, to), 0);
    assert.equal(scaleValue(2 ** (from - 1), from, to), 2 ** (to - 1));
    assert.equal(scaleValue(2 ** from - 1, from, to), 2 ** to - 1);
    for (const value of [1, 23, 63]) assert.equal(scaleValue(scaleValue(value, from, to), to, from), value);
  }
  assert.equal(toPitch32(0), 0x80000000); assert.equal(normalizePitch(0xffffffff), 1);
  assert.throws(() => p.noteOn(128), RangeError);
  assert.throws(() => p.controlChange(7, 2), RangeError);
  assert.throws(() => parse([0x40903c00]), /size/);
});
test('all supported MIDI 2 voice messages retain full resolution', async () => {
  const { packets: p, parseUMP: parse } = await library;
  for (const [name, args, type] of [
    ['noteOff', [62, { velocity16: 12345 }], 'noteoff'],
    ['polyPressure', [62, 0, { value32: 0x12345678 }], 'polypressure'],
    ['controlChange', [74, 0, { value32: 0x12345678 }], 'controlchange'],
    ['channelPressure', [0, { value32: 0x12345678 }], 'channelpressure'],
    ['pitchBend', [0, { value32: 0x12345678 }], 'pitchbend'],
    ['perNotePitchBend', [62, 0, { value32: 0x12345678 }], 'pernotepitchbend'],
    ['registeredController', [16383, 0, { value32: 0x12345678 }], 'registeredcontroller']
  ]) {
    const event = parse(p[name](...args)); assert.equal(event.type, type); assert.equal(event.protocol, 2);
    if (event.value32 !== undefined) assert.equal(event.value32, 0x12345678);
  }
});
test('initial retry, dead access recovery, no duplicate listeners, and cancellation', async () => {
  const { connectMIDI2, packets } = await library;
  let calls = 0; const accesses = [fakeAccess(), fakeAccess()];
  const navigator = { async requestMIDI2Access() { calls++; if (calls === 1) throw new DOMException('offline', 'NetworkError'); return accesses[Math.min(calls - 2, 1)]; } };
  const client = await connectMIDI2({ navigator, reconnectDelay: 5, maxReconnectDelay: 10 });
  assert.equal(client.connected, false);
  await pause(20); assert.equal(client.connected, true);
  let notes = 0, disconnects = 0;
  client.on('noteon', () => notes++); client.on('disconnect', () => disconnects++);
  const send = access => fire([...access.inputs.values()][0], 'umpmessage', { data: packets.noteOn(60), receivedTime: 42 });
  send(accesses[0]); fire(accesses[0], 'statechange', {}); send(accesses[0]); assert.equal(notes, 2);
  fire(accesses[0], 'error', { error: new DOMException('lost', 'NetworkError') });
  await pause(20); send(accesses[0]); send(accesses[1]); assert.equal(notes, 3); assert.equal(disconnects, 1);
  fire(accesses[1], 'error', { error: new DOMException('lost', 'NetworkError') });
  await client.close(); const count = calls; await pause(20); assert.equal(calls, count);
});
test('permission failures never retry, reconnect=false rejects network failures', async () => {
  const { connectMIDI2 } = await library;
  let calls = 0;
  const navigator = { async requestMIDI2Access() { calls++; throw new DOMException('Enable this site', 'NotAllowedError'); } };
  await assert.rejects(connectMIDI2({ navigator, reconnectDelay: 1 }), { name: 'NotAllowedError' });
  await pause(10); assert.equal(calls, 1);
  navigator.requestMIDI2Access = async () => { throw new DOMException('offline', 'NetworkError'); };
  await assert.rejects(connectMIDI2({ navigator, reconnect: false }), { name: 'NetworkError' });
});
test('permission revocation stops retries and a late access is closed after cancellation', async () => {
  const { connectMIDI2 } = await library;
  const first = fakeAccess(); let calls = 0;
  const client = await connectMIDI2({ navigator: { async requestMIDI2Access() { calls++; if (calls > 1) throw new DOMException('Pair the extension', 'NotAllowedError'); return first; } }, reconnectDelay: 2 });
  const errors = []; client.on('error', ({ error }) => errors.push(error));
  fire(first, 'error', { error: new DOMException('lost', 'NetworkError') });
  await pause(20); assert.equal(calls, 2); assert.equal(errors.at(-1).message, 'Pair the extension');
  await client.close();
  let resolveAccess, started;
  const requested = new Promise(resolve => { started = resolve; });
  calls = 0;
  const pending = await connectMIDI2({ navigator: { async requestMIDI2Access() {
    if (++calls === 1) throw new DOMException('offline', 'NetworkError');
    started(); return new Promise(resolve => { resolveAccess = resolve; });
  } }, reconnectDelay: 2 });
  await requested; await pending.close();
  const late = fakeAccess(); resolveAccess(late); await pause(0); assert.equal(late.closed, true);
});
test('SysEx reassembly is independent per input and group, and bounded', async () => {
  const { connectMIDI2, packets } = await library;
  const access = fakeAccess(), input = [...access.inputs.values()][0];
  const client = await connectMIDI2({ navigator: { requestMIDI2Access: async () => access }, maxSysexBytes: 8 });
  const messages = [], errors = [];
  client.on('sysex', event => messages.push(event)); client.on('error', event => errors.push(event));
  const send = words => fire(input, 'umpmessage', { data: words, receivedTime: 1 });
  const a = packets.sysex([1, 2, 3, 4, 5, 6, 7], { group: 1 });
  const b = packets.sysex([7, 6, 5, 4, 3, 2, 1], { group: 2 });
  send(a[0]); send(b[0]); send(a[1]); send(b[1]);
  assert.deepEqual(messages.map(e => Array.from(e.data)), [[1, 2, 3, 4, 5, 6, 7], [7, 6, 5, 4, 3, 2, 1]]);
  for (const words of packets.sysex(Array(9).fill(1))) send(words);
  assert.equal(errors.length, 1); assert.equal(messages.length, 2); await client.close();
});
test('real page shim and codec through mock native Session loopback', async () => {
  const { connectMIDI2 } = await library;
  const window = new EventTarget(), navigator = {}, origin = 'https://example.com';
  const deliver = data => fire(window, 'message', { data: { channel: 'midi2-extension', ...data }, source: window, origin });
  const newSession = () => new Session(createBackend({ mock: true }), event => queueMicrotask(() => deliver(event)));
  let session = newSession();
  window.postMessage = message => queueMicrotask(() => {
    if (message.probe) return deliver({ ready: true });
    try {
      const result = session.handle({ ...message, client: message.access, origin });
      deliver({ id: message.id, client: message.access, result: message.op === 'connect' ? { ...result, sysexEnabled: message.sysex === true } : result });
    } catch (error) { deliver({ id: message.id, error: { message: error.message, name: error.name } }); }
  });
  window.isSecureContext = true;
  const context = vm.createContext({ window, navigator, location: { origin }, document: {}, Event, EventTarget, DOMException, Uint8Array, Uint32Array, performance, crypto: { randomUUID }, setTimeout, clearTimeout, console });
  for (const file of ['codec.js', 'page.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension', file), 'utf8'), context);
  let client;
  try {
    client = await connectMIDI2({ navigator, sysex: true, reconnectDelay: 2 });
    const received = new Promise(resolve => client.on('noteon', resolve));
    await client.outputs[0].noteOn(60, { group: 3, channel: 2, velocity16: 0xabcd });
    const note = await received;
    assert.equal(note.note, 60); assert.equal(note.velocity16, 0xabcd); assert.equal(note.group, 3); assert.equal(note.channel, 2);
    assert.equal(note.input.id, client.inputs[0].id); assert.ok(Number.isFinite(note.receivedTime));
    const sysex = new Promise(resolve => client.on('sysex', resolve));
    await client.outputs[0].sysex([0x7d, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(Array.from((await sysex).data), [0x7d, 1, 2, 3, 4, 5, 6, 7]);
    const reconnected = new Promise(resolve => client.on('connect', resolve));
    session.destroy(); session = newSession();
    deliver({ event: 'offline', message: 'Desktop restarted' });
    await reconnected;
    const again = new Promise(resolve => client.on('noteoff', resolve));
    await client.outputs[0].noteOff(60); assert.equal((await again).note, 60);
    await client.close(); assert.equal(session.clients.size, 0);
  } finally { if (client && !client.closed) await client.close(); session.destroy(); }
});
test('a rejected send on a live access is reported without dropping the client', async () => {
  const { connectMIDI2 } = await import('../lib/midi2.js');
  const access = Object.assign(new EventTarget(), { inputs: new Map(), outputs: new Map(), close: async () => {} });
  const client = await connectMIDI2({ navigator: { requestMIDI2Access: async () => access } });
  const errors = []; client.on('error', event => errors.push(event.error.name));
  const event = new Event('error'); event.error = new DOMException('Schedule must be within 60 seconds', 'NotAllowedError');
  access.dispatchEvent(event);
  assert.deepEqual(errors, ['NotAllowedError']); assert.equal(client.connected, true); await client.close();
});
test('concurrent library SysEx messages and later sends stay in order', async () => {
  const { connectMIDI2 } = await import('../lib/midi2.js');
  const sent = [];
  const port = { id: 'o', name: 'Out', state: 'connected', sendUMP: async words => { sent.push(words[0] >>> 28 === 3 ? words[0] & 255 : 'note'); await new Promise(r => setTimeout(r, 1)); } };
  const access = Object.assign(new EventTarget(), { inputs: new Map(), outputs: new Map([['o', port]]), close: async () => {} });
  const client = await connectMIDI2({ navigator: { requestMIDI2Access: async () => access } }), output = client.outputs[0];
  await Promise.all([output.sysex(Array(14).fill(1)), output.sysex(Array(14).fill(2)), output.noteOn(60)]);
  assert.deepEqual(sent, [1, 1, 1, 2, 2, 2, 'note']); await client.close();
});
