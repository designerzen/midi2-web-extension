// Browser-native ES module. Groups and channels are zero-based throughout.
const MAX32 = 0xffffffff;
const sizes = [1, 1, 1, 2, 2, 4, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4];
function integer(value, max, name = 'value', min = 0) {
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`Invalid ${name}`);
  return value;
}
function range(value, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) throw new RangeError('Value out of range');
  return value;
}
export function validateUMP(data) {
  const words = Array.from(data);
  if (!words.length || words.length !== sizes[words[0] >>> 28]) throw new TypeError('Invalid UMP size');
  words.forEach(w => integer(w, MAX32, 'UMP word'));
  return words;
}
// MIDI min-center-max scaling: zero-extend below center; repeat the lower
// source bits above center. Downscaling discards least significant bits.
export function scaleValue(value, fromBits, toBits) {
  integer(fromBits, 32, 'source bits', 2); integer(toBits, 32, 'destination bits', 2);
  integer(value, 2 ** fromBits - 1);
  if (toBits <= fromBits) return Math.floor(value / 2 ** (fromBits - toBits));
  let result = BigInt(value) << BigInt(toBits - fromBits);
  if (value > 2 ** (fromBits - 1)) {
    const lower = BigInt(value & (2 ** (fromBits - 1) - 1));
    for (let shift = toBits - fromBits - (fromBits - 1); shift > -(fromBits - 1); shift -= fromBits - 1) {
      result |= shift >= 0 ? lower << BigInt(shift) : lower >> BigInt(-shift);
    }
  }
  return Number(result);
}
export const toUint16 = value => Math.round(range(value, 0, 1) * 65535);
export const toUint32 = value => Math.round(range(value, 0, 1) * MAX32);
export const normalize = (value, bits = 32) => integer(value, 2 ** integer(bits, 32, 'bits', 1) - 1) / (2 ** bits - 1);
export function toPitch32(value) {
  range(value, -1, 1);
  return Math.round(0x80000000 + value * (value < 0 ? 0x80000000 : 0x7fffffff));
}
export function normalizePitch(value, bits = 32) {
  integer(bits, 32, 'bits', 2); integer(value, 2 ** bits - 1);
  const middle = 2 ** (bits - 1);
  return (value - middle) / (value < middle ? middle : middle - 1);
}
function packet(status, a, b, value, options = {}) {
  const group = integer(options.group ?? 0, 15, 'group'), channel = integer(options.channel ?? 0, 15, 'channel');
  return [((0x40000000 | group << 24 | status << 20 | channel << 16 | a << 8 | b)) >>> 0, value >>> 0];
}
function value32(value, options) { return options.value32 === undefined ? toUint32(value) : integer(options.value32, MAX32); }
function notePacket(status, note, options = {}) {
  const velocity = options.velocity16 === undefined ? toUint16(options.velocity ?? (status === 9 ? 0.5 : 0)) : integer(options.velocity16, 65535);
  return packet(status, integer(note, 127, 'note'), integer(options.attributeType ?? 0, 255), velocity * 65536 + integer(options.attribute ?? 0, 65535), options);
}
function controllerPacket(status, index, value, options = {}) {
  integer(index, 16383, 'controller');
  const data = options.relative ? integer(options.delta ?? value, 0x7fffffff, 'delta', -0x80000000) >>> 0 : value32(value, options);
  return packet(status + (options.relative ? 2 : 0), index >> 7, index & 127, data, options);
}
export const packets = Object.freeze({
  noteOn: (note, options) => notePacket(9, note, options),
  noteOff: (note, options) => notePacket(8, note, options),
  polyPressure: (note, value, options = {}) => packet(10, integer(note, 127), 0, value32(value, options), options),
  controlChange: (index, value, options = {}) => packet(11, integer(index, 127), 0, value32(value, options), options),
  programChange(program, options = {}) {
    integer(program, 127, 'program');
    const bank = options.bank === undefined ? 0 : integer(options.bank, 16383, 'bank');
    return packet(12, 0, options.bank === undefined ? 0 : 1, program * 0x1000000 + (bank >> 7) * 256 + (bank & 127), options);
  },
  channelPressure: (value, options = {}) => packet(13, 0, 0, value32(value, options), options),
  pitchBend: (value, options = {}) => packet(14, 0, 0, options.value32 === undefined ? toPitch32(value) : integer(options.value32, MAX32), options),
  perNotePitchBend: (note, value, options = {}) => packet(6, integer(note, 127), 0, options.value32 === undefined ? toPitch32(value) : integer(options.value32, MAX32), options),
  perNoteController: (note, index, value, options = {}) => packet(options.registered === false ? 1 : 0, integer(note, 127), integer(index, 255), value32(value, options), options),
  registeredController: (index, value, options) => controllerPacket(2, index, value, options),
  assignableController: (index, value, options) => controllerPacket(3, index, value, options),
  perNoteManagement: (note, options = {}) => packet(15, integer(note, 127), (options.detach ? 2 : 0) | (options.reset ? 1 : 0), 0, options),
  sysex(data, options = {}) {
    const bytes = Array.from(data), group = integer(options.group ?? 0, 15, 'group');
    bytes.forEach(b => integer(b, 127, 'SysEx7 byte'));
    const result = [];
    for (let i = 0; i < bytes.length || i === 0; i += 6) {
      const chunk = bytes.slice(i, i + 6), end = i + 6 >= bytes.length;
      const status = i === 0 ? (end ? 0 : 1) : (end ? 3 : 2);
      const b = [...chunk, ...Array(6 - chunk.length).fill(0)];
      result.push([((0x30000000 | group << 24 | status << 20 | chunk.length << 16 | b[0] << 8 | b[1])) >>> 0, ((b[2] << 24 | b[3] << 16 | b[4] << 8 | b[5])) >>> 0]);
    }
    return result;
  }
});

