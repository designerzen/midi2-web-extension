'use strict';

// Strict MIDI 2.0 UMP checker for tests. Its tables are written out from the
// specification (M2-104-UM) on purpose: importing the builders' own constants
// would let a wrong constant pass.

const assert = require('node:assert/strict');

// Registered Per-Note Controller numbers.
const RPNC = Object.freeze({ modulation: 1, breath: 2, pitch725: 3, volume: 7, balance: 8, pan: 10, expression: 11, releaseTime: 72, brightness: 74 });
const DEFINED_RPNC = new Set([1, 2, 3, 7, 8, 10, 11, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 91, 92, 93, 94, 95]);

const hex = words => words.map(w => '0x' + (w >>> 0).toString(16).padStart(8, '0')).join(' ');

// Decodes one packet, failing on anything the specification does not allow.
function decode(words) {
  const where = ` in ${hex(words)}`;
  const ok = (condition, message) => assert.ok(condition, message + where);
  ok(words.every(w => Number.isInteger(w) && w >= 0 && w <= 0xffffffff), 'words must be unsigned 32-bit');
  const [w0, w1] = words;
  const mt = w0 >>> 28, group = (w0 >>> 24) & 15;

  if (mt === 0x4) {
    ok(words.length === 2, 'MIDI 2.0 channel voice messages are 64 bits');
    const status = (w0 >>> 20) & 15, channel = (w0 >>> 16) & 15, b2 = (w0 >>> 8) & 255, b3 = w0 & 255;
    const base = { mt, group, channel, status };
    const note = () => { ok(b2 < 128, 'reserved bit above note number'); return b2; };
    switch (status) {
      case 0x0: case 0x1:
        if (status === 0x0) ok(DEFINED_RPNC.has(b3), `registered per-note controller ${b3} is not defined`);
        return { ...base, type: status ? 'assignablepernote' : 'registeredpernote', note: note(), index: b3, value: w1 };
      case 0x2: case 0x3: case 0x4: case 0x5:
        ok(b2 < 128 && b3 < 128, 'reserved bit in bank or index');
        return { ...base, type: ['rpn', 'nrpn', 'relativerpn', 'relativenrpn'][status - 2], bank: b2, index: b3, value: w1 };
      case 0x6:
        ok(b3 === 0, 'reserved byte');
        return { ...base, type: 'pernotebend', note: note(), value: w1 };
      case 0x8: case 0x9: {
        ok(b3 <= 3, `unknown attribute type ${b3}`);
        const attribute = w1 & 0xffff;
        if (b3 === 0) ok(attribute === 0, 'attribute data without an attribute type');
        return { ...base, type: status === 9 ? 'noteon' : 'noteoff', note: note(), velocity: w1 >>> 16, attributeType: b3, attribute };
      }
      case 0xa:
        ok(b3 === 0, 'reserved byte');
        return { ...base, type: 'polypressure', note: note(), value: w1 };
      case 0xb:
        ok(b2 < 128 && b3 === 0, 'reserved bits');
        ok(![0, 6, 32, 38, 98, 99, 100, 101].includes(b2), `CC ${b2} is replaced by dedicated MIDI 2.0 messages`);
        return { ...base, type: 'cc', index: b2, value: w1 };
      case 0xc: {
        ok(b2 === 0 && (b3 & 0xfe) === 0, 'reserved bits in program change header');
        ok((w1 & 0x80ff8080) === 0, 'reserved bits in program change data');
        const bankValid = Boolean(b3 & 1);
        if (!bankValid) ok((w1 & 0x7f7f) === 0, 'bank sent without the bank valid flag');
        return { ...base, type: 'program', program: w1 >>> 24, bank: bankValid ? ((w1 >>> 8) & 127) * 128 + (w1 & 127) : undefined };
      }
      case 0xd: case 0xe:
        ok(b2 === 0 && b3 === 0, 'reserved bytes');
        return { ...base, type: status === 0xd ? 'channelpressure' : 'bend', value: w1 };
      case 0xf:
        ok((b3 & 0xfc) === 0 && w1 === 0, 'reserved bits in per-note management');
        return { ...base, type: 'management', note: note(), detach: Boolean(b3 & 2), reset: Boolean(b3 & 1) };
      default:
        return assert.fail('reserved status' + where);
    }
  }

  if (mt === 0xd) {
    ok(words.length === 4, 'Flex Data messages are 128 bits');
    const form = (w0 >>> 22) & 3, address = (w0 >>> 20) & 3, channel = (w0 >>> 16) & 15, bank = (w0 >>> 8) & 255, status = w0 & 255;
    ok(address <= 1, 'reserved address value');
    if (address === 1) ok(channel === 0, 'group-addressed message with a channel');
    const data = words.slice(1);
    const bytes = data.flatMap(w => [w >>> 24, (w >>> 16) & 255, (w >>> 8) & 255, w & 255]);
    const base = { mt, group, form, address, channel, bank, status, bytes };
    if (bank === 0) {
      ok(form === 0, 'setup messages must be complete in one packet');
      const zeroFrom = n => ok(bytes.slice(n).every(b => b === 0), 'reserved data bytes');
      if (status === 0x00) { zeroFrom(4); ok(data[0] > 0, 'zero tempo'); return { ...base, type: 'tempo', tenNs: data[0] }; }
      if (status === 0x01) { zeroFrom(3); ok(bytes[0] > 0, 'zero numerator'); return { ...base, type: 'timesignature', numerator: bytes[0], denominatorPower: bytes[1], thirtySeconds: bytes[2] }; }
      if (status === 0x02) { zeroFrom(6); return { ...base, type: 'metronome', clocks: bytes[0], accents: bytes.slice(1, 4), subdivisions: bytes.slice(4, 6) }; }
      const signed = n => (n >= 8 ? n - 16 : n);
      if (status === 0x05) {
        zeroFrom(1);
        const sharpsFlats = signed(bytes[0] >>> 4), tonic = bytes[0] & 15;
        ok(sharpsFlats >= -7 && tonic <= 7, 'key signature out of range');
        return { ...base, type: 'keysignature', sharpsFlats, tonic };
      }
      if (status === 0x06) {
        const sharpsFlats = signed(bytes[0] >>> 4), tonic = bytes[0] & 15, chordType = bytes[1];
        ok(Math.abs(sharpsFlats) <= 2 && tonic >= 1 && tonic <= 7, 'chord tonic out of range');
        ok(chordType <= 0x1b, 'undefined chord type');
        return { ...base, type: 'chord', sharpsFlats, tonic, chordType, bassTonic: bytes[8] & 15, bassSharpsFlats: signed(bytes[8] >>> 4) };
      }
      return assert.fail('unexpected setup status' + where);
    }
    ok((bank === 1 && status <= 0x0c) || (bank === 2 && status <= 0x04), 'undefined text status');
    return { ...base, type: 'text' };
  }

  return assert.fail(`unexpected message type ${mt}${where}`);
}

