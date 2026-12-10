'use strict';

// MIDI 2.0 Flex Data (MT=0xD, 128-bit), Piano Profile, and Drum Profile mock generators.
// Follows MIDI 2.0 UMP M2-104-UM v1.1 (Section 4.4 Flex Data) and MIDI-CI Profile conventions.

const { ump } = require('./ump-mpe.cjs');

const ATTR_PROFILE_SPECIFIC = 0x02;
// Registered Per-Note Controller numbers (M2-104-UM).
const PNRC_PAN = 10;
const PNRC_TIMBRE = 74; // Brightness
const PNRC_RELEASE_TIME = 72;
const PNRC_VOLUME = 0x07;

function clamp(v, min, max) {
  return !Number.isFinite(v) ? min : v < min ? min : v > max ? max : v;
}

// ---------- MIDI 2.0 Flex Data (MT = 0xD, 4 x 32-bit words) ----------

function flexPacket(group, form, addrs, channel, statusBank, status, w1 = 0, w2 = 0, w3 = 0) {
  const w0 = (
    0xd0000000 |
    ((group & 15) << 24) |
    ((form & 3) << 22) |
    ((addrs & 3) << 20) |
    ((channel & 15) << 16) |
    ((statusBank & 255) << 8) |
    (status & 255)
  ) >>> 0;
  return [w0, w1 >>> 0, w2 >>> 0, w3 >>> 0];
}

// Status Bank 0x00, Status 0x00: Set Tempo (10-nanosecond units per quarter note).
function flexTempo(bpm, { group = 0 } = {}) {
  const safeBpm = clamp(bpm, 20, 300);
  const tenNsPerQuarter = Math.round(6_000_000_000 / safeBpm);
  return flexPacket(group, 0, 1, 0, 0x00, 0x00, tenNsPerQuarter, 0, 0);
}

// Status Bank 0x00, Status 0x01: Set Time Signature.
function flexTimeSignature(numerator = 4, denominatorPower = 2, num32ndNotes = 8, { group = 0 } = {}) {
  const w1 = (((numerator & 255) << 24) | ((denominatorPower & 255) << 16) | ((num32ndNotes & 255) << 8)) >>> 0;
  return flexPacket(group, 0, 1, 0, 0x00, 0x01, w1, 0, 0);
}

// Status Bank 0x00, Status 0x02: Set Metronome.
function flexMetronome({ group = 0, clocksPerPrimary = 24, barAccent1 = 4, barAccent2 = 0, barAccent3 = 0, subdiv1 = 2, subdiv2 = 0 } = {}) {
  const w1 = (((clocksPerPrimary & 255) << 24) | ((barAccent1 & 255) << 16) | ((barAccent2 & 255) << 8) | (barAccent3 & 255)) >>> 0;
  const w2 = (((subdiv1 & 255) << 24) | ((subdiv2 & 255) << 16)) >>> 0;
  return flexPacket(group, 0, 1, 0, 0x00, 0x02, w1, w2, 0);
}

// M2-104-UM Tonic letter codes: 1=A, 2=B, 3=C, 4=D, 5=E, 6=F, 7=G.
const LETTER_CODE = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7 };
// Major key signatures by pitch class 0..11: [tonicCode, signedSharpsFlats]
const MAJOR_KEYS = [
  [3, 0],  // C
  [4, -5], // Db
  [4, 2],  // D
  [5, -3], // Eb
  [5, 4],  // E
  [6, -1], // F
  [6, 6],  // F#
  [7, 1],  // G
  [1, -4], // Ab
  [1, 3],  // A
  [2, -2], // Bb
  [2, 5]   // B
];
const MINOR_KEYS = [
  [3, -3], // Cm
  [3, 4],  // C#m
  [4, -1], // Dm
  [5, -6], // Ebm
  [5, 1],  // Em
  [6, -4], // Fm
  [6, 3],  // F#m
  [7, -2], // Gm
  [7, 5],  // G#m
  [1, 0],  // Am
  [2, -5], // Bbm
  [2, 2]   // Bm
];

// Status Bank 0x00, Status 0x05: Set Key Signature.
function flexKeySignature(root = 0, mode = 'major', { group = 0 } = {}) {
  const minorish = ['minor', 'dorian', 'phrygian', 'harmonic-minor', 'locrian'].includes(mode);
  const [tonic, sf] = (minorish ? MINOR_KEYS : MAJOR_KEYS)[((root % 12) + 12) % 12];
  const byte0 = (((sf & 0x0f) << 4) | (tonic & 0x0f)) & 0xff;
  return flexPacket(group, 0, 1, 0, 0x00, 0x05, (byte0 << 24) >>> 0, 0, 0);
}

