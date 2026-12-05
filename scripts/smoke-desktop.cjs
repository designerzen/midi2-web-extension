'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const net = require('node:net');
const { app } = require('electron');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'midi2-desktop-'));
app.setPath('userData', data);
Object.assign(process.env, { MIDI2_BRIDGE_SMOKE: '1', MIDI2_BRIDGE_MOCK: '1', MIDI2_BRIDGE_PORT: '0' });
const { state } = require('../desktop/main.cjs');
const { connect } = require('../tests/helpers.cjs');
const timeout = setTimeout(() => { console.error('Desktop smoke timed out'); app.exit(1); }, 30000);
async function until(check, label) {
  const end = Date.now() + 5000;
  while (!(await check())) { if (Date.now() > end) throw new Error('Timed out waiting for ' + label); await new Promise(resolve => setTimeout(resolve, 25)); }
}
const freePort = () => new Promise(resolve => { const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
async function main() {
  await app.whenReady();
  await until(() => state.window?.isVisible(), 'the window');
  const { window, server, tray } = state, page = window.webContents;
  const run = code => page.executeJavaScript(code);
  assert.ok(tray && !tray.isDestroyed(), 'tray icon was not created');
  assert.equal(await run('typeof require'), 'undefined');
  await until(async () => (await run('document.querySelector("#server").textContent')).startsWith('Ready'), 'server status');
  assert.equal(state.indicator.state, 'red');
  const client = await connect(server.port);
  const pairing = await client.next(message => message.type === 'pairing');
  await until(async () => (await run('document.querySelector("#pending").textContent')).includes(pairing.code), 'pairing request');
  await run('[...document.querySelectorAll("#pending button")].find(button => button.textContent === "Allow").click()');
  assert.ok((await client.next(message => message.type === 'ready')).token);
  await until(() => state.indicator.state === 'green', 'a green tray icon');
  const reply = await client.request({ op: 'connect', client: 'smoke', origin: 'https://example.com' });
  assert.equal(reply.result.inputs.length, 1);
  window.minimize(); await until(() => !window.isVisible(), 'minimise to tray');
  tray.emit('click'); await until(() => window.isVisible() && !window.isMinimized(), 'restore from tray');
  window.close(); await until(() => !window.isVisible(), 'close to tray');
  assert.equal(window.isDestroyed(), false);
  assert.equal((await client.request({ op: 'ports', client: 'smoke' })).result.outputs.length, 1);
  client.close();
  await until(() => state.indicator.state === 'red', 'a red tray icon');
  delete process.env.MIDI2_BRIDGE_PORT;
  const [first, second] = await Promise.all([freePort(), freePort()]);
  const previous = state.server;
  await run(`Promise.all([window.bridge.settings({ port: ${first} }), window.bridge.settings({ port: ${second} })])`);
  assert.equal(state.server.status().listening, true); assert.equal(state.server.port, second);
  assert.equal(previous.status().listening, false);
  await assert.rejects(connect(first), /ECONNREFUSED/);
  console.log('Desktop smoke passed: tray icon, isolated renderer, pairing approval, WebSocket session, minimise/close to tray and restore.');
}
main().then(() => { clearTimeout(timeout); app.quit(); }, error => { console.error(error); app.exit(1); });
app.on('quit', () => { try { fs.rmSync(data, { recursive: true, force: true }); } catch {} });