// Reassembles multipart Flex Data text, enforcing start/continue/end order.
function collectText(messages) {
  const open = new Map(), done = [];
  for (const m of messages) {
    if (m.type !== 'text') continue;
    const key = `${m.group}:${m.address}:${m.channel}:${m.bank}:${m.status}`;
    if (m.form === 0 || m.form === 1) assert.ok(!open.has(key), 'new text started before the last one ended');
    else assert.ok(open.has(key), 'text continuation without a start');
    const bytes = [...(open.get(key) ?? []), ...m.bytes];
    if (m.form === 1 || m.form === 2) { assert.ok(!m.bytes.includes(0), 'padding before the final text packet'); open.set(key, bytes); continue; }
    open.delete(key);
    let end = bytes.length;
    while (end && bytes[end - 1] === 0) end--;
    done.push({ bank: m.bank, status: m.status, text: new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes.slice(0, end))) });
  }
  assert.equal(open.size, 0, 'unterminated text message');
  return done;
}

// Follows a whole stream: notes pair up and MPE member channels stay monophonic.
class NoteTracker {
  constructor() { this.sounding = new Set(); this.mpeMembers = 0; this.noteOns = 0; }
  push(m) {
    if (m.mt !== 4) return m;
    if (m.type === 'rpn' && m.bank === 0 && m.index === 6 && m.channel === 0) {
      assert.equal(this.sounding.size, 0, 'notes still sounding when the MPE zone changed');
      this.mpeMembers = m.value >>> 25;
    }
    const key = `${m.group}:${m.channel}:${m.note}`;
    if (m.type === 'noteon') {
      assert.ok(!this.sounding.has(key), `note on for an already sounding note ${key}`);
      if (m.channel >= 1 && m.channel <= this.mpeMembers) {
        assert.ok(![...this.sounding].some(k => k.startsWith(`${m.group}:${m.channel}:`)), `two notes on MPE member channel ${m.channel}`);
      }
      this.sounding.add(key);
      this.noteOns++;
    } else if (m.type === 'noteoff') {
      assert.ok(this.sounding.delete(key), `note off for a silent note ${key}`);
    }
    return m;
  }
}

module.exports = { decode, collectText, NoteTracker, RPNC };