// M2-104-UM Table 4.4.7 Chord Types.
function parseChordQuality(suffix) {
  const s = (suffix || '').trim();
  if (!s || s === 'maj') return 0x01;
  if (s === '6' || s === 'maj6') return 0x02;
  if (s === 'maj7' || s === 'M7') return 0x03;
  if (s === 'maj9' || s === 'M9') return 0x04;
  if (s === 'maj11') return 0x05;
  if (s === 'maj13') return 0x06;
  if (s === 'm' || s === 'min') return 0x07;
  if (s === 'm6' || s === 'min6') return 0x08;
  if (s === 'm7' || s === 'min7') return 0x09;
  if (s === 'm9' || s === 'min9') return 0x0a;
  if (s === 'm11') return 0x0b;
  if (s === 'm13') return 0x0c;
  if (s === '7') return 0x0d;
  if (s === '9') return 0x0e;
  if (s === '11') return 0x0f;
  if (s === '13') return 0x10;
  if (s === 'aug' || s === '+' || s === '+maj7') return 0x11;
  if (s === 'aug7' || s === '+7') return 0x12;
  if (s === 'dim' || s === '°') return 0x13;
  if (s === 'dim7' || s === '°7') return 0x14;
  if (s === 'm7b5' || s === 'ø' || s === 'ø7') return 0x15;
  if (s === 'm(maj7)') return 0x16;
  if (s === 'sus2') return 0x19;
  if (s === 'sus4' || s === 'sus') return 0x1a;
  if (s === '7sus4') return 0x1b;
  if (s.startsWith('7')) return 0x0d; // altered dominants such as 7♭9
  return s.startsWith('m') && !s.startsWith('maj') ? 0x07 : 0x01;
}

