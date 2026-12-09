(() => {
  'use strict';
  if (navigator.requestMIDI2Access) return;
  const codec = globalThis.__midi2Codec;
  delete globalThis.__midi2Codec;
  const pending = new Map(), accesses = new Map();
  let nextId = 0, ready = false;
  const nativeRequest = navigator.requestMIDIAccess?.bind(navigator);
  function rpc(access, op, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      // Connecting may include starting the desktop app.
      const timer = setTimeout(() => { pending.delete(id); reject(new DOMException('MIDI bridge timed out', 'NetworkError')); }, op === 'connect' ? 20000 : 12000);
      pending.set(id, { resolve, reject, timer });
      window.postMessage({ channel: 'midi2-page', id, access, op, ...params }, location.origin);
    });
  }
  function fire(target, type, values = {}) {
    const event = new Event(type);
    for (const [key, value] of Object.entries(values)) Object.defineProperty(event, key, { value });
    target.dispatchEvent(event);
  }
  class BridgePort extends EventTarget {
    constructor(access, descriptor) {
      super(); this.access = access; this.id = descriptor.id; this.name = descriptor.name;
      this.manufacturer = descriptor.manufacturer; this.version = descriptor.protocol === 2 ? '2.0' : '1.0';
      this.type = descriptor.type; this.state = 'connected'; this.connection = 'closed';
      this.decode = codec.decoder(); this.onstatechange = null;
      this.addEventListener('statechange', e => this.onstatechange?.(e));
      super.addEventListener('umpmessage', e => this.onumpmessage?.(e));
      super.addEventListener('midimessage', e => this._onmidimessage?.(e));
    }
    set onmidimessage(fn) { this._onmidimessage = fn; if (fn) this.open().catch(error => fire(this.access, 'error', { error })); }
    get onmidimessage() { return this._onmidimessage || null; }
    set onumpmessage(fn) { this._onumpmessage = fn; if (fn) this.open().catch(error => fire(this.access, 'error', { error })); }
    get onumpmessage() { return this._onumpmessage || null; }
    addEventListener(type, fn, options) {
      super.addEventListener(type, fn, options);
      if (this.access && ['midimessage', 'umpmessage'].includes(type)) this.open().catch(error => fire(this.access, 'error', { error }));
    }
    async open() {
      if (this.state !== 'connected') throw new DOMException('MIDI port disconnected', 'InvalidStateError');
      if (this.connection === 'open') return this;
      if (this.opening) return this.opening;
      this.opening = rpc(this.access.id, 'open', { port: this.id }).then(() => {
        this.connection = 'open'; this.changed(); return this;
      }).finally(() => { this.opening = null; });
      return this.opening;
    }
    async close() {
      this.generation = (this.generation || 0) + 1;
      if (this.opening) await this.opening;
      if (this.connection === 'open') await rpc(this.access.id, 'close', { port: this.id });
      this.connection = 'closed'; this.decode = codec.decoder(); this.changed(); return this;
    }
    changed() { fire(this, 'statechange', { port: this }); fire(this.access, 'statechange', { port: this }); }
    send(data, timestamp = 0) {
      if (this.type !== 'output' || this.state !== 'connected') throw new DOMException('Output disconnected', 'InvalidStateError');
      if (!Number.isFinite(timestamp) || timestamp < 0) throw new TypeError('Invalid timestamp');
      const packets = codec.encode(data, this.access.sysexEnabled);
      this.transmit(packets, timestamp);
    }
    sendUMP(data, timestamp = 0) {
      const words = codec.validate(Array.from(data));
      if ([3, 5].includes(words[0] >>> 28) && !this.access.sysexEnabled) throw new DOMException('System Exclusive access denied', 'InvalidAccessError');
      if (this.type !== 'output' || this.state !== 'connected') throw new DOMException('Output disconnected', 'InvalidStateError');
      if (!Number.isFinite(timestamp) || timestamp < 0) throw new TypeError('Invalid timestamp');
      return this.transmit([words], timestamp);
    }
    transmit(packets, timestamp) {
      const generation = this.generation || 0;
      const at = timestamp ? timestamp + this.access.offset : undefined;
      // A multi-packet message (SysEx) must finish before anything queued after it starts.
      const action = Promise.all([this.open(), this.tail]).then(async () => {
        const acknowledgements = [];
        for (const words of packets) {
          if (generation !== (this.generation || 0)) break;
          acknowledgements.push(rpc(this.access.id, 'send', { port: this.id, words, at }));
          // Bound large SysEx transfers without paying one round trip per packet.
          if (acknowledgements.length === 64) { await Promise.all(acknowledgements); acknowledgements.length = 0; }
        }
        await Promise.all(acknowledgements);
      });
      if (packets.length > 1) {
        const tail = this.tail = action.catch(() => {}).then(() => { if (this.tail === tail) this.tail = null; });
      }
      action.catch(error => fire(this.access, 'error', { error }));
      return action;
    }
    clear() { this.generation = (this.generation || 0) + 1; rpc(this.access.id, 'clear', { port: this.id }).catch(error => fire(this.access, 'error', { error })); }
    receive(message, playbackTime, timestamp) {
      if (this.connection !== 'open') return;
      fire(this, 'umpmessage', { data: new Uint32Array(message.words), receivedTime: timestamp, playbackTime, nativeTimestamp: message.nativeTimestamp });
      if (this.access.raw) return;
      const bytes = this.decode(message.words);
      if (bytes) {
        // A banked program change expands into three complete MIDI events.
        const packets = bytes.length === 8 ? [bytes.slice(0, 3), bytes.slice(3, 6), bytes.slice(6)] : [bytes];
        for (const data of packets) fire(this, 'midimessage', { data: new Uint8Array(data), receivedTime: timestamp, timeStamp: timestamp });
      }
    }
  }
  class BridgeAccess extends EventTarget {
    constructor(id, raw) {
      super(); this.id = id; this.raw = raw; this.inputs = new Map(); this.outputs = new Map(); this.known = new Map();
      this.inputTimers = new Set(); this.nextInputTime = 0; this.closed = false;
      this.metrics = { receivedMessages: 0, lateMessages: 0, maxLatenessMs: 0 };
      this.onstatechange = null; this.addEventListener('statechange', e => this.onstatechange?.(e));
    }
    get timing() { return { ...this.metrics, receiveBufferMs: this.receiveBufferMs, roundTripMs: this.roundTripMs, clockOffsetMs: this.offset }; }
    incoming(port, message) {
      if (port.connection !== 'open') return;
      const captureTime = message.hostTime - this.offset;
      const target = captureTime + this.receiveBufferMs;
      const due = Math.max(target, this.nextInputTime);
      this.nextInputTime = due;
      const lateness = Math.max(0, performance.now() - target);
      this.metrics.receivedMessages++;
      if (lateness > 1) this.metrics.lateMessages++;
      this.metrics.maxLatenessMs = Math.max(this.metrics.maxLatenessMs, lateness);
      if (!this.receiveBufferMs || due <= performance.now()) { port.receive(message, due, captureTime); return; }
      if (this.inputTimers.size >= 4096) {
        this.close().catch(() => {});
        fire(this, 'error', { error: new DOMException('MIDI receive buffer is full', 'NetworkError') }); return;
      }
      const generation = port.generation || 0;
      const timer = setTimeout(() => {
        this.inputTimers.delete(timer);
        if (generation === (port.generation || 0)) port.receive(message, due, captureTime);
      }, due - performance.now());
      this.inputTimers.add(timer);
    }
    async calibrate() {
      let bestRoundTrip = Infinity, offset = this.offset;
      for (let sample = 0; sample < 3; sample++) {
        if (this.closed) return;
        const sent = performance.now(), clock = await rpc(this.id, 'clock'), received = performance.now();
        if (received - sent < bestRoundTrip) { bestRoundTrip = received - sent; offset = clock.result - (sent + received) / 2; }
      }
      if (!this.closed) { this.roundTripMs = bestRoundTrip; this.offset = offset; }
    }
    refreshClock() {
      this.clockTimer = setTimeout(async () => {
        if (this.closed) return;
        try { await this.calibrate(); }
        catch (error) { if (!this.closed) fire(this, 'error', { error }); }
        if (!this.closed) this.refreshClock();
      }, 10000);
    }
    update(snapshot) {
      const ids = new Set([...snapshot.inputs, ...snapshot.outputs].map(p => p.id));
      for (const [id, port] of this.known) if (!ids.has(id) && port.state !== 'disconnected') {
        port.generation = (port.generation || 0) + 1;
        port.state = 'disconnected'; port.connection = port.connection === 'open' ? 'pending' : 'closed';
        this[port.type === 'input' ? 'inputs' : 'outputs'].delete(id); port.changed();
      }
      for (const descriptor of [...snapshot.inputs, ...snapshot.outputs]) {
        let port = this.known.get(descriptor.id), reconnect = false;
        if (!port) { port = new BridgePort(this, descriptor); this.known.set(port.id, port); reconnect = true; }
        else if (port.state === 'disconnected') { port.state = 'connected'; reconnect = true; }
        this[port.type === 'input' ? 'inputs' : 'outputs'].set(port.id, port);
        if (reconnect) {
          if (port.connection === 'pending') { port.connection = 'closed'; port.open().catch(error => fire(this, 'error', { error })); }
          port.changed();
        }
      }
    }
    async close() { accesses.delete(this.id); this.offline(); await rpc(this.id, 'disconnect'); }
    offline() {
      this.closed = true; clearTimeout(this.clockTimer);
      for (const timer of this.inputTimers) clearTimeout(timer);
      this.inputTimers.clear();
      for (const port of this.known.values()) { port.state = 'disconnected'; port.connection = 'closed'; port.changed(); }
      this.inputs.clear(); this.outputs.clear();
    }
  }
  window.addEventListener('message', event => {
    const message = event.data;
    if (event.source !== window || event.origin !== location.origin || message?.channel !== 'midi2-extension') return;
    if (message.ready) { ready = true; return; }
    if (message.id) {
      const request = pending.get(message.id); if (!request) return;
      clearTimeout(request.timer); pending.delete(message.id);
      if (message.error) request.reject(new DOMException(message.error.message, message.error.name || 'NotAllowedError'));
      else request.resolve(message);
      return;
    }
    if (message.event === 'offline') {
      for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new DOMException(message.message, 'NetworkError')); }
      pending.clear();
      const lost = [...accesses.values()]; accesses.clear();
      for (const access of lost) { access.offline(); fire(access, 'error', { error: new DOMException(message.message, 'NetworkError') }); }
      return;
    }
    for (const access of accesses.values()) if (access.client === message.client) {
      if (message.event === 'ump') { const port = access.inputs.get(message.port); if (port) access.incoming(port, message); }
      if (message.event === 'ports') access.update(message);
      if (message.event === 'error') fire(access, 'error', { error: new Error(message.message) });
    }
  });
  async function request(raw, options = {}) {
    if (!Number.isFinite(options.receiveBufferMs ?? 0) || (options.receiveBufferMs ?? 0) < 0 || (options.receiveBufferMs ?? 0) > 100) throw new RangeError('Receive buffer must be between 0 and 100 ms');
    if (!window.isSecureContext) throw new DOMException('HTTPS or localhost is required', 'SecurityError');
    if (document.permissionsPolicy?.allowsFeature && !document.permissionsPolicy.allowsFeature('midi')) throw new DOMException('MIDI is blocked by Permissions Policy', 'SecurityError');
    const until = performance.now() + 3000;
    while (!ready && performance.now() < until) {
      window.postMessage({ channel: 'midi2-page', probe: true }, location.origin);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (!ready) throw new DOMException('MIDI extension is unavailable', 'NetworkError');
    const id = crypto.randomUUID();
    // The caller gets nothing to close if setup fails, so release the connection here.
    try { return await establish(id, raw, options); }
    catch (error) { rpc(id, 'disconnect').catch(() => {}); throw error; }
  }
  async function establish(id, raw, options) {
    const start = performance.now();
    const response = await rpc(id, 'connect', { sysex: options.sysex === true });
    const access = new BridgeAccess(id, raw);
    access.client = response.client; access.offset = response.result.hostTime - (start + performance.now()) / 2;
    access.receiveBufferMs = options.receiveBufferMs ?? response.result.receiveBufferMs ?? 0;
    await access.calibrate();
    access.sysexEnabled = response.result.sysexEnabled; access.capabilities = response.result.capabilities;
    accesses.set(id, access); access.update(response.result); access.refreshClock(); return access;
  }
  Object.defineProperty(navigator, 'requestMIDI2Access', { configurable: true, value: options => request(true, options) });
  Object.defineProperty(navigator, 'requestMIDIAccess', { configurable: true, value: options => request(false, options) });
  // Explicit opt-out for sites that need their original browser implementation.
  if (nativeRequest) Object.defineProperty(navigator, 'requestNativeMIDIAccess', { configurable: true, value: nativeRequest });
})();
