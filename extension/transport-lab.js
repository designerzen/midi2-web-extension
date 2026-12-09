'use strict';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const summary = (values, sent, reordered = 0) => {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = fraction => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)] : null;
  return { sent, received: values.length, lost: sent - values.length, reordered,
    medianMs: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99),
    jitterMs: values.length > 1 ? values.slice(1).reduce((total, value, index) => total + Math.abs(value - values[index]), 0) / (values.length - 1) : 0,
    lateOver10Ms: values.filter(value => value > 10).length };
};

class TransportLabClient {
  constructor(notify = () => {}) { this.notify = notify; this.pending = new Map(); this.signals = new Map(); this.nextId = 0; this.mode = 'WebSocket'; }
  signal(type, timeout = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.signals.delete(type); reject(new Error(`${type} timed out`)); }, timeout);
      this.signals.set(type, { resolve: message => { clearTimeout(timer); resolve(message); }, reject: error => { clearTimeout(timer); reject(error); } });
    });
  }
  receive(data) {
    const message = JSON.parse(data);
    if (message.type === 'pairing') this.notify(`Pairing code ${message.code}. Approve this code in the host terminal.`);
    if (message.type === 'denied' || message.type === 'rtc-error') {
      const error = new Error(message.message);
      for (const signal of this.signals.values()) signal.reject(error); this.signals.clear();
    }
    const signal = this.signals.get(message.type);
    if (signal) { this.signals.delete(message.type); signal.resolve(message); }
    const pending = this.pending.get(message.id);
    if (pending) { this.pending.delete(message.id); clearTimeout(pending.timer); message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result); }
    if (message.event === 'ump') this.onUMP?.(message);
  }
  async connect(address, token) {
    if (this.socket) this.close();
    const url = new URL(address);
    if (url.protocol !== 'ws:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Use a ws:// bridge address');
    this.address = url.origin; this.mode = 'WebSocket';
    const socket = this.socket = new WebSocket(this.address);
    socket.onmessage = event => this.receive(event.data);
    socket.onclose = () => { if (this.socket === socket) this.close(); };
    const ready = this.signal('ready', 120000);
    ready.catch(() => {});
    socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', protocol: 1, token }));
    socket.onerror = () => { this.rejectAll(new Error('Cannot reach the bridge address')); };
    const reply = await ready;
    this.supportsRTC = reply.experimentalRTC; this.transport = socket;
    this.client = crypto.randomUUID();
    this.ports = await this.rpc('connect', { origin: 'https://midi2-transport-lab.invalid', sysex: false });
    this.notify('Connected using WebSocket');
    return reply.token;
  }
  rejectAll(error) {
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); } this.pending.clear();
    for (const item of this.signals.values()) item.reject(error); this.signals.clear();
  }
  close() {
    const socket = this.socket; this.socket = null;
    this.peer?.close(); this.peer = null; socket?.close(); this.transport = null;
    this.rejectAll(new Error('Disconnected')); this.notify('Disconnected');
  }
  rpc(op, extra = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('MIDI request timed out')); }, 5000);
      this.pending.set(id, { resolve, reject, timer });
      try { this.transport.send(JSON.stringify({ id, op, client: this.client, ...extra })); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  async upgrade() {
    if (!this.supportsRTC) throw new Error('This host uses WebSocket. Start the development transport lab host to try WebRTC.');
    if (this.pending.size || this.mode !== 'WebSocket') throw new Error('Finish pending commands and connect with WebSocket before changing transport');
    const peer = this.peer = new RTCPeerConnection({ iceServers: [] });
    const midi = peer.createDataChannel('midi', { ordered: true });
    // werift 0.29.3 tests maxRetransmits with a truthiness check, so zero
    // retransmits is not honoured on its send path. Use a finite lifetime.
    this.expression = peer.createDataChannel('expression-probe', { ordered: false, maxPacketLifeTime: 5 });
    midi.onmessage = event => this.receive(event.data);
    const opened = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebRTC channel timed out')), 15000);
      midi.onopen = () => { clearTimeout(timer); resolve(); };
      midi.onerror = () => { clearTimeout(timer); reject(new Error('WebRTC channel failed')); };
    });
    opened.catch(() => {});
    try {
      await peer.setLocalDescription(await peer.createOffer());
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ICE gathering timed out')), 10000);
        const check = () => { if (peer.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); } };
        peer.onicegatheringstatechange = check; check();
      });
      const answer = this.signal('rtc-answer');
      this.socket.send(JSON.stringify({ type: 'rtc-offer', sdp: peer.localDescription.sdp }));
      await peer.setRemoteDescription({ type: 'answer', sdp: (await answer).sdp });
      await opened;
      const activated = this.signal('rtc-active'); this.socket.send(JSON.stringify({ type: 'rtc-activate' })); await activated;
      this.transport = midi; this.mode = 'WebRTC reliable';
      peer.onconnectionstatechange = () => { if (['failed', 'closed'].includes(peer.connectionState) && this.transport === midi) this.close(); };
      this.notify('Connected using WebRTC reliable ordered MIDI');
    } catch (error) { peer.close(); this.notify(`WebSocket fallback: ${error.message}`); throw error; }
  }
  async loopback() {
    const input = this.ports.inputs[0]?.id, output = this.ports.outputs[0]?.id;
    if (!input || !output) throw new Error('Mock loopback ports unavailable');
    await this.rpc('open', { port: input }); await this.rpc('open', { port: output });
    const words = [0x40b04a00, 0x12345678];
    const received = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('MIDI loopback timed out')), 5000);
      this.onUMP = event => { clearTimeout(timer); resolve(event.words); };
    });
    received.catch(() => {});
    await this.rpc('send', { port: output, words });
    const result = await received; this.onUMP = null;
    if (JSON.stringify(result) !== JSON.stringify(words)) throw new Error('MIDI loopback data mismatch');
    return true;
  }
  async measure({ count = 150, intervalMs = 4, unreliable = false } = {}) {
    if (!Number.isInteger(count) || count < 1 || count > 2000 || intervalMs < 0 || intervalMs > 1000) throw new Error('Invalid measurement options');
    const samples = [], completions = []; let reordered = 0, lastSequence = -1;
    const outstanding = new Map();
    if (unreliable) {
      if (this.expression?.readyState !== 'open') throw new Error('WebRTC expression probe channel is not open');
      this.expression.onmessage = event => {
        const sequence = Number(event.data), item = outstanding.get(sequence); if (!item) return;
        outstanding.delete(sequence); clearTimeout(item.timer);
        if (sequence < lastSequence) reordered++; lastSequence = Math.max(sequence, lastSequence);
        samples.push(performance.now() - item.sent); item.resolve();
      };
    }
    for (let sequence = 0; sequence < count; sequence++) {
      const sent = performance.now();
      if (unreliable) {
        completions.push(new Promise(resolve => {
          const timer = setTimeout(() => { outstanding.delete(sequence); resolve(); }, 2000);
          outstanding.set(sequence, { sent, timer, resolve }); this.expression.send(String(sequence));
        }));
      } else completions.push(this.rpc('clock').then(() => { samples.push(performance.now() - sent); }, () => {}));
      await sleep(intervalMs);
    }
    await Promise.all(completions);
    let candidateProtocol = null;
    if (this.peer && this.mode === 'WebRTC reliable') {
      const stats = await this.peer.getStats();
      for (const item of stats.values()) if (item.type === 'candidate-pair' && item.state === 'succeeded' && item.nominated) candidateProtocol = stats.get(item.localCandidateId)?.protocol;
    }
    return { transport: unreliable ? 'WebRTC probes (5 ms lifetime)' : this.mode, candidateProtocol, intervalMs, ...summary(samples, count, reordered) };
  }
}
globalThis.TransportLabClient = TransportLabClient;

