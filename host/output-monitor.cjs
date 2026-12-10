'use strict';
// Rolling statistics for the MIDI 2.0 packets the mock instrument sends.

const CATEGORIES = ['notes', 'expression', 'controls', 'text'];
const BUCKET_MS = 500;
const BUCKETS = 60; // 30 seconds of history
const RECENT = 12;
const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const noteName = note => `${NAMES[note % 12]}${Math.floor(note / 12) - 1}`;

function categorize(words) {
  if (words[0] >>> 28 === 0xd) return 'text';
  const status = (words[0] >>> 20) & 15;
  if (status === 8 || status === 9) return 'notes';
  // Per-note controllers and bends, pressure, channel bend and CC 74 (timbre) shape sounding notes.
  if ([0, 1, 6, 0xa, 0xd, 0xe, 0xf].includes(status)) return 'expression';
  if (status === 0xb && ((words[0] >>> 8) & 127) === 74) return 'expression';
  return 'controls';
}

class OutputMonitor {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.reset();
  }

  reset() {
    this.totals = Object.fromEntries(CATEGORIES.map(name => [name, 0]));
    this.buckets = new Map(); // bucket number -> counts per category
    this.sounding = new Map(); // group:channel:note -> note
    this.recent = [];
  }

  record(packets) {
    const slot = Math.floor(this.now() / BUCKET_MS);
    let bucket = this.buckets.get(slot);
    if (!bucket) {
      this.buckets.set(slot, bucket = CATEGORIES.map(() => 0));
      for (const old of this.buckets.keys()) if (old <= slot - BUCKETS - 1) this.buckets.delete(old);
    }
    for (const words of packets) {
      const category = categorize(words);
      this.totals[category]++;
      bucket[CATEGORIES.indexOf(category)]++;
      if (category === 'notes') this.note(words);
    }
  }

  note(words) {
    const on = ((words[0] >>> 20) & 15) === 9;
    const group = (words[0] >>> 24) & 15, channel = (words[0] >>> 16) & 15, note = (words[0] >>> 8) & 127;
    const key = `${group}:${channel}:${note}`;
    if (!on) { this.sounding.delete(key); return; }
    this.sounding.set(key, note);
    this.recent.unshift({ name: noteName(note), channel: channel + 1, velocity: words[1] >>> 16, words: words.map(w => w.toString(16).padStart(8, '0')).join(' ') });
    if (this.recent.length > RECENT) this.recent.length = RECENT;
  }

  // History runs oldest to newest and ends with the bucket still being filled.
  snapshot() {
    const slot = Math.floor(this.now() / BUCKET_MS);
    const history = Array.from({ length: BUCKETS }, (_, i) => [...(this.buckets.get(slot - BUCKETS + 1 + i) ?? CATEGORIES.map(() => 0))]);
    // The last two complete buckets make one second.
    const perSecond = history.slice(-3, -1).flat().reduce((a, b) => a + b, 0);
    return {
      bucketMs: BUCKET_MS,
      categories: CATEGORIES,
      history,
      perSecond,
      total: CATEGORIES.reduce((sum, name) => sum + this.totals[name], 0),
      totals: { ...this.totals },
      sounding: [...new Set(this.sounding.values())].sort((a, b) => a - b).map(noteName),
      recent: [...this.recent]
    };
  }
}

module.exports = { OutputMonitor, categorize };
