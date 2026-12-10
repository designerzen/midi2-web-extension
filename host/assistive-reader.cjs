'use strict';
// Reads assistive text back out of incoming MIDI 2.0 Flex Data packets.

const { EventEmitter } = require('node:events');
const { ASSISTIVE_TEXT } = require('./ump-profiles.cjs');

const MAX_BYTES = 1024;

class AssistiveReader extends EventEmitter {
  constructor() {
    super();
    this.partial = new Map(); // source, group and channel -> bytes so far
  }

  push(source, words) {
    const first = words[0];
    if (first >>> 28 !== 0xd || words.length !== 4) return;
    if (((first >>> 8) & 255) !== ASSISTIVE_TEXT.bank || (first & 255) !== ASSISTIVE_TEXT.status) return;
    const form = (first >>> 22) & 3; // 0 complete, 1 start, 2 continue, 3 end
    const key = `${source}:${(first >>> 16) & 0x0f3f}`;
    const before = form < 2 ? [] : this.partial.get(key);
    this.partial.delete(key);
    if (!before) return; // the start was missed
    const bytes = before.concat(words.slice(1).flatMap(w => [w >>> 24, (w >>> 16) & 255, (w >>> 8) & 255, w & 255]));
    if (bytes.length > MAX_BYTES) return;
    if (form === 1 || form === 2) { this.partial.set(key, bytes); return; }
    const text = Buffer.from(bytes.filter(byte => byte !== 0)).toString('utf8').replace(/\p{Cc}+/gu, ' ').trim();
    if (text) this.emit('text', { source, text });
  }
}

module.exports = { AssistiveReader };