/** Parse one packet, without state. SysEx7 packets are fragments here. */
export function parseUMP(data, context = {}) {
  const words = validateUMP(data), first = words[0], mt = first >>> 28;
  const group = first >>> 24 & 15, status = first >>> 20 & 15, channel = first >>> 16 & 15;
  const a = first >>> 8 & 127, b = first & 127, value = words[1];
  const e = { ...context, type: 'unknown', words, messageType: mt, group: [0, 15].includes(mt) ? undefined : group, protocol: mt === 2 ? 1 : mt === 4 ? 2 : undefined };
  if (mt === 1) {
    const systemStatus = first >>> 16 & 255;
    const count = ({ 0xf1: 1, 0xf2: 2, 0xf3: 1, 0xf6: 0, 0xf8: 0, 0xfa: 0, 0xfb: 0, 0xfc: 0, 0xfe: 0, 0xff: 0 })[systemStatus];
    return count === undefined ? e : { ...e, type: 'system', protocol: 1, status: systemStatus, data: new Uint8Array([a, b].slice(0, count)) };
  }
  if (mt === 3) {
    const part = first >>> 20 & 15, count = first >>> 16 & 15;
    const bytes = [first >>> 8 & 255, first & 255, value >>> 24, value >>> 16 & 255, value >>> 8 & 255, value & 255].slice(0, count);
    if (part > 3 || count > 6 || bytes.some(v => v > 127) || ((part === 1 || part === 2) && count !== 6)) throw new TypeError('Invalid SysEx7 fragment');
    return { ...e, type: 'sysex', protocol: 1, part, data: new Uint8Array(bytes) };
  }
  if (mt === 13) {
    const form = first >>> 22 & 3, addrs = first >>> 20 & 3, statusBank = first >>> 8 & 255, flexStatus = first & 255;
    const base = { ...e, type: 'flexdata', protocol: 2, form, address: addrs === 1 ? 'group' : 'channel', ...(addrs === 0 ? { channel } : {}), statusBank, status: flexStatus };
    const w1 = words[1], w2 = words[2], w3 = words[3];
    if (statusBank === 0) {
      if (flexStatus === 0 && w1 > 0) return { ...base, flexKind: 'tempo', tenNsPerQuarter: w1, bpm: Math.round((6_000_000_000 / w1) * 100) / 100 };
      if (flexStatus === 1) return { ...base, flexKind: 'timesignature', numerator: w1 >>> 24 & 255, denominator: 2 ** (w1 >>> 16 & 255), num32ndNotes: w1 >>> 8 & 255 };
      if (flexStatus === 2) return { ...base, flexKind: 'metronome', clocksPerPrimary: w1 >>> 24 & 255, barAccent1: w1 >>> 16 & 255, subdiv1: w2 >>> 24 & 255 };
      if (flexStatus === 5) {
        const sf = (w1 >>> 28) >= 8 ? (w1 >>> 28) - 16 : (w1 >>> 28), tonic = w1 >>> 24 & 15;
        return { ...base, flexKind: 'keysignature', sharpsFlats: sf, tonic };
      }
      if (flexStatus === 6) {
        const letters = ['', 'A', 'B', 'C', 'D', 'E', 'F', 'G'];
        const sf = (w1 >>> 28) >= 8 ? (w1 >>> 28) - 16 : (w1 >>> 28), tonic = w1 >>> 24 & 15, chordType = w1 >>> 16 & 255;
        const acc = sf > 0 ? '#'.repeat(sf) : sf < 0 ? 'b'.repeat(-sf) : '';
        return { ...base, flexKind: 'chordname', tonic, sharpsFlats: sf, chordType, chord: `${letters[tonic] || ''}${acc}` };
      }
    }
    if (statusBank === 1 || statusBank === 2) {
      const rawBytes = [w1 >>> 24, w1 >>> 16 & 255, w1 >>> 8 & 255, w1 & 255, w2 >>> 24, w2 >>> 16 & 255, w2 >>> 8 & 255, w2 & 255, w3 >>> 24, w3 >>> 16 & 255, w3 >>> 8 & 255, w3 & 255];
      let end = rawBytes.length;
      while (end > 0 && rawBytes[end - 1] === 0) end--;
      const text = new TextDecoder().decode(new Uint8Array(rawBytes.slice(0, end)));
      return { ...base, flexKind: 'text', text };
    }
    return base;
  }
  if (mt !== 2 && mt !== 4) return e;
  e.channel = channel;
  if (status === 8 || status === 9) {
    const velocity = mt === 2 ? b : value >>> 16;
    return { ...e, type: status === 8 || (mt === 2 && velocity === 0) ? 'noteoff' : 'noteon', note: a,
      velocity, velocity16: mt === 2 ? scaleValue(b, 7, 16) : velocity,
      velocityNormalized: normalize(velocity, mt === 2 ? 7 : 16), attributeType: mt === 4 ? first & 255 : 0, attribute: mt === 4 ? value & 65535 : 0 };
  }
  if (status === 12) return { ...e, type: 'programchange', program: mt === 2 ? a : value >>> 24 & 127,
    bank: mt === 4 && (first & 1) ? (value >>> 8 & 127) * 128 + (value & 127) : undefined };
  if (mt === 4 && status === 15) return { ...e, type: 'pernotemanagement', note: a, detach: !!(first & 2), reset: !!(first & 1) };
  const types = { 0: 'pernotecontroller', 1: 'pernotecontroller', 2: 'registeredcontroller', 3: 'assignablecontroller', 4: 'registeredcontroller', 5: 'assignablecontroller', 6: 'pernotepitchbend', 10: 'polypressure', 11: 'controlchange', 13: 'channelpressure', 14: 'pitchbend' };
  if (!types[status] || (mt === 2 && status < 8)) return e;
  e.type = types[status];
  const pitch = status === 6 || status === 14;
  const raw = mt === 4 ? value : pitch ? b * 128 + a : status === 13 ? a : b;
  const bits = mt === 4 ? 32 : pitch ? 14 : 7;
  e.value = raw; e.value32 = scaleValue(raw, bits, 32);
  e.valueNormalized = pitch ? normalizePitch(raw, bits) : normalize(raw, bits);
  if ([0, 1, 6, 10].includes(status)) e.note = a;
  if ([0, 1, 11].includes(status)) e.index = status === 11 ? a : first & 255;
  if ([0, 1].includes(status)) e.registered = status === 0;
  if ([2, 3, 4, 5].includes(status)) {
    e.index = a * 128 + b; e.bank = a; e.controller = b; e.relative = status === 4 || status === 5;
    if (e.relative) { e.delta = value | 0; e.valueNormalized = e.delta / (e.delta < 0 ? 0x80000000 : 0x7fffffff); }
  }
  return e;
}

