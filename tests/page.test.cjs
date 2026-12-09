const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Session } = require('../host/session.cjs');
const { createBackend } = require('../host/backend.cjs');
function page({ onClockTimer } = {}) {
  const window = new EventTarget(), navigator = {}, requests = [];
  const deliver = data => { const event = new Event('message'); Object.assign(event, { data: { channel: 'midi2-extension', ...data }, origin: 'https://example.com', source: window }); window.dispatchEvent(event); };
  const session = new Session(createBackend({ mock: true }), event => queueMicrotask(() => deliver(event)));
  const destroy = session.destroy.bind(session);
  session.destroy = () => { deliver({ event: 'offline', message: 'Test ended' }); destroy(); };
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
  const timeout = (fn, delay) => delay === 10000 && onClockTimer ? (onClockTimer(fn), 0) : setTimeout(fn, delay);
  const context = vm.createContext({ window, navigator, location: { origin: 'https://example.com' }, document: {}, Event, EventTarget, DOMException, Uint8Array, Uint32Array, performance, crypto: { randomUUID }, setTimeout: timeout, clearTimeout, console });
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

test('clock refresh corrects drift and stops scheduling after access closes', async () => {
  let refresh, schedules = 0;
  const { navigator, session } = page({ onClockTimer: fn => { refresh = fn; schedules++; } });
  try {
    const access = await navigator.requestMIDI2Access(); const initial = access.timing.clockOffsetMs;
    const clock = session.clock; session.clock = () => clock() + 30;
    await refresh(); assert.ok(access.timing.clockOffsetMs - initial > 25);
    assert.equal(schedules, 2); assert.ok(access.timing.roundTripMs >= 0);
    await access.close(); await refresh(); assert.equal(schedules, 2);
  } finally { session.destroy(); }
});

test('optional receive buffer delays messages, reports late arrivals, and cancels pending input on close', async () => {
  const { navigator, session, deliver } = page();
  try {
    await assert.rejects(navigator.requestMIDI2Access({ receiveBufferMs: -1 }), /Receive buffer/);
    const access = await navigator.requestMIDI2Access({ receiveBufferMs: 45 });
    const input = [...access.inputs.values()][0], output = [...access.outputs.values()][0], received = [];
    input.onumpmessage = event => received.push(event); await input.open();
    await output.sendUMP([0x40903c00, 0xabcd0000]);
    assert.equal(received.length, 0);
    await new Promise(resolve => setTimeout(resolve, 65));
    assert.equal(received.length, 1);
    assert.ok(received[0].playbackTime - received[0].receivedTime >= 44);
    assert.equal(access.timing.receivedMessages, 1);
    // Closing and reopening an input must not revive previously buffered notes.
    await output.sendUMP([0x40803c00, 0]); await input.close(); await input.open();
    await new Promise(resolve => setTimeout(resolve, 65)); assert.equal(received.length, 1);
    const client = [...session.clients.keys()][0];
    deliver({ event: 'ump', client, port: input.id, words: [0x40b04a00, 0], hostTime: performance.now() - 100 });
    assert.ok(access.timing.lateMessages > 0); assert.ok(access.timing.maxLatenessMs > 40);
    await output.sendUMP([0x40903d00, 0xabcd0000]); await access.close();
    const count = received.length; await new Promise(resolve => setTimeout(resolve, 65)); assert.equal(received.length, count);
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

test('large SysEx sends remain bounded and can be cancelled between batches', async () => {
  const { navigator, requests, session } = page();
  try {
    const access = await navigator.requestMIDIAccess({ sysex: true }), output = [...access.outputs.values()][0]; await output.open();
    let packets = 0;
    const handle = session.handle.bind(session);
    session.handle = message => {
      const result = handle(message);
      if (message.op === 'send' && ++packets === 64) output.clear();
      return result;
    };
    output.send([0xf0, ...Array(4096).fill(1), 0xf7]);
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(requests.filter(message => message.op === 'send').length, 64);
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
