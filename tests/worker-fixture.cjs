'use strict';
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const WebSocket = require('ws');
const { BridgeServer } = require('../host/server.cjs');
const { createBackend } = require('../host/backend.cjs');
const { ORIGIN } = require('./helpers.cjs');
function event() { const listeners = []; return { addListener: fn => listeners.push(fn), emit: (...args) => listeners.forEach(fn => fn(...args)) }; }

// Real worker source, pairing and socket; browser messaging/storage are stubs.
async function setup(t, grants = {}, { approve = true, launcher, sourceTransform = value => value } = {}) {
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
  vm.runInNewContext(sourceTransform(fs.readFileSync(path.join(__dirname, '../extension/worker.js'), 'utf8')), { chrome, URL, TextEncoder, WebSocket: BrowserSocket, crypto: { randomUUID }, setTimeout, clearTimeout, setInterval, clearInterval, console });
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
module.exports = { setup };
