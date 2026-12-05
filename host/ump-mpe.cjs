'use strict';

// MIDI 2.0 UMP (MT=4, 64-bit Channel Voice) builders and MPE Lower Zone voice allocator.
// Follows MIDI 2.0 M2-104-UM and MPE RP-053 specifications.

const MAX32 = 0xffffffff;
const PITCH_CENTER = 0x80000000;
const ATTR_NONE = 0x00;
const ATTR_PITCH_7_9 = 0x03;

// Registered Per-Note Controller indices (MIDI 2.0 M2-104-UM Table 4.2.10)
const PNRC_MODULATION = 0x01;
const PNRC_TIMBRE = 74; // Sound Controller 5, Brightness (3 is Pitch 7.25)

// Standard MPE Lower Zone: Master = ch 0 (MIDI ch 1), Members = ch 1..8 (MIDI ch 2..9),
// leaving ch 9 (MIDI ch 10) free for GM percussion outside the MPE zone.
const DEFAULT_MEMBER_CHANNELS = 8;
const DEFAULT_MPE_BEND_RANGE = 48;
const DEFAULT_MASTER_BEND_RANGE = 2;
const PER_NOTE_BEND_RANGE = 24;
const PERCUSSION_CHANNEL = 9;

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

function toUint16(normalized) {
  return Math.round(clamp(normalized, 0, 1) * 0xffff);
}

function toUint32(normalized) {
  return Math.round(clamp(normalized, 0, 1) * MAX32) >>> 0;
}

function toPitch32(normalized) {
  const v = clamp(normalized, -1, 1);
  return Math.round(PITCH_CENTER + v * (v < 0 ? 0x80000000 : 0x7fffffff)) >>> 0;
}

// MIDI 2.0 Pitch 7.9: 7-bit semitone (0..127) + 9-bit fractional semitone (0..511, 1/512 semitone).
function encodePitch79(note, detuneCents = 0) {
  const semitones = clamp(note + detuneCents / 100, 0, 127 + 511 / 512);
  return clamp(Math.round(semitones * 512), 0, 0xffff);
}

function ump4(group, status, channel, a, b, data) {
  const w0 = (0x40000000 | ((group & 15) << 24) | ((status & 15) << 20) | ((channel & 15) << 16) | ((a & 255) << 8) | (b & 255)) >>> 0;
  return [w0, data >>> 0];
}

const ump = Object.freeze({
  noteOn(note, { group = 0, channel = 0, velocity = 0.5, velocity16, detune = 0, attributeType, attribute } = {}) {
    const vel = velocity16 !== undefined ? clamp(Math.round(velocity16), 0, 0xffff) : Math.max(1, toUint16(velocity));
    const microtonal = Number.isFinite(detune) && Math.abs(detune) > 0.05;
    const attrType = microtonal ? ATTR_PITCH_7_9 : (attributeType ?? ATTR_NONE);
    const attrData = microtonal ? encodePitch79(note, detune) : (attribute ?? 0);
    return ump4(group, 0x9, channel, note & 127, attrType & 255, ((vel & 0xffff) << 16) | (attrData & 0xffff));
  },
  noteOff(note, { group = 0, channel = 0, velocity = 0.25, velocity16 } = {}) {
    const vel = velocity16 !== undefined ? clamp(Math.round(velocity16), 0, 0xffff) : toUint16(velocity);
    return ump4(group, 0x8, channel, note & 127, ATTR_NONE, (vel & 0xffff) << 16);
  },
  polyPressure(note, value, { group = 0, channel = 0 } = {}) {
    return ump4(group, 0xa, channel, note & 127, 0, toUint32(value));
  },
  controlChange(cc, value, { group = 0, channel = 0 } = {}) {
    return ump4(group, 0xb, channel, cc & 127, 0, toUint32(value));
  },
  programChange(program, { group = 0, channel = 0, bank } = {}) {
    const hasBank = bank !== undefined;
    const bankMsb = hasBank ? (bank >> 7) & 127 : 0;
    const bankLsb = hasBank ? bank & 127 : 0;
    return ump4(group, 0xc, channel, 0, hasBank ? 1 : 0, (((program & 127) << 24) | (bankMsb << 8) | bankLsb) >>> 0);
  },
  channelPressure(value, { group = 0, channel = 0 } = {}) {
    return ump4(group, 0xd, channel, 0, 0, toUint32(value));
  },
  pitchBend(normalized, { group = 0, channel = 0 } = {}) {
    return ump4(group, 0xe, channel, 0, 0, toPitch32(normalized));
  },
  registeredController(bank, index, value32, { group = 0, channel = 0 } = {}) {
    return ump4(group, 0x2, channel, bank & 127, index & 127, value32 >>> 0);
  },
  perNotePitchBend(note, normalized, { group = 0, channel = 0 } = {}) {
    return ump4(group, 0x6, channel, note & 127, 0, toPitch32(normalized));
  },
  perNoteController(note, index, value, { group = 0, channel = 0, registered = true } = {}) {
    return ump4(group, registered ? 0x0 : 0x1, channel, note & 127, index & 255, toUint32(value));
  },
  perNoteManagement(note, { group = 0, channel = 0, detach = false, reset = false } = {}) {
    return ump4(group, 0xf, channel, note & 127, (detach ? 2 : 0) | (reset ? 1 : 0), 0);
  }
});

