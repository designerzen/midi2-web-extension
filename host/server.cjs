'use strict';
// Local or opt-in LAN WebSocket transport between extensions and the MIDI session.
// Web pages can also reach 127.0.0.1, so a connection must carry a browser-set
// extension Origin and then prove it was approved by the user in the desktop app.
const { randomInt, randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const { addresses, setupPage } = require('./network.cjs');
const { WebSocketServer } = require('ws');
const { Session } = require('./session.cjs');
const { PairingStore } = require('./pairing.cjs');
const { PROTOCOL, DEFAULT_PORT } = require('../shared/protocol.cjs');
const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;
const OPERATIONS = new Set(['connect', 'disconnect', 'ports', 'clock', 'open', 'close', 'send', 'clear']);
const LIMITS = { connections: 128, pending: 4, clients: 256, payload: 64 * 1024, buffered: 4 * 1024 * 1024 };
class BridgeServer extends EventEmitter {
  constructor({ backend, store = new PairingStore(), port = DEFAULT_PORT, pairingTimeout = 120000, helloTimeout = 5000,
    denyCooldown = 30000, heartbeat = 30000, poll = 1000, networkSharing = false, rtcFactory = null } = {}) {
    super();
    Object.assign(this, { store, port, pairingTimeout, helloTimeout, denyCooldown, heartbeat, poll, networkSharing });
    this.rtcFactory = rtcFactory;
    this.backend = backend; this.connections = new Map(); this.denied = new Map();
    this.session = backend && new Session(backend, message => this.route(message));
    this.server = null; this.error = null; this.timers = [];
  }
  async start() {
    const transport = this.transport = http.createServer((req, res) => {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (!this.allowedHost(req)) { res.writeHead(403); res.end(); return; }
      if (req.method !== 'GET' || !['/', '/?midi2bridge=1'].includes(req.url)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(setupPage(req.headers.host));
    });
    const server = new WebSocketServer({ server: transport, maxPayload: LIMITS.payload, perMessageDeflate: false,
      verifyClient: ({ origin, req }) => this.allowed(origin, req) });
    server.on('error', () => {}); // HTTP listen errors are reported by the start promise.
    try {
      await new Promise((resolve, reject) => {
        transport.once('listening', resolve); transport.once('error', reject);
        transport.listen(this.port, this.networkSharing ? '0.0.0.0' : '127.0.0.1');
      });
    } catch (error) {
      this.error = error.code === 'EADDRINUSE' ? `Port ${this.port} is already in use` : error.message;
      this.changed(); throw new Error(this.error);
    }
    this.server = server; this.error = null; this.port = transport.address().port;
    transport.on('error', error => { this.error = error.message; this.changed(); });
    server.on('error', error => { this.error = error.message; this.changed(); });
    server.on('connection', (socket, request) => this.accept(socket, request.headers.origin, request.socket.remoteAddress));
    this.timers.push(setInterval(() => this.checkHealth(), this.heartbeat));
    if (this.session) { this.snapshot = this.devices(); this.timers.push(setInterval(() => this.checkDevices(), this.poll)); }
    this.changed(); return this.port;
  }
  allowedHost(request) {
    // The Host check rejects DNS names that merely resolve to the loopback address.
    const port = request.socket.localPort;
    const hosts = ['127.0.0.1', 'localhost', ...(this.networkSharing ? addresses() : [])];
    return hosts.some(host => `${host}:${port}` === request.headers.host);
  }
  allowed(origin, request) {
    return EXTENSION_ORIGIN.test(origin || '') && this.allowedHost(request)
      && this.connections.size < LIMITS.connections;
  }
  accept(socket, origin, peer) {
    const connection = { id: randomUUID(), socket, origin, peer, state: 'hello', clients: new Set(), alive: true };
    this.connections.set(connection.id, connection);
    connection.timer = setTimeout(() => socket.terminate(), this.helloTimeout);
    this.changed();
    socket.on('error', () => {});
    socket.on('pong', () => { connection.alive = true; });
    socket.on('close', () => this.drop(connection));
    socket.on('message', (data, binary) => {
      if (connection.state === 'closed') return;
      let message;
      try { if (binary) throw new Error(); message = JSON.parse(data.toString('utf8')); if (!message || typeof message !== 'object') throw new Error(); }
      catch { socket.close(1008, 'Invalid message'); return; }
      connection.alive = true;
      if (connection.state === 'hello') this.hello(connection, message);
      else if (message.op === 'ping') this.write(connection, { id: message.id, result: true });
      else if (connection.state === 'ready' && message.type === 'rtc-offer') this.negotiateRTC(connection, message).catch(error => {
        this.write(connection, { type: 'rtc-error', message: error.message }, true);
      });
      else if (connection.state === 'ready' && message.type === 'rtc-activate') {
        if (!connection.rtc?.ready || connection.rtcActive) { this.write(connection, { type: 'rtc-error', message: 'WebRTC is not ready' }, true); return; }
        this.write(connection, { type: 'rtc-active' }, true); connection.rtcActive = true;
      }
      else if (connection.state === 'ready') this.request(connection, message);
      else socket.close(1008, 'Not paired');
    });
  }
  async negotiateRTC(connection, message) {
    if (!this.rtcFactory) throw new Error('WebRTC prototype is available only in the transport lab');
    if (connection.rtc || connection.rtcNegotiating) throw new Error('WebRTC negotiation already started');
    if (typeof message.sdp !== 'string' || message.sdp.length > 48000) throw new Error('Invalid WebRTC offer');
    connection.rtcNegotiating = true;
    try {
      const rtc = await this.rtcFactory({ offer: message.sdp,
        onMessage: data => {
          if (connection.state !== 'ready' || !connection.rtcActive) return;
          try {
            if (typeof data !== 'string' || Buffer.byteLength(data) > LIMITS.payload) throw new Error();
            const message = JSON.parse(data); if (!message || typeof message !== 'object') throw new Error();
            this.request(connection, message);
          } catch { connection.socket.close(1008, 'Invalid MIDI data'); }
        },
        onClose: () => { if (connection.rtcActive && connection.state === 'ready') connection.socket.close(1011, 'WebRTC connection lost'); }
      });
      if (connection.state !== 'ready') { await rtc.close(); return; }
      connection.rtc = rtc;
      this.write(connection, { type: 'rtc-answer', sdp: rtc.answer }, true);
    } finally { connection.rtcNegotiating = false; }
  }
  hello(connection, message) {
    clearTimeout(connection.timer);
    if (message.type !== 'hello' || message.protocol !== PROTOCOL) { connection.state = 'closed'; connection.socket.close(1008, 'Unsupported protocol'); return; }
    if (this.store.verify(connection.origin, message.token)) { this.ready(connection); return; }
    if (this.denied.get(connection.origin) > Date.now()) { this.refuse(connection, 'Pairing was recently declined'); return; }
    const waiting = this.pending();
    if (waiting.length >= LIMITS.pending) {
      // A newer request from the same extension replaces an abandoned one.
      const stale = waiting.find(c => c.origin === connection.origin);
      if (!stale) { this.refuse(connection, 'Too many pairing requests'); return; }
      this.refuse(stale, 'Replaced by a newer pairing request');
    }
    connection.state = 'pairing'; connection.code = String(randomInt(1000000)).padStart(6, '0');
    connection.timer = setTimeout(() => this.refuse(connection, 'Pairing request expired'), this.pairingTimeout);
    this.write(connection, { type: 'pairing', code: connection.code });
    this.changed(); this.emit('pairing', { id: connection.id, origin: connection.origin, code: connection.code });
  }
  ready(connection, token) {
    clearTimeout(connection.timer); connection.state = 'ready'; delete connection.code;
    this.write(connection, { type: 'ready', protocol: PROTOCOL, experimentalRTC: !!this.rtcFactory, ...(token ? { token } : {}) }); this.changed();
  }
  refuse(connection, message) {
    clearTimeout(connection.timer);
    this.write(connection, { type: 'denied', message }); connection.state = 'closed'; connection.socket.close(1000); this.changed();
  }
  pending() { return [...this.connections.values()].filter(c => c.state === 'pairing'); }
  approve(id) {
    const connection = this.pending().find(c => c.id === id);
    if (!connection) throw new Error('Pairing request is no longer waiting');
    this.denied.delete(connection.origin); this.ready(connection, this.store.issue(connection.origin));
  }
  deny(id) {
    const connection = this.pending().find(c => c.id === id);
    if (!connection) return;
    this.denied.set(connection.origin, Date.now() + this.denyCooldown); this.refuse(connection, 'Pairing was declined in the desktop app');
  }
  revoke(origin) {
    this.store.revoke(origin);
    for (const connection of this.connections.values()) if (connection.origin === origin) { this.release(connection); connection.socket.close(4001, 'Pairing revoked'); }
    this.changed();
  }
  request(connection, message) {
    const id = message.id;
    try {
      if (!Number.isSafeInteger(id) || !OPERATIONS.has(message.op) || typeof message.client !== 'string' || !message.client || message.client.length > 100) throw new Error('Invalid bridge request');
      if (!this.session) throw new Error('Native MIDI backend unavailable. Check the desktop app.');
      const client = `${connection.id}/${message.client}`;
      if (message.op === 'connect' && !connection.clients.has(client) && connection.clients.size >= LIMITS.clients) throw new Error('Too many MIDI clients');
      const result = this.session.handle({ op: message.op, client, origin: message.origin, sysex: message.sysex, port: message.port, words: message.words, at: message.at });
      if (message.op === 'connect') { connection.clients.add(client); this.changed(); }
      if (message.op === 'disconnect') { connection.clients.delete(client); this.changed(); }
      if (message.op === 'send') this.emit('traffic');
      this.write(connection, { id, result });
    } catch (error) { this.write(connection, { id, error: { message: error.message } }); }
  }
  route(message) {
    const split = message.client.indexOf('/');
    const connection = this.connections.get(message.client.slice(0, split));
    if (!connection) return;
    this.write(connection, { ...message, client: message.client.slice(split + 1) });
    if (message.event === 'ump') this.emit('traffic');
  }
  write(connection, message, control = false) {
    const { socket } = connection;
    if (connection.state === 'closed' || socket.readyState !== socket.OPEN) return;
    // Dropping a stalled browser is safer than buffering MIDI without limit.
    const transport = connection.rtcActive && !control ? connection.rtc : socket;
    if (transport.bufferedAmount > LIMITS.buffered) { socket.terminate(); return; }
    try { transport.send(JSON.stringify(message)); } catch { socket.terminate(); }
  }
  release(connection) {
    clearTimeout(connection.timer); connection.state = 'closed';
    connection.rtc?.close().catch(error => console.error(error.message));
    for (const client of connection.clients) { try { this.session?.disconnect(client); } catch (error) { console.error(error.message); } }
    connection.clients.clear();
  }
  drop(connection) { this.release(connection); this.connections.delete(connection.id); this.changed(); }
  checkHealth() {
    for (const connection of this.connections.values()) {
      if (!connection.alive) { connection.socket.terminate(); continue; }
      connection.alive = false; connection.socket.ping();
    }
  }
  devices() {
    try { return JSON.stringify([this.backend.getUmpInputs(), this.backend.getUmpOutputs()]); }
    catch (error) { console.error(error.message); return this.snapshot; }
  }
  checkDevices() {
    const snapshot = this.devices();
    if (snapshot === this.snapshot) return;
    this.snapshot = snapshot;
    try { this.session.refresh(); } catch (error) { console.error(error.message); }
    this.changed();
  }
  status() {
    const connections = [...this.connections.values()];
    return { listening: !!this.server, port: this.port, error: this.error, networkSharing: this.networkSharing,
      pending: this.pending().map(c => ({ id: c.id, origin: c.origin, code: c.code, peer: c.peer })),
      paired: this.store.list().map(origin => ({ origin, connections: connections.filter(c => c.origin === origin && c.state === 'ready').length })),
      connected: connections.filter(c => c.state === 'ready').length,
      connecting: connections.filter(c => c.state === 'hello' || c.state === 'pairing').length,
      sessions: connections.reduce((total, c) => total + c.clients.size, 0) };
  }
  changed() { this.emit('change'); }
  // With a close code, browsers are told why before the sockets are dropped.
  async stop(code) {
    this.timers.splice(0).forEach(clearInterval);
    const server = this.server; this.server = null;
    const closing = [...this.connections.values()].map(connection => {
      this.release(connection);
      const { socket } = connection;
      if (!code) { socket.terminate(); return null; }
      return new Promise(resolve => {
        const timer = setTimeout(() => socket.terminate(), 500);
        socket.once('close', () => { clearTimeout(timer); resolve(); }); socket.close(code);
      });
    });
    this.session?.destroy();
    await Promise.all(closing);
    this.connections.clear();
    if (server) await new Promise(resolve => server.close(resolve));
    if (this.transport?.listening) await new Promise(resolve => this.transport.close(resolve));
  }
}
module.exports = { BridgeServer };
