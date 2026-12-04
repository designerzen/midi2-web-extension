const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const WebSocket = require('ws');
const { BridgeServer } = require('../host/server.cjs');
const { createBackend } = require('../host/backend.cjs');
const { ORIGIN } = require('./helpers.cjs');
const { QUIT_CODE } = require('../shared/protocol.cjs');
function event() { const listeners = []; return { addListener: fn => listeners.push(fn), emit: (...args) => listeners.forEach(fn => fn(...args)) }; }
const until = async check => { const end = Date.now() + 3000; while (!(await check())) { assert.ok(Date.now() < end, 'timed out'); await new Promise(r => setTimeout(r, 10)); } };
// Runs the real service worker against the real desktop server over a real socket.
async function setup(t, grants = {}, { approve = true, launcher } = {}) {
  const server = new BridgeServer({ backend: createBackend({ mock: true }), port: 0 });
  const port = await server.start();
  if (approve) server.on('pairing', request => server.approve(request.id));
  const stored = { grants, port }, sockets = [];
  class BrowserSocket extends WebSocket { constructor(url) { super(url, { origin: ORIGIN }); this.on('error', () => {}); sockets.push(this); } }
  const session = {}, launches = [];
  const sendNativeMessage = async name => { launches.push(name); if (!launcher) throw new Error('Specified native messaging host not found.'); return launcher(); };
  const chrome = { runtime: { sendNativeMessage, onConnect: event(), onMessage: event(), getURL: file => ORIGIN + '/' + file },
    storage: { local: { get: async () => structuredClone(stored), set: async value => { Object.assign(stored, value); } },
      session: { get: async () => ({ ...session }), set: async value => { Object.assign(session, value); }, remove: async key => { delete session[key]; } } },
    scripting: { getRegisteredContentScripts: async () => [], unregisterContentScripts: async () => {}, registerContentScripts: async () => {} } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/worker.js'), 'utf8'), { chrome, URL, TextEncoder, WebSocket: BrowserSocket, crypto: { randomUUID }, setTimeout, clearTimeout, setInterval, clearInterval, console });
  t.after(async () => { for (const socket of sockets) socket.terminate(); await server.stop(); });
  function page(origin = 'https://example.com') {
    const replies = [], waiters = new Map(); let id = 0;
    const channel = { name: 'midi2-page', sender: { url: origin + '/music', tab: { id: 1 }, frameId: 0 }, onMessage: event(), onDisconnect: event(),
      postMessage(message) { replies.push(message); waiters.get(message.id)?.(message); waiters.delete(message.id); },
      disconnect() { channel.disconnected = true; } };
    chrome.runtime.onConnect.emit(channel);
    return { port: channel, replies, request: (data, access = 'access') => new Promise(resolve => { const requestId = ++id; waiters.set(requestId, resolve); channel.onMessage.emit({ id: requestId, access, ...data }); }) };
  }
  const ui = data => new Promise(resolve => chrome.runtime.onMessage.emit(data, { url: chrome.runtime.getURL('popup.html') }, resolve));
  return { server, port, session: server.session, chrome, page, ui, stored, sockets, launches, flags: session };
}
const everything = { 'https://example.com': { devices: '*', sysex: false } };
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