// Musical timbre baseline per part (0..1) shaped by note velocity, intensity and bar tension.
function computeTimbre(event, context = {}) {
  const base = event.part === 'melody' ? 0.56 : event.part === 'harmony' ? 0.44 : 0.32;
  const energy = context.energy ?? 0.5;
  const intensity = context.intensity ?? 0.6;
  const tension = context.tension ?? 0.4;
  return clamp(base + (event.velocity - 0.5) * 0.25 + (energy - 0.5) * 0.16 + (intensity - 0.5) * 0.12 + (tension - 0.5) * 0.1, 0.05, 0.98);
}

class MPETranslator {
  constructor({
    mpe = true,
    group = 0,
    memberChannels = DEFAULT_MEMBER_CHANNELS,
    pitchBendRange = DEFAULT_MPE_BEND_RANGE,
    masterPitchBendRange = DEFAULT_MASTER_BEND_RANGE
  } = {}) {
    this.mpe = Boolean(mpe);
    this.group = group & 15;
    this.memberChannels = clamp(Math.floor(memberChannels), 1, 14);
    this.pitchBendRange = pitchBendRange;
    this.masterPitchBendRange = masterPitchBendRange;
    this.voices = new Map(); // eventId -> Voice
    this.memberOwner = new Map(); // channel (1..memberChannels) -> eventId
    this.lastUsed = new Map(); // channel -> monotonic counter for LRU reuse
    this.useCounter = 0;
  }

  get activeCount() {
    return this.voices.size;
  }

  // Emit MPE Configuration Message (RPN 0/6), Pitch Bend Sensitivity (RPN 0/0)
  // and Per-Note Pitch Bend Sensitivity (RPN 0/7).
  configure() {
    const group = this.group;
    const packets = [];
    const members = this.mpe ? this.memberChannels : 0;
    // Lower Zone MCM on Master Channel 0: MSB = number of member channels (0 disables MPE).
    packets.push(ump.registeredController(0, 6, (members & 127) << 25, { group, channel: 0 }));
    if (this.mpe) {
      // Master channel pitch bend sensitivity (default +/- 2 semitones).
      packets.push(ump.registeredController(0, 0, (this.masterPitchBendRange & 127) << 25, { group, channel: 0 }));
      // Member channels pitch bend sensitivity (default +/- 48 semitones per MPE spec).
      for (let ch = 1; ch <= this.memberChannels; ch++) {
        packets.push(ump.registeredController(0, 0, (this.pitchBendRange & 127) << 25, { group, channel: ch }));
      }
    }
    // Declare the per-note bend range wherever per-note bend is used: in MPE mode only the drum channel.
    const perNoteChannels = this.mpe ? [PERCUSSION_CHANNEL] : Array.from({ length: 16 }, (_, ch) => ch);
    for (const channel of perNoteChannels) {
      packets.push(ump.registeredController(0, 7, (PER_NOTE_BEND_RANGE << 25) >>> 0, { group, channel }));
    }
    return packets;
  }

  setMpe(enabled) {
    const next = Boolean(enabled);
    if (next === this.mpe) return [];
    const packets = this.releaseAll();
    this.mpe = next;
    packets.push(...this.configure());
    return packets;
  }

