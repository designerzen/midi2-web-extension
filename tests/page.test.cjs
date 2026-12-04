const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Session } = require('../host/session.cjs');
const { createBackend } = require('../host/backend.cjs');
function page() {
  const window = new EventTarget(), navigator = {}, requests = [];
  const deliver = data => { const event = new Event('message'); Object.assign(event, { data: { channel: 'midi2-extension', ...data }, origin: 'https://example.com', source: window }); window.dispatchEvent(event); };
  const session = new Session(createBackend({ mock: true }), event => queueMicrotask(() => deliver(event)));
  window.postMessage = message => queueMicrotask(() => {
    if (message.probe) { deliver({ ready: true }); return; }
    requests.push(message);
    try {
      const result = session.handle({ ...message, client: message.access, origin: 'https://example.com' });
      deliver({ id: message.id, client: message.access, result: message.op === 'connect' ? { ...result, sysexEnabled: message.sysex === true } : result });
    }
    catch (error) { deliver({ id: message.id, error: { message: error.message } }); }
  });
  window.isSecureContext = true;
  const context = vm.createContext({ window, navigator, location: { origin: 'https://example.com' }, document: {}, Event, EventTarget, DOMException, Uint8Array, Uint32Array, performance, crypto: { randomUUID }, setTimeout, clearTimeout, console });
  for (const file of ['codec.js', 'page.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension', file), 'utf8'), context);
  return { navigator, requests, session, deliver };
}
test('page shim does not open devices during discovery; UMP API preserves all words', async () => {
  const { navigator, requests, session } = page();
  try {
    const access = await navigator.requestMIDI2Access();
    assert.equal(requests.filter(r => r.op === 'open').length, 0);
    const input = [...access.inputs.values()][0], output = [...access.outputs.values()][0];
    const received = new Promise(resolve => input.onumpmessage = resolve); await input.open();
    await output.sendUMP([0x4f123c4a, 0xdeadbeef]);
    assert.deepEqual(Array.from((await received).data), [0x4f123c4a, 0xdeadbeef]);
    await access.close(); assert.equal(session.clients.size, 0);
  } finally { session.destroy(); }
});
test('Web MIDI handler opens implicitly and receives reduced bytes with usable timestamps', async () => {
  const { navigator, session } = page();
  try {
    const access = await navigator.requestMIDIAccess();
    const input = [...access.inputs.values()][0], output = [...access.outputs.values()][0];
    const received = new Promise(resolve => input.addEventListener('midimessage', resolve, { once: true }));
    await input.open(); await output.sendUMP([0x40b04a00, 0x12345678]);
    const event = await received;
    assert.deepEqual(Array.from(event.data), [0xb0, 74, 9]); assert.ok(Number.isFinite(event.timeStamp));
    assert.throws(() => output.send([0x90, 60]), /incomplete/);
    assert.throws(() => output.sendUMP([0x5005017d, 0, 0, 0]), /access denied/);
    await access.close();
  } finally { session.destroy(); }
});
test('concurrent multipart SysEx messages are not interleaved', async () => {
  const { navigator, requests, session } = page();
  try {
    const access = await navigator.requestMIDIAccess({ sysex: true }), output = [...access.outputs.values()][0];
    await output.open();
    const message = fill => [0xf0, ...Array(14).fill(fill), 0xf7];
    output.send(message(1)); output.send(message(2)); output.send([0x90, 60, 1]);
    await new Promise(resolve => setTimeout(resolve, 50));
    const order = requests.filter(r => r.op === 'send').map(r => r.words[0] >>> 28 === 3 ? r.words[0] & 255 : 'note');
    assert.deepEqual(order, [1, 1, 1, 2, 2, 2, 'note']);
    await access.close();
  } finally { session.destroy(); }
});
test('a failed clock synchronisation releases the connection', async () => {
  const { navigator, session } = page();
  const handle = session.handle.bind(session);
  session.handle = message => { if (message.op === 'clock') throw new Error('clock failed'); return handle(message); };
  try {
    await assert.rejects(navigator.requestMIDI2Access(), /clock failed/);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(session.clients.size, 0);
  } finally { session.destroy(); }
});
