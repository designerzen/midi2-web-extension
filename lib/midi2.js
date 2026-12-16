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
  if (mt === 15) return parseStream(words, e);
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

// ---- Endpoint discovery: UMP Stream messages (M2-104-UM) ----
// Layouts are checked against the byte vectors in the MIT-licensed ni-midi2 tests.
const streamWord = (status, low = 0, format = 0) => (0xf0000000 | format << 26 | status << 16 | low) >>> 0;
const wordBytes = words => words.flatMap(w => [w >>> 24, w >>> 16 & 255, w >>> 8 & 255, w & 255]);
const textOf = bytes => { const end = bytes.indexOf(0); return new TextDecoder().decode(Uint8Array.from(end < 0 ? bytes : bytes.slice(0, end))); };
const DIRECTIONS = [undefined, 'input', 'output', 'bidirectional'], MIDI1_LIMITS = ['no', 'unrestricted', '31250'];
export const streamPackets = Object.freeze({
  /** filter: 1 info, 2 identity, 4 name, 8 product instance ID, 16 stream configuration. */
  endpointDiscovery(options = {}) {
    const major = integer(options.major ?? 1, 255, 'UMP major version'), minor = integer(options.minor ?? 1, 255, 'UMP minor version');
    return [streamWord(0, major << 8 | minor), integer(options.filter ?? 31, 31, 'filter'), 0, 0];
  },
  /** block 0xff asks for all blocks; filter: 1 info, 2 name. */
  functionBlockDiscovery(block = 0xff, filter = 3) {
    if (block !== 0xff) integer(block, 31, 'function block');
    return [streamWord(0x10, block << 8 | integer(filter, 3, 'filter')), 0, 0, 0];
  },
  streamConfigurationRequest(protocol, options = {}) {
    if (protocol !== 1 && protocol !== 2) throw new RangeError('Invalid protocol');
    return [streamWord(5, protocol << 8 | (options.jitterReceive ? 2 : 0) | (options.jitterTransmit ? 1 : 0)), 0, 0, 0];
  }
});
function parseStream(words, e) {
  const [w0, w1, w2, w3] = words, status = w0 >>> 16 & 1023, format = w0 >>> 26 & 3, version = { major: w0 >>> 8 & 255, minor: w0 & 255 };
  const jitter = bits => ({ transmit: !!(bits & 1), receive: !!(bits & 2) });
  switch (status) {
    case 0x00: return { ...e, type: 'endpointdiscovery', umpVersion: version, filter: w1 & 31 };
    case 0x01: return { ...e, type: 'endpointinfo', umpVersion: version, functionBlocks: w1 >>> 24 & 127, staticFunctionBlocks: !!(w1 >>> 24 & 128),
      protocols: { midi1: !!(w1 >>> 8 & 1), midi2: !!(w1 >>> 8 & 2) }, jitterReduction: jitter(w1) };
    case 0x02: return { ...e, type: 'deviceidentity', manufacturer: [w1 >>> 16 & 127, w1 >>> 8 & 127, w1 & 127],
      family: (w2 >>> 24 & 127) | (w2 >>> 16 & 127) << 7, model: (w2 >>> 8 & 127) | (w2 & 127) << 7,
      revision: (w3 >>> 24 & 127) | (w3 >>> 16 & 127) << 7 | (w3 >>> 8 & 127) << 14 | (w3 & 127) << 21 };
    case 0x03: case 0x04: return { ...e, type: status === 3 ? 'endpointname' : 'productinstanceid', format, bytes: [w0 >>> 8 & 255, w0 & 255, ...wordBytes([w1, w2, w3])] };
    case 0x05: case 0x06: return { ...e, type: status === 5 ? 'streamconfigrequest' : 'streamconfignotify', protocol: w0 >>> 8 & 3, jitterReduction: jitter(w0) };
    case 0x10: return { ...e, type: 'functionblockdiscovery', block: w0 >>> 8 & 255, filter: w0 & 15 };
    case 0x11: return { ...e, type: 'functionblockinfo', block: w0 >>> 8 & 127, active: !!(w0 & 0x8000), direction: DIRECTIONS[w0 & 3],
      midi1: MIDI1_LIMITS[w0 >>> 2 & 3], uiHint: DIRECTIONS[w0 >>> 4 & 3] ?? DIRECTIONS[w0 & 3], firstGroup: w1 >>> 24, groups: w1 >>> 16 & 255,
      ciVersion: w1 >>> 8 & 255, maxSysex8Streams: w1 & 255 };
    case 0x12: return { ...e, type: 'functionblockname', block: w0 >>> 8 & 127, format, bytes: [w0 & 255, ...wordBytes([w1, w2, w3])] };
    case 0x20: return { ...e, type: 'startofclip' };
    case 0x21: return { ...e, type: 'endofclip' };
    default: return { ...e, type: 'stream', status };
  }
}
/** Gathers the replies to endpoint and function block discovery into one description. */
export class EndpointCollector {
  constructor() { this.info = null; this.identity = null; this.blocks = new Map(); this.pending = new Map(); this.names = new Map(); }
  /** Takes parsed messages; returns true for the ones that describe an endpoint. */
  add(message) {
    switch (message.type) {
      case 'endpointinfo': this.info = message; return true;
      case 'deviceidentity': this.identity = message; return true;
      case 'functionblockinfo': this.blocks.set(message.block, message); return true;
      case 'endpointname': case 'productinstanceid': case 'functionblockname': this.text(message); return true;
      default: return false;
    }
  }
  // Names longer than one packet arrive as start, continue and end packets.
  text(message) {
    const key = message.type === 'functionblockname' ? `block${message.block}` : message.type;
    const before = message.format < 2 ? [] : this.pending.get(key);
    if (!before) return;
    const bytes = before.concat(message.bytes);
    if (message.format === 0 || message.format === 3) { this.names.set(key, textOf(bytes)); this.pending.delete(key); }
    else this.pending.set(key, bytes);
  }
  get complete() { return !!this.info && this.blocks.size >= this.info.functionBlocks; }
  result() {
    const { info, identity, names } = this;
    return { umpVersion: info?.umpVersion, protocols: info?.protocols, jitterReduction: info?.jitterReduction, staticFunctionBlocks: info?.staticFunctionBlocks,
      name: names.get('endpointname'), productInstanceId: names.get('productinstanceid'),
      identity: identity && { manufacturer: identity.manufacturer, family: identity.family, model: identity.model, revision: identity.revision },
      functionBlocks: [...this.blocks.values()].sort((a, b) => a.block - b.block).map(b => ({ block: b.block, name: names.get(`block${b.block}`), active: b.active,
        direction: b.direction, midi1: b.midi1, uiHint: b.uiHint, firstGroup: b.firstGroup, groups: b.groups, ciVersion: b.ciVersion, maxSysex8Streams: b.maxSysex8Streams })) };
  }
}