  allocateMemberChannel() {
    let bestFree = -1;
    let bestFreeStamp = Infinity;
    for (let ch = 1; ch <= this.memberChannels; ch++) {
      if (!this.memberOwner.has(ch)) {
        const stamp = this.lastUsed.get(ch) ?? -1;
        if (stamp < bestFreeStamp) {
          bestFreeStamp = stamp;
          bestFree = ch;
        }
      }
    }
    if (bestFree !== -1) return { channel: bestFree, stolen: null };

    // All member channels busy: steal the oldest sounding voice.
    let oldestChannel = 1;
    let oldestStamp = Infinity;
    for (let ch = 1; ch <= this.memberChannels; ch++) {
      const stamp = this.lastUsed.get(ch) ?? 0;
      if (stamp < oldestStamp) {
        oldestStamp = stamp;
        oldestChannel = ch;
      }
    }
    const stolenId = this.memberOwner.get(oldestChannel);
    const stolen = stolenId ? this.voices.get(stolenId) : null;
    if (stolen) {
      this.voices.delete(stolen.id);
      this.memberOwner.delete(oldestChannel);
    }
    return { channel: oldestChannel, stolen };
  }

  noteOn(event, context = {}) {
    const packets = [];
    const group = this.group;
    const isPercussion = event.part === 'percussion' || event.channel === 10;
    const detune = Number.isFinite(event.detune) ? event.detune : 0;
    const timbre = computeTimbre(event, context);
    const nowMs = context.nowMs ?? Date.now();
    const durationMs = Math.max(40, (event.duration ?? 0.5) * (60000 / (context.tempo ?? 120)));

    let channel;
    let usesMpe = false;

    if (this.mpe && !isPercussion) {
      usesMpe = true;
      const { channel: allocated, stolen } = this.allocateMemberChannel();
      if (stolen) {
        packets.push(ump.noteOff(stolen.pitch, { group, channel: stolen.channel, velocity: 0.25 }));
      }
      channel = allocated;
      this.memberOwner.set(channel, event.id);
      this.lastUsed.set(channel, ++this.useCounter);

      // MPE spec: send initial Pitch Bend, CC 74 (Timbre), and Channel Pressure before Note On.
      // Detune travels in the Note On's Pitch 7.9 attribute, so bend starts at centre.
      packets.push(ump.pitchBend(0, { group, channel }));
      packets.push(ump.controlChange(74, timbre, { group, channel }));
      packets.push(ump.channelPressure(clamp(event.velocity * 0.25, 0, 1), { group, channel }));
    } else {
      channel = isPercussion ? PERCUSSION_CHANNEL : clamp((event.channel ?? 1) - 1, 0, 15);
      // Release any prior voice occupying the same (channel, pitch) in non-MPE mode.
      for (const [id, existing] of this.voices) {
        if (!existing.usesMpe && existing.channel === channel && existing.pitch === event.pitch) {
          this.voices.delete(id);
          packets.push(ump.noteOff(existing.pitch, { group, channel, velocity: 0.25 }));
        }
      }
      if (!isPercussion) {
        // Native MIDI 2.0 per-note controllers (without needing MPE channel rotation).
        packets.push(ump.perNoteManagement(event.pitch, { group, channel, reset: true }));
        packets.push(ump.perNoteController(event.pitch, PNRC_TIMBRE, timbre, { group, channel, registered: true }));
      }
    }

    if (isPercussion && context.drumProfile) {
      packets.push(...context.drumProfile.onDrumHit(event, context));
    } else {
      let extraAttr = {};
      if (!isPercussion && context.pianoProfile) {
        packets.push(...context.pianoProfile.noteArticulation(event, { channel, energy: context.energy, tension: context.tension }));
        extraAttr = context.pianoProfile.noteAttribute(event, { energy: context.energy });
      }
      packets.push(ump.noteOn(event.pitch, { group, channel, velocity: event.velocity, detune, ...extraAttr }));
    }

    this.voices.set(event.id, {
      id: event.id,
      pitch: event.pitch,
      part: event.part,
      channel,
      usesMpe,
      isPercussion,
      detune,
      timbre,
      velocity: event.velocity,
      startedAt: nowMs,
      durationMs,
      phase: (event.pitch * 0.73) % (Math.PI * 2)
    });

    return packets;
  }

  noteOff(eventId, releaseVelocity) {
    const voice = this.voices.get(eventId);
    if (!voice) return [];
    this.voices.delete(eventId);
    if (voice.usesMpe && this.memberOwner.get(voice.channel) === eventId) {
      this.memberOwner.delete(voice.channel);
    }
    const vel = releaseVelocity ?? clamp(voice.velocity * 0.65, 0.1, 0.9);
    const packets = [ump.noteOff(voice.pitch, { group: this.group, channel: voice.channel, velocity: vel })];
    if (!voice.usesMpe && !voice.isPercussion) {
      packets.push(ump.perNoteManagement(voice.pitch, { group: this.group, channel: voice.channel, detach: true }));
    }
    return packets;
  }

