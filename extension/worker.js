'use strict';
const DEFAULT_PORT = 38620, PROTOCOL = 1, QUIT_CODE = 4002;
const LAUNCHER = 'org.midi2bridge.launcher', LAUNCH_COOLDOWN = 30000;
const pages = new Map(), requests = new Map(), routes = new Map();
let link = null, nextId = 0, launching = null, launchedAt = -Infinity;
const status = { state: 'disconnected', code: null, error: null };
function fail(name, message) { const error = new Error(message); error.name = name; return error; }
const unpaired = code => fail('NotAllowedError', `Approve this extension in the MIDI 2 Bridge desktop app (pairing code ${code}), then try again`);
// Asks the registered launcher to start the desktop app. Automatic attempts are rate
// limited and respect a deliberate quit; the popup button always tries.
async function launch(requested) {
  if (launching) return launching;
  if (!requested && (Date.now() - launchedAt < LAUNCH_COOLDOWN || (await chrome.storage.session.get('quit')).quit)) return false;
  launchedAt = Date.now();
  return launching = chrome.runtime.sendNativeMessage(LAUNCHER, { op: 'launch' })
    .then(reply => reply?.started === true, () => false).finally(() => { launching = null; });
}
// Connects, starting the desktop app first if nothing is listening.
async function ensure(requested = false) {
  try { return await open(); }
  catch (error) {
    const { host = '127.0.0.1' } = await chrome.storage.local.get('host');
    if (!['127.0.0.1', 'localhost'].includes(host)) throw error;
    if (error.name !== 'NetworkError' || !await launch(requested)) throw error;
    for (let attempt = 0; ; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      try { return await open(); }
      catch (retry) { if (retry.name !== 'NetworkError' || attempt >= 24) throw retry; }
    }
  }
}
// Opens (or reuses) the WebSocket to the desktop app. Resolves once it is paired and ready.
function open() {
  if (link) return status.state === 'pairing' ? Promise.reject(unpaired(status.code)) : link.promise;
  const current = { closed: false };
  link = current; Object.assign(status, { state: 'connecting', code: null, error: null });
  current.promise = new Promise((resolve, reject) => {
    current.reject = reject;
    chrome.storage.local.get(['token', 'port', 'host']).then(({ token, port = DEFAULT_PORT, host = '127.0.0.1' }) => {
      if (current.closed) return;
      const socket = current.socket = new WebSocket(`ws://${host}:${port}`);
      current.timer = setTimeout(() => close(current, fail('NetworkError', 'The MIDI 2 Bridge desktop app did not respond')), 5000);
      socket.onopen = () => {
        socket.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL, token }));
        // Traffic at under 30 second intervals keeps the Manifest V3 service worker alive.
        current.ping = setInterval(() => { try { socket.send(JSON.stringify({ op: 'ping', id: 0 })); } catch {} }, 20000);
      };
      socket.onclose = event => {
        if (event.code === QUIT_CODE) chrome.storage.session.set({ quit: true });
        close(current, fail('NetworkError', 'Cannot reach the MIDI 2 Bridge desktop app. Is it running?'));
      };
      socket.onmessage = event => {
        if (current.closed) return;
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.type === 'pairing') {
          clearTimeout(current.timer); Object.assign(status, { state: 'pairing', code: message.code }); reject(unpaired(message.code));
        } else if (message.type === 'ready') {
          clearTimeout(current.timer);
          const saved = message.token ? chrome.storage.local.set({ token: message.token }) : Promise.resolve();
          saved.then(() => {
            if (current.closed) return;
            chrome.storage.session.remove('quit');
            Object.assign(status, { state: 'ready', code: null, error: null }); current.promise = Promise.resolve(); resolve();
          }, error => close(current, error));
        } else if (message.type === 'denied') {
          close(current, fail('NotAllowedError', message.message));
        } else receive(message).catch(error => console.error(error));
      };
    }).catch(error => close(current, error));
  });
  const promise = current.promise;
  promise.catch(() => {});
  return promise;
}
function close(current, error) {
  if (current.closed) return;
  current.closed = true; clearTimeout(current.timer); clearInterval(current.ping);
  try { current.socket?.close(); } catch {}
  current.reject(error);
  if (link !== current) return;
  link = null;
  const wasReady = status.state === 'ready';
  Object.assign(status, { state: 'disconnected', code: null, error: error.message });
  for (const pending of requests.values()) { clearTimeout(pending.timer); pending.reject(error); }
  requests.clear(); routes.clear();
  if (wasReady) for (const [page, clients] of pages) {
    clients.clear();
    try { page.postMessage({ event: 'offline', message: error.message }); } catch {}
  }
}
function reset() { if (link) close(link, fail('NetworkError', 'The desktop connection was restarted')); }
async function receive(message) {
  if (message.event) {
    const page = routes.get(message.client); if (!page) return;
    if (message.event === 'ports') {
      const grant = await grantFor(new URL(page.sender.url).origin); if (!grant) return;
      message = { ...message, inputs: message.inputs.filter(p => allows(grant, p.id)), outputs: message.outputs.filter(p => allows(grant, p.id)) };
    }
    try { page.postMessage(message); } catch {}
    return;
  }
  const pending = requests.get(message.id);
  if (!pending) return;
  clearTimeout(pending.timer); requests.delete(message.id);
  if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
}
async function call(message) {
  return (await dispatch(message)).response;
}
// Resolve after writing, so ordered commands can be pipelined without waiting
// for every acknowledgement to make a network round trip.
async function dispatch(message) {
  await open();
  if (requests.size >= 4096 || link.socket.bufferedAmount > 256 * 1024) throw fail('NetworkError', 'MIDI bridge send queue is full');
  const response = new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { requests.delete(id); reject(fail('NetworkError', 'Native MIDI request timed out')); }, 10000);
    requests.set(id, { resolve, reject, timer });
    try { link.socket.send(JSON.stringify({ ...message, id })); }
    catch { clearTimeout(timer); requests.delete(id); reject(fail('NetworkError', 'The desktop app connection was lost')); }
  });
  response.catch(() => {});
  return { response };
}
// Release native resources without opening a new connection just to do so.
function release(client) { routes.delete(client); if (status.state === 'ready') call({ op: 'disconnect', client }).catch(() => {}); }
async function grantFor(origin) { return (await chrome.storage.local.get('grants')).grants?.[origin]; }
const allows = (grant, id) => grant.devices === '*' || grant.devices.includes(id);
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'midi2-page' || !port.sender?.tab || port.sender.frameId !== 0) return;
  let origin;
  try { origin = new URL(port.sender.url).origin; } catch { port.disconnect(); return; }
  const clients = new Map();
  let disposed = false, queued = 0;
  pages.set(port, clients);
  let chain = Promise.resolve();
  function dispose() {
    if (disposed) return;
    disposed = true; pages.delete(port);
    for (const client of clients.values()) release(client);
  }
  // port.disconnect() does not raise onDisconnect on this side, so clean up explicitly.
  port.midi2Close = () => { dispose(); port.disconnect(); };
  port.onDisconnect.addListener(dispose);
  port.onMessage.addListener(message => {
    if (disposed || ++queued > 512) { port.midi2Close(); return; }
    chain = chain.then(async () => {
      let detached = false, createdClient = null;
      const report = error => {
        if (createdClient && clients.get(message.access) === createdClient) { release(createdClient); clients.delete(message.access); }
        const name = ['NetworkError', 'NotAllowedError'].includes(error.name) ? error.name : 'NotAllowedError';
        if (!disposed) port.postMessage({ id: message?.id, access: message?.access, error: { name, message: error.message } });
      };
      try {
        if (disposed) return;
        if (!message || !Number.isSafeInteger(message.id) || !['connect', 'open', 'close', 'send', 'clear', 'clock', 'ports', 'disconnect'].includes(message.op)) throw new Error('Invalid bridge request');
        const grant = await grantFor(origin);
        if (!grant) throw new Error('Enable MIDI on this site using the extension popup, then reload');
        if (message.op === 'connect') await ensure();
        let client = clients.get(message.access);
        if (message.op === 'connect') {
          if (typeof message.access !== 'string' || clients.size >= 16) throw new Error('Invalid or excessive MIDI access requests');
          if (client) throw new Error('Access already connected');
          client = crypto.randomUUID(); clients.set(message.access, client); routes.set(client, port);
          createdClient = client;
        }
        if (!client) throw fail('NetworkError', 'MIDI access is not connected');
        if (message.port && !allows(grant, message.port)) throw new Error('Device access denied');
        if (message.op === 'send' && JSON.stringify(message.words).length > 100) throw new Error('UMP message too large');
        const { response } = await dispatch({ op: message.op, client, origin, sysex: grant.sysex === true && message.sysex === true,
          port: message.port, words: message.words, at: message.at });
        const respond = async () => {
          const result = await response;
          if (disposed) { if (message.op === 'connect') release(client); return; }
          if (message.op === 'disconnect') { clients.delete(message.access); routes.delete(client); }
          const filtered = message.op === 'connect' || message.op === 'ports' ? { ...result,
            inputs: result.inputs.filter(p => allows(grant, p.id)), outputs: result.outputs.filter(p => allows(grant, p.id)) } : result;
          if (message.op === 'connect') {
            filtered.sysexEnabled = grant.sysex === true && message.sysex === true;
            filtered.receiveBufferMs = grant.receiveBufferMs ?? 0;
          }
          port.postMessage({ id: message.id, access: message.access, client, result: filtered });
        };
        if (message.op === 'send') {
          detached = true;
          respond().catch(report).finally(() => { queued--; });
        } else await respond(); // Connection and device lifecycle operations remain barriers.
      } catch (error) {
        report(error);
      } finally { if (!detached) queued--; }
    }).catch(() => {});
  });
});
const scriptId = origin => 'midi2-' + Array.from(new TextEncoder().encode(origin)).map(b => b.toString(16).padStart(2, '0')).join('');
function closePages(origin) { for (const page of [...pages.keys()]) if (new URL(page.sender.url).origin === origin) page.midi2Close(); }
async function register(origin) {
  const id = scriptId(origin);
  // Include the port: a pattern without one would patch navigator on every port of this host.
  const url = new URL(origin), match = `${url.protocol}//${url.hostname}:${url.port || (url.protocol === 'https:' ? 443 : 80)}/*`;
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id + '-main', id + '-relay'] });
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: existing.map(s => s.id) });
  await chrome.scripting.registerContentScripts([
    { id: id + '-main', matches: [match], js: ['codec.js', 'page.js'], world: 'MAIN', runAt: 'document_start', allFrames: false },
    { id: id + '-relay', matches: [match], js: ['content.js'], world: 'ISOLATED', runAt: 'document_start', allFrames: false }
  ]);
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.url !== chrome.runtime.getURL('popup.html')) return;
  (async () => {
    if (message.ui === 'enable') {
      const url = new URL(message.origin);
      if (!(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) throw new Error('Use HTTPS or localhost');
      const { grants = {} } = await chrome.storage.local.get('grants');
      const receiveBufferMs = message.receiveBufferMs ?? 0;
      if (!Number.isFinite(receiveBufferMs) || receiveBufferMs < 0 || receiveBufferMs > 100) throw new Error('Input timing buffer must be between 0 and 100 ms');
      if (message.devices !== '*' && (!Array.isArray(message.devices) || message.devices.length > 1024 || message.devices.some(id => typeof id !== 'string' || id.length > 1024))) throw new Error('Invalid device selection');
      grants[url.origin] = { sysex: message.sysex === true, devices: message.devices, receiveBufferMs };
      await register(url.origin);
      await chrome.storage.local.set({ grants });
      closePages(url.origin);
      return true;
    }
    if (message.ui === 'devices') {
      const client = crypto.randomUUID();
      try { return await call({ op: 'connect', client, origin: 'https://midi2-bridge.invalid', sysex: false }); }
      finally { release(client); }
    }
    if (message.ui === 'disable') {
      const { grants = {} } = await chrome.storage.local.get('grants'); delete grants[message.origin];
      await chrome.storage.local.set({ grants });
      // Stop live sessions immediately; new requests also check storage.
      closePages(message.origin);
      const id = scriptId(message.origin);
      await chrome.scripting.unregisterContentScripts({ ids: [id + '-main', id + '-relay'] }); return true;
    }
    if (message.ui === 'link') { ensure(message.start === true).catch(() => {}); return true; }
    if (message.ui === 'port') {
      if (!Number.isInteger(message.port) || message.port < 1024 || message.port > 65535) throw new Error('Choose a port from 1024 to 65535');
      const { port = DEFAULT_PORT } = await chrome.storage.local.get('port');
      if (port !== message.port) { reset(); await chrome.storage.local.set({ port: message.port, token: null }); }
      return true;
    }
    if (message.ui === 'connection') {
      let url;
      try { url = new URL(message.address); } catch { throw new Error('Paste a bridge address such as ws://192.168.1.20:38620'); }
      const port = Number(url.port || (url.protocol === 'http:' ? 80 : 0));
      // Match the literal IPv4 addresses advertised by the desktop app. No DNS rebinding.
      const ipv4 = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(url.hostname) && url.hostname.split('.').every(part => Number(part) <= 255);
      if (!['ws:', 'http:'].includes(url.protocol) || (!ipv4 && url.hostname !== 'localhost') || url.username || url.password || url.hash || !['', '/'].includes(url.pathname) || (url.search && url.search !== '?midi2bridge=1') || !Number.isInteger(port) || port < 1024 || port > 65535) {
        throw new Error('Use the IPv4 bridge or setup address shown in the desktop app, including its port (1024–65535)');
      }
      const { host = '127.0.0.1', port: previousPort = DEFAULT_PORT } = await chrome.storage.local.get(['host', 'port']);
      if (host !== url.hostname || previousPort !== port) {
        reset();
        await chrome.storage.local.set({ host: url.hostname, port, token: null });
        await chrome.storage.session.remove('quit');
      }
      return true;
    }
    if (message.ui === 'status') {
      const { grants = {}, port = DEFAULT_PORT, host = '127.0.0.1', token } = await chrome.storage.local.get(['grants', 'port', 'host', 'token']);
      return { ...status, port, host, address: `ws://${host}:${port}`, paired: !!token, grants };
    }
    throw new Error('Unknown action');
  })().then(result => reply({ result }), error => reply({ error: error.message }));
  return true;
});
