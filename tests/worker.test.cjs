const { test } = require('node:test');
const assert = require('node:assert/strict');
const { BridgeServer } = require('../host/server.cjs');
const { createBackend } = require('../host/backend.cjs');
const { QUIT_CODE } = require('../shared/protocol.cjs');
const { setup } = require('./worker-fixture.cjs');
const until = async (check, timeout = 3000) => { const end = Date.now() + timeout;while (!(await check())) { assert.ok(Date.now() < end, 'timed out'); await new Promise(r => setTimeout(r, 10)); } };
const everything = { 'https://example.com': { devices: '*', sysex: false } };

test('site timing buffer reaches the page access and invalid buffers are rejected', async t => {
  const context = await setup(t, { 'https://example.com': { devices: '*', sysex: false, receiveBufferMs: 12 } }); await paired(context);
  assert.equal((await context.page().request({ op: 'connect' })).result.receiveBufferMs, 12);
  const rejected = await context.ui({ ui: 'enable', origin: 'https://example.com', devices: '*', receiveBufferMs: 101 });
  assert.match(rejected.error, /between 0 and 100/);
});

test('MIDI sends pipeline in order while replies are delayed; clear remains ordered and does not wait for send replies', async t => {
  const context = await setup(t, everything); await paired(context);
  const page = context.page(); const connected = await page.request({ op: 'connect' });
  const port = connected.result.outputs[0].id; await page.request({ op: 'open', port });
  const held = [], observed = [], request = context.server.request.bind(context.server), write = context.server.write.bind(context.server);
  let sending = false;
  context.server.request = (connection, message) => {
    sending = message.op === 'send';
    if (sending) observed.push(message.words[1]);
    try { request(connection, message); } finally { sending = false; }
  };
  context.server.write = (connection, message) => {
    if (sending && message.id) held.push(() => write(connection, message)); else write(connection, message);
  };
  const replies = Array.from({ length: 16 }, (_, value) => page.request({ op: 'send', port, words: [0x40b04a00, value] }));
  await until(() => held.length === 16);
  assert.deepEqual(observed, Array.from({ length: 16 }, (_, i) => i));
  assert.equal((await page.request({ op: 'clear', port })).result, true);
  held.forEach(reply => reply());
  assert.ok((await Promise.all(replies)).every(reply => reply.result === true));
  await page.request({ op: 'disconnect' }); assert.equal(context.session.clients.size, 0);
});

