'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');
const { addresses, connectionCards } = require('../host/network.cjs');
const { BridgeServer } = require('../host/server.cjs');
const { createBackend } = require('../host/backend.cjs');
const { connect, ORIGIN } = require('./helpers.cjs');

function get(port, host) {
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: '/?midi2bridge=1', headers: { Host: host } }, res => {
      let body = ''; res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    }).on('error', reject);
  });
}
test('setup addresses and QR PNGs are local by default and use deduplicated LAN IPv4 addresses when shared', async () => {
  assert.deepEqual(addresses({ wifi: [{ family: 'IPv4', address: '192.168.1.2', internal: false }],
    other: [{ family: 'IPv4', address: '192.168.1.2', internal: false }, { family: 'IPv6', address: '::1', internal: true }] }), ['192.168.1.2']);
  const [card] = await connectionCards(38620, false);
  assert.equal(card.web, 'http://127.0.0.1:38620/?midi2bridge=1');
  assert.equal(card.websocket, 'ws://127.0.0.1:38620');
  assert.match(card.qr, /^data:image\/png;base64,iVBOR/);
  const cards = await connectionCards(38621, true);
  assert.deepEqual(cards.map(c => c.host), addresses());
  assert.ok(cards.every(c => c.web.includes(':38621/') && !c.web.includes('token')));
});
test('HTTP instructions validate Host and do not grant MIDI or expose credentials', async t => {
  const server = new BridgeServer({ port: 0 }); await server.start(); t.after(() => server.stop());
  assert.equal(server.transport.address().address, '127.0.0.1');
  const page = await get(server.port, `127.0.0.1:${server.port}`);
  assert.equal(page.status, 200); assert.match(page.body, /Save &amp; connect/);
  assert.match(page.body, new RegExp(`ws://127.0.0.1:${server.port}`));
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal((await get(server.port, `attacker.example:${server.port}`)).status, 403);
  for (const address of addresses()) assert.equal((await get(server.port, `${address}:${server.port}`)).status, 403);
  assert.equal(server.status().connected, 0);
});
test('LAN sharing accepts a real interface connection only with an extension origin and pairing', async t => {
  const [address] = addresses(); if (!address) { t.skip('No LAN IPv4 interface'); return; }
  const server = new BridgeServer({ port: 0, networkSharing: true }); await server.start(); t.after(() => server.stop());
  assert.equal(server.transport.address().address, '0.0.0.0');
  assert.equal((await get(server.port, `${address}:${server.port}`)).status, 200);
  const open = origin => new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://${address}:${server.port}`, { origin });
    socket.once('open', () => resolve(socket)); socket.once('error', reject);
  });
  await assert.rejects(open('https://evil.example'), /401/);
  const socket = await open(ORIGIN); t.after(() => socket.terminate());
  const next = () => new Promise(resolve => socket.once('message', data => resolve(JSON.parse(data))));
  let reply = next(); socket.send(JSON.stringify({ type: 'hello', protocol: 1 }));
  assert.equal((await reply).type, 'pairing');
  assert.equal(server.status().connected, 0);
  reply = next(); server.approve(server.status().pending[0].id);
  assert.equal((await reply).type, 'ready');
});
test('ten independently paired receivers retain their tokens and all receive the same MIDI input', async t => {
  const server = new BridgeServer({ backend: createBackend({ mock: true }), port: 0, networkSharing: true });
  await server.start(); t.after(() => server.stop());
  const clients = [], tokens = [];
  for (let index = 0; index < 10; index++) {
    const client = await connect(server.port); clients.push(client);
    await client.next(m => m.type === 'pairing'); server.approve(server.status().pending[0].id);
    tokens.push((await client.next(m => m.type === 'ready')).token);
    const { result } = await client.request({ op: 'connect', client: 'listener', origin: 'https://example.com' });
    await client.request({ op: 'open', client: 'listener', port: result.inputs[0].id });
    client.output = result.outputs[0].id;
  }
  assert.ok(tokens.every(token => server.store.verify(ORIGIN, token)));
  await clients[0].request({ op: 'open', client: 'listener', port: clients[0].output });
  const words = [0x40903c00, 0xabcd0000];
  await clients[0].request({ op: 'send', client: 'listener', port: clients[0].output, words });
  for (const client of clients) assert.deepEqual((await client.next(m => m.event === 'ump')).words, words);
  clients.forEach(client => client.close());
});