const find = id => document.getElementById(id), results = [];
const lab = globalThis.lab = new TransportLabClient(text => { find('status').textContent = text; });
const attempt = task => async () => { try { find('message').textContent = ''; await task(); } catch (error) { find('message').textContent = error.message; } };
find('connect').onclick = attempt(async () => {
  const address = find('address').value.trim(), { labTokens = {} } = await chrome.storage.local.get('labTokens');
  const key = new URL(address).origin, token = await lab.connect(address, labTokens[key]);
  if (token) { labTokens[key] = token; await chrome.storage.local.set({ labTokens }); }
  find('rtc').disabled = !lab.supportsRTC; find('measure').disabled = false;
});
find('rtc').onclick = attempt(async () => { await lab.upgrade(); find('expression').disabled = false; find('rtc').disabled = true; });
find('disconnect').onclick = () => { lab.close(); find('measure').disabled = find('rtc').disabled = find('expression').disabled = true; };
for (const [id, unreliable] of [['measure', false], ['expression', true]]) find(id).onclick = attempt(async () => {
  find('measure').disabled = find('expression').disabled = true;
  try { await lab.loopback(); results.push(await lab.measure({ unreliable })); find('results').textContent = JSON.stringify(results, null, 2); }
  finally { find('measure').disabled = !lab.transport; find('expression').disabled = lab.expression?.readyState !== 'open'; }
});
find('download').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ created: new Date().toISOString(), userAgent: navigator.userAgent, results }, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = 'midi-transport-results.json'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
};
window.addEventListener('pagehide', () => lab.close());