test('duplicate access request cannot release an existing client', async t => {
  const context = await setup(t, everything); await paired(context);
  const page = context.page(); await page.request({ op: 'connect' });
  assert.match((await page.request({ op: 'connect' })).error.message, /already connected/);
  assert.equal(context.session.clients.size, 1);
  assert.ok((await page.request({ op: 'ports' })).result.inputs.length);
});
test('receiver can select a setup URL and changing bridge clears its old credential', async t => {
  const context = await setup(t); await paired(context);
  assert.ok(context.stored.token);
  assert.equal((await context.ui({ ui: 'connection', address: `http://localhost:${context.port}/?midi2bridge=1` })).result, true);
  assert.equal(context.stored.token, null);
  const state = (await context.ui({ ui: 'status' })).result;
  assert.equal(state.host, 'localhost'); assert.equal(state.address, `ws://localhost:${context.port}`);
  for (const address of ['https://evil.example', 'ws://evil.example:38620', 'ws://192.168.1.4:80', 'ws://user:pass@192.168.1.4:38620', 'ws://192.168.1.4:38620/other']) {
    assert.ok((await context.ui({ ui: 'connection', address })).error, address);
  }
});
test('unreachable remote bridge never launches the local desktop app', async t => {
  const context = await setup(t);
  await context.ui({ ui: 'connection', address: `ws://127.0.0.2:${context.port}` });
  await context.ui({ ui: 'link', start: true });
  // macOS drops packets to 127.0.0.2 instead of refusing them, so this can take
  // as long as the worker's 5 second connection timeout.
  await until(async () => (await context.ui({ ui: 'status' })).result.state === 'disconnected', 8000);
  assert.equal(context.launches.length, 0);
});
test('worker rejects sites without an extension-owned origin grant and never connects for them', async t => {
  const { session, page, sockets } = await setup(t); const denied = await page().request({ op: 'connect', origin: 'https://trusted.example' });
  assert.match(denied.error.message, /Enable MIDI/); assert.equal(denied.error.name, 'NotAllowedError');
  assert.equal(session.clients.size, 0); assert.equal(sockets.length, 0);
});
test('an unpaired extension reports the code, then works once the desktop user approves', async t => {
  const { server, page, ui, stored } = await setup(t, everything, { approve: false }); const browserPage = page();
  const waiting = await browserPage.request({ op: 'connect' });
  const [request] = server.status().pending;
  assert.equal(waiting.error.name, 'NotAllowedError'); assert.ok(waiting.error.message.includes(request.code));
  assert.equal((await ui({ ui: 'status' })).result.code, request.code);
  assert.match((await browserPage.request({ op: 'connect' })).error.message, /Approve this extension/);
  server.approve(request.id); await until(async () => (await ui({ ui: 'status' })).result.state === 'ready');
  assert.ok(stored.token); assert.equal((await browserPage.request({ op: 'connect' })).result.outputs.length, 1);
});
test('worker derives origin/client from the sender and restricts SysEx to the grant', async t => {
  const { session, page } = await setup(t, everything);
  const browserPage = page(), spoofed = { op: 'connect', client: 'spoofed', origin: 'https://other.example', sysex: true };
  assert.match((await browserPage.request(spoofed)).error.message, /Approve/);
  let connected;
  await until(async () => (connected = await browserPage.request(spoofed)).result);
  assert.equal(connected.result.sysexEnabled, false);
  const [id, client] = [...session.clients][0]; assert.ok(!id.endsWith('spoofed')); assert.equal(client.origin, 'https://example.com');
  const port = connected.result.outputs[0].id; await browserPage.request({ op: 'open', port });
  const rejected = await browserPage.request({ op: 'send', port, words: [0x5005017d, 0, 0, 0] });
  assert.match(rejected.error.message, /denied/); browserPage.port.onDisconnect.emit();
  await until(() => session.clients.size === 0);
});
async function paired(context) {
  await context.ui({ ui: 'link' }); await until(async () => (await context.ui({ ui: 'status' })).result.state === 'ready');
}
test('revoking a site closes its live sessions immediately', async t => {
  const context = await setup(t, structuredClone(everything)); await paired(context);
  const browserPage = context.page(); await browserPage.request({ op: 'connect' });
  const result = await context.ui({ ui: 'disable', origin: 'https://example.com' });
  assert.equal(result.result, true); assert.equal(browserPage.port.disconnected, true);
  await until(() => context.session.clients.size === 0);
});
test('device allowlists are applied before native access is opened', async t => {
  const context = await setup(t, { 'https://example.com': { devices: [], sysex: false } }); await paired(context);
  const browserPage = context.page(); const connected = await browserPage.request({ op: 'connect' });
  assert.equal(connected.result.inputs.length, 0); assert.equal(connected.result.outputs.length, 0);
  assert.match((await browserPage.request({ op: 'open', port: 'input:demo-loopback' })).error.message, /Device access denied/);
  context.session.refresh(); await until(() => browserPage.replies.some(message => message.event === 'ports'));
  const hotplug = browserPage.replies.find(message => message.event === 'ports');
  assert.equal(hotplug.inputs.length, 0); assert.equal(hotplug.outputs.length, 0);
});
test('losing the desktop app marks pages offline and a later connect recovers', async t => {
  const context = await setup(t, everything); await paired(context);
  const browserPage = context.page(); await browserPage.request({ op: 'connect' });
  context.sockets.at(-1).terminate();
  await until(() => browserPage.replies.some(message => message.event === 'offline'));
  await until(() => context.session.clients.size === 0);
  assert.equal((await browserPage.request({ op: 'ports' })).error.name, 'NetworkError');
  assert.ok((await browserPage.request({ op: 'connect' }, 'again')).result);
  await context.server.stop(); await until(async () => (await context.ui({ ui: 'status' })).result.state === 'disconnected');
  assert.equal((await browserPage.request({ op: 'connect' }, 'third')).error.name, 'NetworkError');
});
test('a page starts the app when nothing is listening, but not after a deliberate quit', async t => {
  let context, restarted;
  const launcher = async () => {
    restarted = new BridgeServer({ backend: createBackend({ mock: true }), port: context.port, store: context.server.store });
    await restarted.start(); return { started: true };
  };
  context = await setup(t, everything, { launcher }); t.after(() => restarted?.stop());
  await paired(context); await context.server.stop();
  await until(async () => (await context.ui({ ui: 'status' })).result.state === 'disconnected');
  const browserPage = context.page();
  assert.ok((await browserPage.request({ op: 'connect' })).result); assert.deepEqual(context.launches, ['org.midi2bridge.launcher']);
  await restarted.stop(QUIT_CODE); await until(() => context.flags.quit === true);
  assert.equal((await browserPage.request({ op: 'connect' }, 'after-quit')).error.name, 'NetworkError');
  assert.equal(context.launches.length, 1);
  await context.ui({ ui: 'link', start: true });
  await until(async () => (await context.ui({ ui: 'status' })).result.state === 'ready');
  assert.equal(context.launches.length, 2); assert.equal(context.flags.quit, undefined);
});