  programChange(midiChannel1Based, program) {
    const ch = clamp(midiChannel1Based - 1, 0, 15);
    if (this.mpe) {
      // In MPE Lower Zone, Program Change goes to Master Channel 0 (not individual member channels).
      if (ch === PERCUSSION_CHANNEL) return [ump.programChange(program, { group: this.group, channel: PERCUSSION_CHANNEL })];
      if (ch !== 0) return [];
      return [ump.programChange(program, { group: this.group, channel: 0 })];
    }
    return [ump.programChange(program, { group: this.group, channel: ch })];
  }

  // Smooth expressive modulation for sustained notes (vibrato, pressure swell, timbre shimmer).
  expressionTick(nowMs, context = {}) {
    const packets = [];
    const group = this.group;
    const energy = context.energy ?? 0.5;
    const intensity = context.intensity ?? 0.6;
    const tension = context.tension ?? 0.4;

    for (const voice of this.voices.values()) {
      if (voice.isPercussion) continue;
      const elapsed = nowMs - voice.startedAt;
      // Only modulate notes that sustain beyond a quick transient.
      if (elapsed < 75 || voice.durationMs < 220) continue;

      const progress = clamp(elapsed / voice.durationMs, 0, 1);
      // Smooth arch envelope: rises cleanly after attack, eases before release.
      const env = Math.sin(progress * Math.PI);
      const sec = elapsed / 1000;

      // Expressive aftertouch / pressure swell.
      const pressure = clamp(voice.velocity * (0.18 + env * (0.35 + intensity * 0.35 + tension * 0.15)), 0, 1);
      // Gentle timbre shimmer.
      const timbre = clamp(voice.timbre + env * 0.12 * (0.5 + energy * 0.5) * Math.sin(sec * 2.2 + voice.phase), 0.02, 0.98);
      // Subtle musical vibrato on sustained melody notes (0..22 cents).
      const vibratoRamp = clamp((elapsed - 140) / 320, 0, 1);
      const vibratoCents = voice.part === 'melody' ? Math.sin(sec * 5.2 * Math.PI * 2 + voice.phase) * (8 + intensity * 14) * vibratoRamp : 0;

      if (voice.usesMpe) {
        packets.push(ump.channelPressure(pressure, { group, channel: voice.channel }));
        packets.push(ump.controlChange(74, timbre, { group, channel: voice.channel }));
        if (Math.abs(vibratoCents) > 0.05) {
          const bendNorm = clamp(vibratoCents / 100 / this.pitchBendRange, -1, 1);
          packets.push(ump.pitchBend(bendNorm, { group, channel: voice.channel }));
        }
      } else {
        packets.push(ump.polyPressure(voice.pitch, pressure, { group, channel: voice.channel }));
        packets.push(ump.perNoteController(voice.pitch, PNRC_TIMBRE, timbre, { group, channel: voice.channel, registered: true }));
        if (Math.abs(vibratoCents) > 0.05) {
          const bendNorm = clamp(vibratoCents / 100 / PER_NOTE_BEND_RANGE, -1, 1);
          packets.push(ump.perNotePitchBend(voice.pitch, bendNorm, { group, channel: voice.channel }));
          packets.push(ump.perNoteController(voice.pitch, PNRC_MODULATION, clamp(vibratoRamp * intensity * 0.6, 0, 1), { group, channel: voice.channel, registered: true }));
        }
      }
    }

    return packets;
  }

  releaseAll() {
    const packets = [];
    for (const voice of this.voices.values()) {
      packets.push(ump.noteOff(voice.pitch, { group: this.group, channel: voice.channel, velocity: 0.2 }));
      if (!voice.usesMpe && !voice.isPercussion) {
        packets.push(ump.perNoteManagement(voice.pitch, { group: this.group, channel: voice.channel, detach: true }));
      }
    }
    this.voices.clear();
    this.memberOwner.clear();
    return packets;
  }
}

module.exports = {
  ump,
  MPETranslator,
  encodePitch79,
  toUint16,
  toUint32,
  toPitch32,
  ATTR_NONE,
  ATTR_PITCH_7_9,
  PNRC_MODULATION,
  PNRC_TIMBRE,
  DEFAULT_MEMBER_CHANNELS,
  DEFAULT_MPE_BEND_RANGE,
  PER_NOTE_BEND_RANGE,
  PERCUSSION_CHANNEL
};
