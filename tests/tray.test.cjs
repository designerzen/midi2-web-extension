'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { trayState, TrayIndicator } = require('../desktop/tray-state.cjs');
const { createBackend } = require('../host/backend.cjs');
const { BridgeServer } = require('../host/server.cjs');

test('tray colour follows the connection', () => {
  assert.equal(trayState({ listening: false, error: null }), 'orange');
  assert.equal(trayState({ listening: false, error: 'Port in use' }), 'red');
  assert.equal(trayState({ listening: true, connected: 0, connecting: 0 }), 'red');
  assert.equal(trayState({ listening: true, connected: 0, connecting: 1 }), 'orange');
  assert.equal(trayState({ listening: true, connected: 1, connecting: 1 }), 'orange');
  assert.equal(trayState({ listening: true, connected: 2, connecting: 0 }), 'green');
});

test('green flashes while data moves, then settles; other colours never flash', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let time = 1000;
  const shown = [];
  const indicator = new TrayIndicator(name => shown.push(name), { interval: 100, now: () => time });
  const step = () => { time += 100; t.mock.timers.tick(100); };
  indicator.activity();
  assert.deepEqual(shown, []);
  indicator.set('green');
  for (let i = 0; i < 50; i++) indicator.activity();
  assert.deepEqual(shown, ['green', 'flash']);
  step(); indicator.activity(); step();
  assert.deepEqual(shown, ['green', 'flash', 'green', 'flash']);
  step(); step();
  assert.equal(shown.at(-1), 'green');
  const settled = shown.length;
  step();
  assert.equal(shown.length, settled);
  indicator.activity(); indicator.set('red'); step();
  assert.equal(shown.at(-1), 'red');
});

test('every tray colour has an icon', () => {
  for (const name of ['red', 'orange', 'green', 'flash']) assert.ok(fs.existsSync(path.join(__dirname, `../desktop/assets/tray-${name}.png`)), name);
});

test('the server reports traffic only for MIDI packets to or from a connection', () => {
  const server = new BridgeServer({ backend: createBackend({ mock: true }) });
  let traffic = 0;
  server.on('traffic', () => traffic++);
  const written = [];
  server.connections.set('c', { state: 'ready', clients: new Set(), socket: { OPEN: 1, readyState: 1, bufferedAmount: 0, send: data => written.push(JSON.parse(data)) } });
  server.route({ client: 'c/page', event: 'ports' });
  server.route({ client: 'gone/page', event: 'ump' });
  assert.equal(traffic, 0);
  server.route({ client: 'c/page', event: 'ump', words: [0x20903c40] });
  assert.equal(traffic, 1);
  const connection = server.connections.get('c');
  const request = (id, op, extra = {}) => server.request(connection, { id, op, client: 'page', origin: 'https://example.com', ...extra });
  request(1, 'connect');
  const port = written.at(-1).result.outputs[0].id;
  request(2, 'open', { port });
  assert.equal(traffic, 1);
  request(3, 'send', { port, words: [0x20903c40] });
  assert.equal(traffic, 2);
  request(4, 'send', { port, words: [] });
  assert.equal(traffic, 2);
  assert.equal(server.status().connected, 1);
  server.session.destroy();
});
