(function (root) {
  'use strict';
  const sizes = [1, 1, 1, 2, 2, 4, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4];
  function validate(words) {
    if (!Array.isArray(words) || !words.length || words.length !== sizes[words[0] >>> 28] || words.some(w => !Number.isInteger(w) || w < 0 || w > 0xffffffff)) throw new TypeError('Invalid UMP packet');
    return words;
  }
  function encode(data, sysexEnabled) {
    const bytes = Array.from(data);
    if (!bytes.length || bytes.length > 65536 || bytes.some(b => !Number.isInteger(b) || b < 0 || b > 255)) throw new TypeError('Invalid MIDI byte sequence');
    const packets = [];
    for (let i = 0; i < bytes.length;) {
      const status = bytes[i++];
      if (status === 0xf0) {
        if (!sysexEnabled) throw new DOMException('System Exclusive access denied', 'InvalidAccessError');
        const payload = [];
        while (i < bytes.length && bytes[i] !== 0xf7) {
          if (bytes[i] >= 0xf8 && ![0xf9, 0xfd].includes(bytes[i])) { packets.push([(0x10000000 | bytes[i++] << 16) >>> 0]); continue; }
          if (bytes[i] > 127) throw new TypeError('Invalid System Exclusive message');
          payload.push(bytes[i++]);
        }
        if (bytes[i++] !== 0xf7) throw new TypeError('Unterminated System Exclusive message');
        for (let offset = 0; offset < payload.length || offset === 0; offset += 6) {
          const chunk = payload.slice(offset, offset + 6), last = offset + 6 >= payload.length;
          const part = offset === 0 ? (last ? 0 : 1) : (last ? 3 : 2);
          const a = [0x30, (part << 4) | chunk.length, ...chunk, ...Array(6 - chunk.length).fill(0)];
          packets.push([((a[0] << 24) | (a[1] << 16) | (a[2] << 8) | a[3]) >>> 0, ((a[4] << 24) | (a[5] << 16) | (a[6] << 8) | a[7]) >>> 0]);
        }
        continue;
      }
      const size = status >= 0x80 && status < 0xf0 ? ([0xc, 0xd].includes(status >> 4) ? 2 : 3)
        : ({ 0xf1: 2, 0xf2: 3, 0xf3: 2, 0xf6: 1, 0xf8: 1, 0xfa: 1, 0xfb: 1, 0xfc: 1, 0xfe: 1, 0xff: 1 })[status];
      if (!size || i + size - 1 > bytes.length) throw new TypeError('Invalid or incomplete MIDI message');
      const body = bytes.slice(i, i + size - 1);
      if (body.some(b => b > 127)) throw new TypeError('Running status and embedded status bytes are not supported');
      i += size - 1;
      packets.push([((status < 0xf0 ? 0x20000000 : 0x10000000) | status << 16 | (body[0] || 0) << 8 | (body[1] || 0)) >>> 0]);
    }
    return packets;
  }
  function decoder() {
    let sysex = null;
    return words => {
      validate(words);
      const first = words[0], type = first >>> 28, group = first >>> 24 & 15;
      // The compatibility port represents group 0. Raw UMP access preserves all groups.
      if (group && [1, 2, 3, 4, 5].includes(type)) return null;
      const status = first >>> 16 & 255, a = first >>> 8 & 127, b = first & 127;
      if (type === 1) {
        const size = ({ 0xf1: 2, 0xf2: 3, 0xf3: 2, 0xf6: 1, 0xf8: 1, 0xfa: 1, 0xfb: 1, 0xfc: 1, 0xfe: 1, 0xff: 1 })[status];
        return size ? [status, a, b].slice(0, size) : null;
      }
      if (type === 2) return status >= 0x80 && status < 0xf0 ? [status, a, b].slice(0, [0xc, 0xd].includes(status >> 4) ? 2 : 3) : null;
      if (type === 3) {
        const part = first >>> 20 & 15, count = first >>> 16 & 15;
        if (part > 3 || count > 6) { sysex = null; return null; }
        const payload = [first >>> 8 & 255, first & 255, words[1] >>> 24, words[1] >>> 16 & 255, words[1] >>> 8 & 255, words[1] & 255].slice(0, count);
        if (payload.some(b => b > 127)) { sysex = null; return null; }
        if (part === 0) return [0xf0, ...payload, 0xf7];
        if (part === 1) sysex = [0xf0, ...payload];
        else if (sysex) {
          sysex.push(...payload);
          if (sysex.length > 65536) { sysex = null; return null; }
          if (part === 3) { const complete = [...sysex, 0xf7]; sysex = null; return complete; }
        }
        return null;
      }
      if (type !== 4) return null;
      const value = words[1], kind = status >> 4;
      if (kind === 8 || kind === 9) return [status, a, kind === 9 ? Math.max(1, value >>> 25) : value >>> 25];
      if (kind === 10 || kind === 11) return [status, a, value >>> 25];
      if (kind === 12) return (first & 1) ? [0xb0 | (status & 15), 0, value >>> 8 & 127, 0xb0 | (status & 15), 32, value & 127, status, value >>> 24 & 127] : [status, value >>> 24 & 127];
      if (kind === 13) return [status, value >>> 25];
      if (kind === 14) return [status, value >>> 18 & 127, value >>> 25];
      return null;
    };
  }
  const codec = { validate, encode, decoder };
  if (typeof module !== 'undefined') module.exports = codec;
  else Object.defineProperty(root, '__midi2Codec', { value: codec, configurable: true });
})(globalThis);