// ---- MIDI Capability Inquiry (MIDI-CI, M2-101-UM): discovery and profile configuration ----
// Messages are SysEx payloads without F0 and F7; send them with output.sysex().
const BROADCAST_MUID = 0x0fffffff, CI_VERSION = 2;
export const ci = Object.freeze({ broadcast: BROADCAST_MUID, categories: Object.freeze({ profiles: 4, propertyExchange: 8, processInquiry: 16 }),
  scope: Object.freeze({ group: 0x7e, functionBlock: 0x7f }) });
// 0x7C is the SysEx ID for free, non-commercial products that only use discovery and standard MIDI-CI.
// A commercial product must use its own ID from the MIDI Association.
const DEFAULT_IDENTITY = Object.freeze({ manufacturer: [0x7c, 0, 0], family: 0, model: 0, revision: 0 });
const u14 = v => [v & 127, v >>> 7 & 127], u28 = v => [v & 127, v >>> 7 & 127, v >>> 14 & 127, v >>> 21 & 127];
const fromU7 = bytes => bytes.reduce((value, byte, index) => value | byte << 7 * index, 0);
/** A random 28-bit MUID, below the reserved range that starts at 0x0FFFFF00. */
export function randomMUID(random = Math.random) { return Math.floor(random() * 0x0fffff00); }
function muid(value, name) { return integer(value, 0x0fffffff, name); }
function ciMessage(subtype, source, destination, payload = [], deviceId = 0x7f) {
  return [0x7e, integer(deviceId, 127, 'device ID'), 0x0d, subtype, CI_VERSION, ...u28(muid(source, 'source MUID')), ...u28(muid(destination, 'destination MUID')), ...payload];
}
const profileBytes = profile => { if (!Array.isArray(profile) || profile.length !== 5) throw new TypeError('A profile ID has five bytes'); profile.forEach(b => integer(b, 127, 'profile byte')); return profile; };
const identityBytes = id => [...id.manufacturer.map(b => integer(b, 127, 'manufacturer byte')), ...u14(id.family), ...u14(id.model), ...u28(id.revision)];
const profileReport = subtype => ({ source, destination = BROADCAST_MUID, profile, scope = 0x7f, channels = 1 }) =>
  ciMessage(subtype, source, destination, [...profileBytes(profile), ...u14(subtype === 0x23 ? 0 : channels)], scope);