function parseNoteTonic(str) {
  const match = /^([A-G])([#♯b♭]?)(.*)$/.exec((str || '').trim());
  if (!match) return { tonic: 3, sf: 0, rest: '' };
  const tonic = LETTER_CODE[match[1]] ?? 3;
  const sf = (match[2] === '#' || match[2] === '♯') ? 1 : (match[2] === 'b' || match[2] === '♭') ? -1 : 0;
  return { tonic, sf, rest: match[3] || '' };
}

// Status Bank 0x00, Status 0x06: Set Chord Name.
function flexChordName(chordString, { group = 0 } = {}) {
  const [mainPart, bassPart] = String(chordString || 'C').split('/');
  const main = parseNoteTonic(mainPart);
  const chordType = parseChordQuality(main.rest);
  const tonicByte = (((main.sf & 0x0f) << 4) | (main.tonic & 0x0f)) & 0xff;
  const w1 = ((tonicByte << 24) | ((chordType & 0xff) << 16)) >>> 0;
  let w3 = 0;
  if (bassPart) {
    const bass = parseNoteTonic(bassPart);
    const bassByte = (((bass.sf & 0x0f) << 4) | (bass.tonic & 0x0f)) & 0xff;
    w3 = (bassByte << 24) >>> 0;
  }
  return flexPacket(group, 0, 1, 0, 0x00, 0x06, w1, 0, w3);
}

// Status Bank 0x01 (Metadata Text) / 0x02 (Performance Text): UTF-8, up to 12 bytes per packet.
function flexText(statusBank, status, text, { group = 0, channel = 0, groupAddressed = true } = {}) {
  const bytes = Array.from(Buffer.from(String(text || ''), 'utf8'));
  const addrs = groupAddressed ? 1 : 0;
  const ch = groupAddressed ? 0 : (channel & 15);
  const packets = [];
  const totalChunks = Math.max(1, Math.ceil(bytes.length / 12));
  for (let i = 0; i < totalChunks; i++) {
    const slice = bytes.slice(i * 12, i * 12 + 12);
    while (slice.length < 12) slice.push(0);
    const form = totalChunks === 1 ? 0 : (i === 0 ? 1 : i === totalChunks - 1 ? 3 : 2);
    const w1 = ((slice[0] << 24) | (slice[1] << 16) | (slice[2] << 8) | slice[3]) >>> 0;
    const w2 = ((slice[4] << 24) | (slice[5] << 16) | (slice[6] << 8) | slice[7]) >>> 0;
    const w3 = ((slice[8] << 24) | (slice[9] << 16) | (slice[10] << 8) | slice[11]) >>> 0;
    packets.push(flexPacket(group, form, addrs, ch, statusBank, status, w1, w2, w3));
  }
  return packets;
}

// MIDI Assistive Text (text for speech or braille) is still being drafted by the MIDI
// Association and has no assigned status yet. Until it does, use "unknown performance text".
const ASSISTIVE_TEXT = Object.freeze({ bank: 0x02, status: 0x00 });

const flex = Object.freeze({
  assistiveText: (text, opts) => flexText(ASSISTIVE_TEXT.bank, ASSISTIVE_TEXT.status, text, opts),
  tempo: flexTempo,
  timeSignature: flexTimeSignature,
  metronome: flexMetronome,
  keySignature: flexKeySignature,
  chordName: flexChordName,
  projectName: (text, opts) => flexText(0x01, 0x01, text, opts),
  compositionName: (text, opts) => flexText(0x01, 0x02, text, opts),
  clipName: (text, opts) => flexText(0x01, 0x03, text, opts),
  composerName: (text, opts) => flexText(0x01, 0x05, text, opts),
  textEvent: (text, opts) => flexText(0x01, 0x00, text, opts),
  lyric: (text, opts) => flexText(0x02, 0x01, text, opts)
});

// ---------- MIDI 2.0 Piano Profile Mock Generator ----------

const SOFT_EMOTIONS = new Set(['sadness', 'fear', 'trust']);
const LEGATO_GENRES = new Set(['ambient', 'galant', 'waltz', 'jazz', 'bossa', 'pop', 'minimal']);

class PianoProfileGenerator {
  constructor({ group = 0 } = {}) {
    this.group = group & 15;
    this.sustain = 0;
    this.softPedal = 0;
    this.sostenuto = 0;
  }

  pedalChannels(mpe) {
    // In MPE Lower Zone, Zone-level pedals go on Master Channel 0.
    // In non-MPE mode, send to melody (0) and harmony (2) channels.
    return mpe ? [0] : [0, 2];
  }

  onPhraseStart({ genre, emotion, energy, mpe }) {
    const packets = [];
    const soft = clamp((SOFT_EMOTIONS.has(emotion) ? 0.55 : 0.15) + (1 - energy) * 0.35, 0, 0.9);
    const damper = LEGATO_GENRES.has(genre) ? clamp(0.62 + (1 - energy) * 0.24, 0.45, 0.92) : clamp(0.2 + (1 - energy) * 0.35, 0.1, 0.6);
    this.softPedal = soft;
    this.sustain = damper;
    for (const channel of this.pedalChannels(mpe)) {
      packets.push(ump.controlChange(67, soft, { group: this.group, channel }));
      packets.push(ump.controlChange(64, damper, { group: this.group, channel }));
    }
    return packets;
  }

  // Smooth half-pedaling damper lift & re-press at chord/bar changes so harmonies stay clean.
  onBarChange({ barIdx, genre, emotion, energy, mpe }) {
    const packets = [];
    const legato = LEGATO_GENRES.has(genre);
    const targetDamper = legato ? clamp(0.68 + (1 - energy) * 0.22, 0.5, 0.94) : clamp(0.25 + (1 - energy) * 0.3, 0.12, 0.65);
    const halfLift = clamp(targetDamper * 0.18, 0.04, 0.22);
    const targetSoft = clamp((SOFT_EMOTIONS.has(emotion) ? 0.55 : 0.12) + (1 - energy) * 0.32, 0, 0.9);
    const useSostenuto = legato && barIdx % 4 === 0 && energy < 0.65;
    this.sustain = targetDamper;
    this.softPedal = targetSoft;
    this.sostenuto = useSostenuto ? 0.85 : 0;

    for (const channel of this.pedalChannels(mpe)) {
      // Half-pedal clear then re-engage with continuous 32-bit CC 64.
      packets.push(ump.controlChange(64, halfLift, { group: this.group, channel }));
      packets.push(ump.controlChange(64, targetDamper, { group: this.group, channel }));
      packets.push(ump.controlChange(67, targetSoft, { group: this.group, channel }));
      packets.push(ump.controlChange(66, this.sostenuto, { group: this.group, channel }));
    }
    return packets;
  }

  // Per-note piano articulation (hammer weight, damper resonance/release time) before Note On.
  noteArticulation(event, { channel, energy = 0.5, tension = 0.4 } = {}) {
    if (event.part === 'percussion') return [];
    const releaseTime = clamp(0.42 + (1 - energy) * 0.35 + (event.part === 'harmony' ? 0.12 : 0), 0.15, 0.95);
    const hammerWeight = clamp(0.45 + event.velocity * 0.45 + tension * 0.1, 0.1, 1.0);
    return [
      ump.perNoteController(event.pitch, PNRC_RELEASE_TIME, releaseTime, { group: this.group, channel, registered: true }),
      ump.perNoteController(event.pitch, PNRC_VOLUME, hammerWeight, { group: this.group, channel, registered: true })
    ];
  }

  // Profile-specific attribute for piano Note On (when not overridden by Pitch 7.9 microtonal detune).
  noteAttribute(event, { energy = 0.5 } = {}) {
    // Upper byte: strike articulation (0=normal, 1=staccato, 2=legato, 3=accent); lower byte: damper position 0..255.
    const art = event.velocity > 0.82 ? 3 : (event.duration ?? 0.5) < 0.35 ? 1 : (event.duration ?? 0.5) > 1.2 ? 2 : 0;
    const damperByte = Math.round(clamp(this.sustain * 255, 0, 255));
    return { attributeType: ATTR_PROFILE_SPECIFIC, attribute: ((art & 0xff) << 8) | (damperByte & 0xff) };
  }

  releaseVelocity(event, { energy = 0.5 } = {}) {
    return clamp(0.2 + event.velocity * 0.4 + energy * 0.25, 0.08, 0.95);
  }

  releasePedals({ mpe }) {
    const packets = [];
    this.sustain = 0;
    this.softPedal = 0;
    this.sostenuto = 0;
    for (const channel of this.pedalChannels(mpe)) {
      packets.push(ump.controlChange(64, 0, { group: this.group, channel }));
      packets.push(ump.controlChange(66, 0, { group: this.group, channel }));
      packets.push(ump.controlChange(67, 0, { group: this.group, channel }));
    }
    return packets;
  }
}

// ---------- MIDI 2.0 Drum / Percussion Profile Mock Generator ----------

const GENRE_DRUM_KIT = {
  jazz: 32, bossa: 40, galant: 48, waltz: 48, ambient: 40,
  techno: 24, house: 24, trap: 25, dnb: 24, synthwave: 25, garage: 25, chiptune: 24,
  'boom-bap': 16, rock: 16, funk: 8, reggae: 8, afrobeat: 8, latin: 8, pop: 0, minimal: 24
};

// Realistic stereo pan, natural decay, stick brightness, and articulation zone per GM drum note.
const DRUM_PIECES = {
  35: { pan: 0.50, decay: 0.34, bright: 0.30, zone: 0x10 }, // Acoustic Bass Drum
  36: { pan: 0.50, decay: 0.28, bright: 0.35, zone: 0x10 }, // Bass Drum 1
  37: { pan: 0.44, decay: 0.16, bright: 0.72, zone: 0x21 }, // Side Stick (rim)
  38: { pan: 0.46, decay: 0.32, bright: 0.58, zone: 0x20 }, // Acoustic Snare
  39: { pan: 0.55, decay: 0.26, bright: 0.68, zone: 0x22 }, // Hand Clap
  40: { pan: 0.46, decay: 0.35, bright: 0.64, zone: 0x21 }, // Electric Snare
  41: { pan: 0.72, decay: 0.52, bright: 0.36, zone: 0x30 }, // Low Floor Tom
  42: { pan: 0.30, decay: 0.14, bright: 0.66, zone: 0x40, chokes: 46 }, // Closed Hi-Hat
  43: { pan: 0.68, decay: 0.48, bright: 0.40, zone: 0x30 }, // High Floor Tom
  44: { pan: 0.30, decay: 0.18, bright: 0.55, zone: 0x41, chokes: 46 }, // Pedal Hi-Hat
  45: { pan: 0.58, decay: 0.44, bright: 0.45, zone: 0x30 }, // Low Tom
  46: { pan: 0.30, decay: 0.78, bright: 0.76, zone: 0x42 }, // Open Hi-Hat
  47: { pan: 0.52, decay: 0.40, bright: 0.48, zone: 0x30 }, // Low-Mid Tom
  48: { pan: 0.42, decay: 0.38, bright: 0.52, zone: 0x30 }, // Hi-Mid Tom
  49: { pan: 0.22, decay: 0.90, bright: 0.84, zone: 0x50 }, // Crash Cymbal 1
  50: { pan: 0.38, decay: 0.34, bright: 0.56, zone: 0x30 }, // High Tom
  51: { pan: 0.70, decay: 0.82, bright: 0.74, zone: 0x51 }, // Ride Cymbal 1
  53: { pan: 0.70, decay: 0.65, bright: 0.88, zone: 0x52 }, // Ride Bell
  54: { pan: 0.62, decay: 0.24, bright: 0.80, zone: 0x60 }, // Tambourine
  56: { pan: 0.36, decay: 0.28, bright: 0.78, zone: 0x61 }, // Cowbell
  57: { pan: 0.78, decay: 0.92, bright: 0.82, zone: 0x50 }  // Crash Cymbal 2
};

class DrumProfileGenerator {
  constructor({ group = 0, channel = 9 } = {}) {
    this.group = group & 15;
    this.channel = channel & 15;
    this.openHatRinging = false;
    this.hitCounter = 0;
    this.lastKit = -1;
  }

  onPhraseStart({ genre }) {
    const kit = GENRE_DRUM_KIT[genre] ?? 0;
    if (kit === this.lastKit) return [];
    this.lastKit = kit;
    return [ump.programChange(kit, { group: this.group, channel: this.channel })];
  }

  onDrumHit(event, { energy = 0.5, tension = 0.4 } = {}) {
    const packets = [];
    const pitch = event.pitch & 127;
    const spec = DRUM_PIECES[pitch] ?? {
      pan: clamp(0.25 + ((pitch * 17) % 50) / 100, 0.2, 0.8),
      decay: 0.35,
      bright: 0.55,
      zone: 0x60
    };
    const n = ++this.hitCounter;
    // Deterministic subtle organic variation per strike (stick position & pitch).
    const jitter = Math.sin(n * 2.39996 + pitch * 0.7) * 0.5; // -0.5..+0.5

    // Choke ringing open hi-hat with MIDI 2.0 Poly Pressure before closed/pedal hat.
    if (spec.chokes === 46 && this.openHatRinging) {
      packets.push(ump.polyPressure(46, 0.92, { group: this.group, channel: this.channel }));
      this.openHatRinging = false;
    }
    if (pitch === 46) this.openHatRinging = true;

    const pan = clamp(spec.pan + jitter * 0.04, 0.05, 0.95);
    const timbre = clamp(spec.bright + (event.velocity - 0.5) * 0.25 + jitter * 0.08 + tension * 0.06, 0.05, 0.98);
    const decay = clamp(spec.decay + (1 - energy) * 0.08 + jitter * 0.05, 0.05, 0.98);
    // Subtle +/- 12 cents organic drum pitch shift (normalized to +/- 24 semitones).
    const pitchShiftNorm = clamp(((event.velocity - 0.5) * 0.12 + jitter * 0.14) / 24, -1, 1);

    packets.push(ump.perNoteManagement(pitch, { group: this.group, channel: this.channel, reset: true }));
    packets.push(ump.perNoteController(pitch, PNRC_PAN, pan, { group: this.group, channel: this.channel, registered: true }));
    packets.push(ump.perNoteController(pitch, PNRC_TIMBRE, timbre, { group: this.group, channel: this.channel, registered: true }));
    packets.push(ump.perNoteController(pitch, PNRC_RELEASE_TIME, decay, { group: this.group, channel: this.channel, registered: true }));
    packets.push(ump.perNotePitchBend(pitch, pitchShiftNorm, { group: this.group, channel: this.channel }));

    // Profile-Specific Attribute (0x02): upper byte = drum zone/articulation, lower byte = stick tightness.
    const tightness = Math.round(clamp((1 - decay) * 255, 0, 255));
    const attribute = ((spec.zone & 0xff) << 8) | (tightness & 0xff);
    packets.push(ump.noteOn(pitch, {
      group: this.group,
      channel: this.channel,
      velocity: event.velocity,
      attributeType: ATTR_PROFILE_SPECIFIC,
      attribute
    }));

    return packets;
  }

  reset() {
    this.openHatRinging = false;
    this.lastKit = -1;
  }
}

module.exports = {
  flex,
  flexPacket,
  ASSISTIVE_TEXT,
  PianoProfileGenerator,
  DrumProfileGenerator,
  ATTR_PROFILE_SPECIFIC,
  PNRC_PAN,
  PNRC_TIMBRE,
  PNRC_RELEASE_TIME,
  PNRC_VOLUME
};
