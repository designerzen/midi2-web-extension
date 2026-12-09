const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBackend } = require('../host/backend.cjs');
const { BridgeServer } = require('../host/server.cjs');
const { PairingStore } = require('../host/pairing.cjs');
const { connect, ORIGIN } = require('./helpers.cjs');
async function serve(t, options = {}) {
  const server = new BridgeServer({ backend: createBackend({ mock: true }), port: 0, ...options });
  const port = await server.start(); t.after(() => server.stop());
  return { server, port };
}
async function paired(server, port, options) {
  const client = await connect(port, options);
  await client.next(m => m.type === 'pairing'); server.approve(server.status().pending[0].id);
  const { token } = await client.next(m => m.type === 'ready');
  return { client, token };
}
const until = async check => { const end = Date.now() + 3000; while (!check()) { assert.ok(Date.now() < end, 'timed out'); await new Promise(r => setTimeout(r, 10)); } };
test('web pages, local scripts without an extension origin and rebound hosts cannot connect', async t => {
  const { port } = await serve(t);
  for (const origin of ['https://evil.example', 'http://127.0.0.1:8787', 'null', undefined, 'chrome-extension://short']) {
    await assert.rejects(connect(port, { origin: origin || '' }), /401/);
  }
  await assert.rejects(connect(port, { headers: { Host: 'attacker.example' } }), /401/);
});
test('an unpaired extension cannot use MIDI until approved; the token then reconnects', async t => {
  const { server, port } = await serve(t);
  const intruder = await connect(port);
  await intruder.next(m => m.type === 'pairing');
  intruder.send({ id: 1, op: 'connect', client: 'a', origin: 'https://example.com' });
  assert.equal(await intruder.done, 1008); assert.equal(server.session.clients.size, 0);
  const { client, token } = await paired(server, port); client.close();
  const again = await connect(port, { token });
  assert.equal((await again.next(m => m.type)).type, 'ready'); again.close();
  const other = await connect(port, { token, origin: 'chrome-extension://' + 'b'.repeat(32) });
  assert.equal((await other.next(m => m.type)).type, 'pairing'); other.close();
});
test('UMP loops back to its own connection and disconnecting releases native state', async t => {
  const { server, port } = await serve(t);
  const first = await paired(server, port), second = await connect(port, { token: first.token });
  await second.next(m => m.type === 'ready');
  for (const client of [first.client, second]) {
    const { result } = await client.request({ op: 'connect', client: 'same-id', origin: 'https://example.com' });
    await client.request({ op: 'open', client: 'same-id', port: result.outputs[0].id });
    client.input = result.inputs[0].id; client.output = result.outputs[0].id;
  }
  await first.client.request({ op: 'open', client: 'same-id', port: first.client.input });
  const words = [0x4f123c4a, 0xdeadbeef];
  assert.equal((await second.request({ op: 'send', client: 'same-id', port: second.output, words })).result, true);
  const received = await first.client.next(m => m.event === 'ump');
  assert.deepEqual(received.words, words); assert.equal(received.client, 'same-id');
  assert.equal(second.messages.filter(m => m.event === 'ump').length, 0);
  assert.match((await second.request({ op: 'send', client: 'same-id', port: second.output, words: [0x40903c00] })).error.message, /length/);
  first.client.close(); second.close();
  await until(() => server.session.clients.size === 0 && server.session.owners.size === 0);
});
test('declined, expired and revoked pairings are closed', async t => {
  const { server, port } = await serve(t, { pairingTimeout: 50, denyCooldown: 10000 });
  const expired = await connect(port);
  assert.match((await expired.next(m => m.type === 'denied')).message, /expired/); await expired.done;
  const { client, token } = await paired(server, port);
  await client.request({ op: 'connect', client: 'a', origin: 'https://example.com' });
  server.revoke(ORIGIN); assert.equal(await client.done, 4001); assert.equal(server.session.clients.size, 0);
  const again = await connect(port, { token });
  await again.next(m => m.type === 'pairing'); server.deny(server.status().pending[0].id);
  assert.match((await again.next(m => m.type === 'denied')).message, /declined/); await again.done;
  const retry = await connect(port);
  assert.match((await retry.next(m => m.type)).message, /recently declined/);
});
test('malformed and oversized frames close the connection; silent sockets are dropped', async t => {
  const { server, port } = await serve(t, { helloTimeout: 50 });
  const silent = await connect(port, { hello: false }); await silent.done;
  for (const payload of ['not json', 'null', 'x'.repeat(70000)]) {
    const client = await connect(port, { hello: false }); client.socket.send(payload); await client.done;
  }
  await until(() => server.connections.size === 0);
});
test('a busy port is reported instead of crashing', async t => {
  const { port } = await serve(t);
  const second = new BridgeServer({ backend: createBackend({ mock: true }), port });
  await assert.rejects(second.start(), /already in use/); assert.equal(second.status().listening, false); await second.stop();
});
test('pairing file stores hashes only and survives a restart', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'midi2-pairing-')); t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'pairings.json'), token = new PairingStore(file).issue(ORIGIN);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(token));
  const reloaded = new PairingStore(file);
  assert.equal(reloaded.verify(ORIGIN, token), true); assert.equal(reloaded.verify(ORIGIN, 'guess'), false);
  reloaded.revoke(ORIGIN); assert.equal(new PairingStore(file).verify(ORIGIN, token), false);
});

test('experimental WebRTC is opt-in, requires pairing, and retains MIDI authorization and cleanup', async t => {
  let callbacks, closed = 0, created = 0;
  const sent = [];
  const rtcFactory = async options => {
    created++; callbacks = options;
    return { answer: 'test-answer', ready: true, bufferedAmount: 0, send: data => sent.push(JSON.parse(data)), close: async () => { closed++; } };
  };
  const { server, port } = await serve(t, { rtcFactory });
  const unpaired = await connect(port); await unpaired.next(m => m.type === 'pairing');
  unpaired.send({ type: 'rtc-offer', sdp: 'test-offer' }); assert.equal(await unpaired.done, 1008); assert.equal(created, 0);
  const { client } = await paired(server, port);
  client.send({ type: 'rtc-offer', sdp: 'test-offer' });
  assert.equal((await client.next(m => m.type === 'rtc-answer')).sdp, 'test-answer');
  client.send({ type: 'rtc-activate' }); await client.next(m => m.type === 'rtc-active');
  callbacks.onMessage(JSON.stringify({ id: 1, op: 'connect', client: 'rtc', origin: 'https://example.com', sysex: false }));
  const output = sent.at(-1).result.outputs[0].id;
  callbacks.onMessage(JSON.stringify({ id: 2, op: 'open', client: 'rtc', port: output }));
  callbacks.onMessage(JSON.stringify({ id: 3, op: 'send', client: 'rtc', port: output, words: [0x5005017d, 0, 0, 0] }));
  assert.match(sent.at(-1).error.message, /denied/);
  callbacks.onClose(); assert.equal(await client.done, 1011);
  await until(() => server.session.clients.size === 0 && closed > 0);
});

test('normal desktop transport refuses WebRTC negotiation and stays usable over WebSocket', async t => {
  const { server, port } = await serve(t); const { client } = await paired(server, port);
  client.send({ type: 'rtc-offer', sdp: 'test-offer' });
  assert.match((await client.next(m => m.type === 'rtc-error')).message, /transport lab/);
  assert.ok((await client.request({ op: 'connect', client: 'websocket', origin: 'https://example.com' })).result);
  client.close();
});