export const ciMessages = Object.freeze({
  discoveryInquiry: ({ source, identity = DEFAULT_IDENTITY, categories = ci.categories.profiles, maxSysexSize = 512, outputPath = 0 }) =>
    ciMessage(0x70, source, BROADCAST_MUID, [...identityBytes(identity), categories, ...u28(maxSysexSize), outputPath]),
  discoveryReply: ({ source, destination, identity = DEFAULT_IDENTITY, categories = 0, maxSysexSize = 512, outputPath = 0, functionBlock = 0x7f }) =>
    ciMessage(0x71, source, destination, [...identityBytes(identity), categories, ...u28(maxSysexSize), outputPath, functionBlock]),
  profileInquiry: ({ source, destination, deviceId = 0x7f }) => ciMessage(0x20, source, destination, [], deviceId),
  profileInquiryReply: ({ source, destination, deviceId = 0x7f, enabled = [], disabled = [] }) =>
    ciMessage(0x21, source, destination, [...u14(enabled.length), ...enabled.flatMap(profileBytes), ...u14(disabled.length), ...disabled.flatMap(profileBytes)], deviceId),
  /** scope: a channel 0-15, ci.scope.group or ci.scope.functionBlock. */
  setProfileOn: profileReport(0x22),
  setProfileOff: profileReport(0x23),
  profileEnabled: profileReport(0x24),
  profileDisabled: profileReport(0x25),
  invalidateMUID: ({ source, target }) => ciMessage(0x7e, source, BROADCAST_MUID, u28(muid(target, 'target MUID')))
});
/** Parses one reassembled SysEx payload. Returns null when it is not MIDI-CI; throws when it is but is cut short. */
export function parseCI(data) {
  const bytes = Array.from(data);
  if (bytes.length < 13 || bytes[0] !== 0x7e || bytes[2] !== 0x0d) return null;
  const subtype = bytes[3], version = bytes[4], p = bytes.slice(13);
  const base = { deviceId: bytes[1], subtype, version, source: fromU7(bytes.slice(5, 9)), destination: fromU7(bytes.slice(9, 13)) };
  const need = (count, ...rest) => { if (p.length < count) throw new TypeError('Truncated MIDI-CI message'); return rest; };
  const profile = at => p.slice(at, at + 5);
  switch (subtype) {
    case 0x70: case 0x71: {
      need(16);
      const c = p[11];
      return { ...base, type: subtype === 0x70 ? 'discoveryinquiry' : 'discoveryreply',
        identity: { manufacturer: p.slice(0, 3), family: fromU7(p.slice(3, 5)), model: fromU7(p.slice(5, 7)), revision: fromU7(p.slice(7, 11)) },
        categories: { profiles: !!(c & 4), propertyExchange: !!(c & 8), processInquiry: !!(c & 16), raw: c },
        maxSysexSize: fromU7(p.slice(12, 16)), outputPath: version >= 2 ? p[16] ?? 0 : 0, functionBlock: subtype === 0x71 && version >= 2 ? p[17] ?? 0x7f : 0x7f };
    }
    case 0x20: return { ...base, type: 'profileinquiry' };
    case 0x21: {
      need(4);
      const enabledCount = fromU7(p.slice(0, 2)), disabledAt = 2 + enabledCount * 5;
      need(disabledAt + 2);
      const disabledCount = fromU7(p.slice(disabledAt, disabledAt + 2));
      need(disabledAt + 2 + disabledCount * 5);
      const list = (from, count) => Array.from({ length: count }, (_, i) => profile(from + i * 5));
      return { ...base, type: 'profilereply', enabled: list(2, enabledCount), disabled: list(disabledAt + 2, disabledCount) };
    }
    case 0x22: case 0x23: case 0x24: case 0x25: {
      need(7);
      return { ...base, type: ['profileon', 'profileoff', 'profileenabled', 'profiledisabled'][subtype - 0x22], profile: profile(0), channels: fromU7(p.slice(5, 7)) };
    }
    case 0x26: case 0x27: need(5); return { ...base, type: subtype === 0x26 ? 'profileadded' : 'profileremoved', profile: profile(0) };
    case 0x7d: case 0x7f: {
      const length = p.length >= 10 ? fromU7(p.slice(8, 10)) : 0;
      return { ...base, type: subtype === 0x7d ? 'ack' : 'nak', transaction: p[0], statusCode: p[1], statusData: p[2], message: textOf(p.slice(10, 10 + length)) };
    }
    case 0x7e: need(4); return { ...base, type: 'invalidatemuid', target: fromU7(p.slice(0, 4)) };
    default: return { ...base, type: 'unknown' };
  }
}
const sameProfile = (a, b) => a.length === b.length && a.every((byte, index) => byte === b[index]);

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
  // Resolves a port given as an object or as an id or name.
  portFor(kind, key) {
    const port = typeof key === 'string' ? this[kind](key) : key;
    if (!port) throw new RangeError(`Unknown MIDI ${kind}`);
    return port;
  }
  // Sends a request on `output` and gathers what `input` answers. `handle` returns true once
  // the answer is complete; `finish` builds the result from what was collected.
  async converse(input, output, { timeout = 1000, quiet = 150, request, handle, finish, name }) {
    const source = this.portFor('input', input), target = this.portFor('output', output);
    await Promise.all([source.connection === 'open' ? undefined : source.open(), target.open()]);
    return new Promise((resolve, reject) => {
      let hold;
      const stop = () => { off(); clearTimeout(limit); clearTimeout(hold); };
      const done = () => { stop(); try { resolve(finish()); } catch (error) { reject(error); } };
      const limit = setTimeout(() => { stop(); try { resolve(finish()); } catch { reject(new Error(`${name} timed out`)); } }, timeout);
      const off = this.on('message', message => {
        if (message.input !== source) return;
        let complete;
        try { complete = handle(message); } catch (error) { stop(); reject(error); return; }
        if (complete) { clearTimeout(hold); hold = setTimeout(done, quiet); }
      });
      Promise.resolve().then(request).catch(error => { stop(); reject(error); });
    });
  }
  /** Asks the device for its UMP endpoint and function blocks. Needs the endpoint's input and output. */
  async discoverEndpoint(input, output, options = {}) {
    const target = this.portFor('output', output), collector = new EndpointCollector();
    let asked = false;
    return this.converse(input, output, { ...options, name: 'Endpoint discovery',
      request: () => target.send(streamPackets.endpointDiscovery(options)),
      handle: message => {
        if (!collector.add(message)) return false;
        if (message.type === 'endpointinfo' && !asked && message.functionBlocks) {
          asked = true; target.send(streamPackets.functionBlockDiscovery()).catch(error => this.emit('error', { error }));
        }
        return collector.complete;
      },
      finish: () => { if (!collector.info) throw new Error('No reply'); return collector.result(); } });
  }
  /** Finds MIDI-CI devices on `output`'s endpoint. Needs a client opened with sysex: true. Resolves with every reply. */
  async discoverCI(input, output, options = {}) {
    if (!this.sysexEnabled) throw new DOMException('System Exclusive access is required for MIDI-CI', 'NotAllowedError');
    const target = this.portFor('output', output), source = options.muid ?? randomMUID(), replies = [];
    const result = this.converse(input, output, { quiet: 100, ...options, name: 'MIDI-CI discovery',
      request: () => target.sysex(ciMessages.discoveryInquiry({ ...options, source }), options),
      handle: message => {
        const reply = message.type === 'sysex' ? parseCI(message.data) : null;
        if (reply?.type === 'discoveryreply' && reply.destination === source && !replies.some(r => r.source === reply.source)) replies.push(reply);
        return false;
      },
      finish: () => replies });
    return Object.assign(await result, { muid: source });
  }
  /** Lists a MIDI-CI device's profiles. `destination` is its MUID; `source` yours, from discoverCI. */
  async inquireProfiles(input, output, { source, destination, deviceId, ...options }) {
    if (!this.sysexEnabled) throw new DOMException('System Exclusive access is required for MIDI-CI', 'NotAllowedError');
    const target = this.portFor('output', output); let reply;
    return this.converse(input, output, { ...options, quiet: 0, name: 'Profile inquiry',
      request: () => target.sysex(ciMessages.profileInquiry({ source, destination, deviceId }), options),
      handle: message => {
        const parsed = message.type === 'sysex' ? parseCI(message.data) : null;
        if (!parsed || parsed.source !== destination || parsed.destination !== source) return false;
        if (parsed.type === 'nak') throw new Error(`Profile inquiry refused: ${parsed.message || parsed.statusCode}`);
        if (parsed.type === 'profilereply') reply = parsed;
        return !!reply;
      },
      finish: () => { if (!reply) throw new Error('No reply'); return { enabled: reply.enabled, disabled: reply.disabled }; } });
  }
  /** Turns a profile on or off. Resolves with the device's confirmation; rejects when it refuses. */
  async setProfile(input, output, { source, destination, profile, enabled = true, scope, channels = 1, ...options }) {
    if (!this.sysexEnabled) throw new DOMException('System Exclusive access is required for MIDI-CI', 'NotAllowedError');
    const target = this.portFor('output', output), want = enabled ? 'profileenabled' : 'profiledisabled'; let reply;
    return this.converse(input, output, { ...options, quiet: 0, name: 'Profile change',
      request: () => target.sysex(ciMessages[enabled ? 'setProfileOn' : 'setProfileOff']({ source, destination, profile, scope, channels }), options),
      handle: message => {
        const parsed = message.type === 'sysex' ? parseCI(message.data) : null;
        if (!parsed || parsed.source !== destination) return false;
        if (parsed.type === 'nak') throw new Error(`Profile change refused: ${parsed.message || parsed.statusCode}`);
        if (parsed.type === want && sameProfile(parsed.profile, profile)) reply = parsed;
        return !!reply;
      },
      finish: () => { if (!reply) throw new Error('No reply'); return reply; } });
  }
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