export function isMIDI2Available(nav = globalThis.navigator) { return typeof nav?.requestMIDI2Access === 'function'; }
export async function connectMIDI2(options = {}) {
  const nav = options.navigator ?? globalThis.navigator;
  if (!isMIDI2Available(nav)) throw new DOMException('MIDI 2.0 extension is unavailable', 'NotSupportedError');
  const client = new MIDI2Client(nav, options);
  await client.start();
  return client;
}
class MIDI2Client {
  constructor(nav, options) {
    this.nav = nav; this.options = options; this.access = null; this.connected = false; this.closed = false;
    this.listeners = new Map(); this.bindings = new Map(); this.fragments = new Map(); this.outputsById = new Map();
    this.delay = options.reconnectDelay ?? 250; this.maxDelay = options.maxReconnectDelay ?? 10000;
    range(this.delay, 1, 2147483647); range(this.maxDelay, this.delay, 2147483647);
    this.maxSysexBytes = integer(options.maxSysexBytes ?? 65536, 16777216, 'SysEx limit', 1);
    this.stateChanged = event => { this.sync(); this.emit('devicechange', { port: event.port }); };
    this.accessError = event => this.report(event.error ?? new Error(event.message ?? 'MIDI access error'));
  }
  get inputs() { return this.connected ? [...this.access.inputs.values()].filter(p => p.state !== 'disconnected') : []; }
  get outputs() { return [...this.outputsById.values()]; }
  get timing() { return this.access?.timing; }
  get capabilities() { return this.access?.capabilities; }
  get sysexEnabled() { return this.access?.sysexEnabled ?? false; }
  input(key) { return this.inputs.find(p => p.id === key) ?? this.inputs.find(p => p.name === key); }
  output(key) { return this.outputs.find(p => p.id === key) ?? this.outputs.find(p => p.name === key); }
  on(type, fn) { if (typeof fn !== 'function') throw new TypeError('Listener must be a function'); if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); return () => this.off(type, fn); }
  off(type, fn) { this.listeners.get(type)?.delete(fn); }
  emit(type, detail = {}) { const event = { type, ...detail }; for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event); }
  async start() {
    try { await this.acquire(); }
    catch (error) { if (error.name !== 'NetworkError' || this.options.reconnect === false) throw error; this.emit('error', { error }); this.schedule(); }
  }
  async acquire() {
    const access = await this.nav.requestMIDI2Access({ sysex: this.options.sysex === true, receiveBufferMs: this.options.receiveBufferMs });
    if (this.closed) { await access.close(); return; }
    this.access = access; this.connected = true; this.delay = this.options.reconnectDelay ?? 250;
    access.addEventListener('statechange', this.stateChanged); access.addEventListener('error', this.accessError);
    this.sync(); this.emit('connect', { access });
  }
  sync() {
    if (!this.connected || this.closed) return;
    const inputs = new Set(this.inputs);
    for (const [port, fn] of this.bindings) if (!inputs.has(port)) { port.removeEventListener('umpmessage', fn); this.bindings.delete(port); this.fragments.delete(port); }
    for (const port of inputs) if (!this.bindings.has(port) && (this.options.autoOpenInputs !== false || port.connection === 'open')) {
      const fn = event => this.receive(port, event);
      this.bindings.set(port, fn); port.addEventListener('umpmessage', fn);
      Promise.resolve().then(() => { if (this.bindings.has(port)) return port.open(); }).catch(error => { if (this.bindings.has(port)) this.report(error); });
    }
    const outputs = [...this.access.outputs.values()].filter(p => p.state !== 'disconnected');
    for (const [id, wrapper] of this.outputsById) if (!outputs.includes(wrapper.port)) this.outputsById.delete(id);
    for (const port of outputs) if (!this.outputsById.has(port.id)) this.outputsById.set(port.id, new MIDI2Output(port));
  }
  receive(input, event) {
    const context = { input, receivedTime: event.receivedTime, playbackTime: event.playbackTime };
    this.emit('ump', { ...context, words: Array.from(event.data), data: event.data });
    let parsed;
    try {
      parsed = parseUMP(event.data, context);
      if (parsed.type === 'sysex') {
        let groups = this.fragments.get(input);
        if (!groups) this.fragments.set(input, groups = new Map());
        const old = groups.get(parsed.group);
        if (parsed.part === 0 || parsed.part === 1) groups.delete(parsed.group);
        let bytes = parsed.part < 2 ? [] : old;
        if (!bytes) return;
        if (bytes.length + parsed.data.length > this.maxSysexBytes) { groups.delete(parsed.group); throw new RangeError('SysEx7 size limit exceeded'); }
        for (const byte of parsed.data) bytes.push(byte);
        if (parsed.part === 1 || parsed.part === 2) { groups.set(parsed.group, bytes); return; }
        groups.delete(parsed.group); parsed = { ...parsed, data: new Uint8Array(bytes), part: undefined };
      }
    } catch (error) {
      if (event.data[0] >>> 28 === 3) this.fragments.get(input)?.delete(event.data[0] >>> 24 & 15);
      this.emit('error', { error, input }); return;
    }
    this.emit('message', parsed); this.emit(parsed.type, parsed);
  }
  detach() {
    this.access?.removeEventListener('statechange', this.stateChanged); this.access?.removeEventListener('error', this.accessError);
    for (const [port, fn] of this.bindings) port.removeEventListener('umpmessage', fn);
    this.bindings.clear(); this.fragments.clear(); this.outputsById.clear(); this.access = null; this.connected = false;
  }
  // Errors on a live access, such as a rejected send, only end it when the transport is gone.
  report(error) {
    if (error.name === 'NetworkError') this.fail(error);
    else if (!this.closed) this.emit('error', { error });
  }
  fail(error) {
    if (this.closed) return;
    this.emit('error', { error });
    if (!['NetworkError', 'NotAllowedError'].includes(error.name)) return;
    const access = this.access, wasConnected = this.connected;
    this.detach();
    // Release the abandoned access in case the extension still holds it.
    access?.close?.().catch(() => {});
    if (wasConnected) this.emit('disconnect', { error, access });
    if (error.name === 'NetworkError' && this.options.reconnect !== false) this.schedule();
    else { clearTimeout(this.timer); this.timer = null; }
  }
  schedule() {
    if (this.closed || this.timer) return;
    const delay = this.delay; this.delay = Math.min(this.maxDelay, this.delay * 2);
    this.timer = setTimeout(async () => {
      this.timer = null;
      try { await this.acquire(); }
      catch (error) { this.fail(error); }
    }, delay);
  }
  async close() {
    if (this.closed) return;
    this.closed = true; clearTimeout(this.timer); this.timer = null;
    const access = this.access; this.detach(); this.listeners.clear();
    if (access) await access.close();
  }
}
class MIDI2Output {
  constructor(port) { this.port = port; this.tail = null; this.generation = 0; }
  get id() { return this.port.id; }
  get name() { return this.port.name; }
  get manufacturer() { return this.port.manufacturer; }
  get version() { return this.port.version; }
  get state() { return this.port.state; }
  get connection() { return this.port.connection; }
  open() { return this.port.open(); }
  close() { this.generation++; return this.port.close(); }
  send(words, time = 0) {
    const checked = validateUMP(words), generation = this.generation;
    const run = () => generation === this.generation ? this.port.sendUMP(checked, time) : undefined;
    return this.tail ? this.tail.then(run) : run();
  }
  clear() { this.generation++; return this.port.clear(); }
  // Packets of one SysEx message stay together; later sends wait for it.
  sysex(bytes, options = {}) {
    const generation = this.generation;
    const action = Promise.resolve(this.tail).then(async () => {
      for (const words of packets.sysex(bytes, options)) {
        if (generation !== this.generation) break;
        await this.port.sendUMP(words, options.time ?? 0);
      }
    });
    const tail = this.tail = action.catch(() => {}).then(() => { if (this.tail === tail) this.tail = null; });
    return action;
  }
}
for (const name of Object.keys(packets).filter(name => name !== 'sysex')) {
  MIDI2Output.prototype[name] = function (...args) {
    const last = args.at(-1), options = last && typeof last === 'object' ? last : {};
    return this.send(packets[name](...args), options.time);
  };
}
