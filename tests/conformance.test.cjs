'use strict';

// Conformance of everything the mock instrument broadcasts against MIDI 2.0.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { validateUMP } = require('../shared/protocol.cjs');
const { ump, MPETranslator, encodePitch79, toUint16, toUint32, toPitch32 } = require('../host/ump-mpe.cjs');
const { flex, PianoProfileGenerator, DrumProfileGenerator } = require('../host/ump-profiles.cjs');
const { MockInstrument } = require('../host/mock-instrument.cjs');
const { decode, collectText, NoteTracker, RPNC } = require('./ump-spec.cjs');

let lib, composer;
test.before(async () => {
  lib = await import(pathToFileURL(path.join(__dirname, '../lib/midi2.js')).href);
  composer = await import(pathToFileURL(path.join(__dirname, '../host/composer/index.js')).href);
});

const all = packets => packets.map(decode);
const note = (extra = {}) => ({ id: 'a', part: 'melody', channel: 1, pitch: 60, velocity: 0.7, duration: 2, ...extra });
const rpns = (messages, index) => messages.filter(m => m.type === 'rpn' && m.bank === 0 && m.index === index);

// ---------- Channel voice builders ----------

test('every builder matches the library encoder word for word, on every group and channel', () => {
  for (let group = 0; group < 16; group++) {
    for (let channel = 0; channel < 16; channel++) {
      const o = { group, channel };
      const pairs = [
        [ump.noteOn(61, { ...o, velocity: 0.5 }), lib.packets.noteOn(61, { ...o, velocity: 0.5 })],
        [ump.noteOff(61, { ...o, velocity: 0.25 }), lib.packets.noteOff(61, { ...o, velocity: 0.25 })],
        [ump.polyPressure(61, 0.3, o), lib.packets.polyPressure(61, 0.3, o)],
        [ump.controlChange(74, 0.4, o), lib.packets.controlChange(74, 0.4, o)],
        [ump.programChange(5, o), lib.packets.programChange(5, o)],
        [ump.programChange(5, { ...o, bank: 12345 }), lib.packets.programChange(5, { ...o, bank: 12345 })],
        [ump.channelPressure(0.6, o), lib.packets.channelPressure(0.6, o)],
        [ump.pitchBend(-0.4, o), lib.packets.pitchBend(-0.4, o)],
        [ump.perNotePitchBend(61, 0.4, o), lib.packets.perNotePitchBend(61, 0.4, o)],
        [ump.perNoteController(61, 74, 0.7, o), lib.packets.perNoteController(61, 74, 0.7, o)],
        [ump.perNoteController(61, 200, 0.7, { ...o, registered: false }), lib.packets.perNoteController(61, 200, 0.7, { ...o, registered: false })],
        [ump.registeredController(0, 6, 0x10000000, o), lib.packets.registeredController(6, 0, { ...o, value32: 0x10000000 })],
        [ump.perNoteManagement(61, { ...o, detach: true }), lib.packets.perNoteManagement(61, { ...o, detach: true })],
        [ump.perNoteManagement(61, { ...o, reset: true }), lib.packets.perNoteManagement(61, { ...o, reset: true })]
      ];
      for (const [actual, expected] of pairs) {
        assert.deepEqual(actual, expected);
        assert.equal(decode(actual).group, group);
        assert.equal(decode(actual).channel, channel);
        validateUMP(actual);
      }
    }
  }
});

test('known channel voice packets have the exact specified bit layout', () => {
  assert.deepEqual(ump.noteOn(60, { velocity16: 0xffff }), [0x40903c00, 0xffff0000]);
  assert.deepEqual(ump.noteOff(60, { velocity16: 0x1234 }), [0x40803c00, 0x12340000]);
  assert.deepEqual(ump.noteOn(60, { group: 2, channel: 3, velocity16: 1, detune: 50 }), [0x42933c03, 0x00017900]);
  assert.deepEqual(ump.controlChange(64, 1), [0x40b04000, 0xffffffff]);
  assert.deepEqual(ump.pitchBend(0), [0x40e00000, 0x80000000]);
  assert.deepEqual(ump.programChange(10, { bank: 129 }), [0x40c00001, 0x0a000101]);
  assert.deepEqual(ump.registeredController(0, 6, 8 << 25), [0x40200006, 0x10000000]);
  assert.deepEqual(ump.perNoteManagement(60, { detach: true, reset: true }), [0x40f03c03, 0]);
});

test('value scaling reaches minimum, centre and maximum and clamps bad input', () => {
  assert.equal(toUint16(0), 0);
  assert.equal(toUint16(1), 0xffff);
  assert.equal(toUint32(0), 0);
  assert.equal(toUint32(1), 0xffffffff);
  assert.equal(toPitch32(-1), 0);
  assert.equal(toPitch32(0), 0x80000000);
  assert.equal(toPitch32(1), 0xffffffff);
  for (const bad of [NaN, Infinity, -5, undefined]) {
    assert.equal(toUint16(bad), 0);
    assert.equal(toUint32(bad), 0);
  }
  assert.equal(toUint32(7), 0xffffffff);
  assert.equal(toPitch32(7), 0xffffffff);
});

test('all 128 notes encode, and an audible note-on never has zero velocity', () => {
  for (let n = 0; n < 128; n++) {
    const on = decode(ump.noteOn(n, { velocity: 0 }));
    assert.equal(on.note, n);
    assert.ok(on.velocity >= 1);
  }
});

test('Pitch 7.9 is monotonic, saturates at its limits and is only attached to detuned notes', () => {
  assert.equal(encodePitch79(0, -100), 0);
  assert.equal(encodePitch79(127, 500), 0xffff);
  let previous = -1;
  for (let cents = -100; cents <= 100; cents++) {
    const value = encodePitch79(64, cents);
    assert.ok(value >= previous);
    assert.ok(Math.abs(value / 512 - (64 + cents / 100)) <= 1 / 1024);
    previous = value;
  }
  assert.equal(decode(ump.noteOn(64, { detune: 0 })).attributeType, 0);
  assert.equal(decode(ump.noteOn(64, { detune: -14 })).attributeType, 3);
});

// ---------- Registered controllers and MPE ----------

test('MPE configuration declares the zone and every bend range', () => {
  for (let members = 1; members <= 14; members++) {
    const messages = all(new MPETranslator({ mpe: true, memberChannels: members }).configure());
    assert.equal(messages[0].index, 6, 'MPE Configuration Message comes first');
    assert.equal(messages[0].channel, 0);
    assert.equal(messages[0].value, (members << 25) >>> 0);
    const ranges = new Map(rpns(messages, 0).map(m => [m.channel, m.value >>> 25]));
    assert.equal(ranges.get(0), 2);
    for (let ch = 1; ch <= members; ch++) assert.equal(ranges.get(ch), 48);
    assert.equal(ranges.size, members + 1);
  }
});

test('per-note pitch bend sensitivity (RPN 0/7) is declared wherever per-note bend is used', () => {
  const mpe = rpns(all(new MPETranslator({ mpe: true }).configure()), 7);
  assert.deepEqual(mpe.map(m => [m.channel, m.value >>> 25]), [[9, 24]], 'drum channel bends per note in MPE mode');
  const native = rpns(all(new MPETranslator({ mpe: false }).configure()), 7);
  assert.deepEqual(native.map(m => m.channel), Array.from({ length: 16 }, (_, i) => i));
  assert.ok(native.every(m => m.value === (24 << 25) >>> 0));
});

test('detune is applied once: by Pitch 7.9, with pitch bend left at centre', () => {
  for (const mpe of [true, false]) {
    const translator = new MPETranslator({ mpe });
    const messages = all(translator.noteOn(note({ detune: 31 }), { nowMs: 0 }));
    assert.equal(messages.find(m => m.type === 'noteon').attribute, encodePitch79(60, 31));
    for (const bend of messages.filter(m => m.type === 'bend' || m.type === 'pernotebend')) assert.equal(bend.value, 0x80000000);
  }
});

test('vibrato bend is relative to the tuned pitch, so its size ignores detune', () => {
  for (const mpe of [true, false]) {
    const bends = detune => {
      const translator = new MPETranslator({ mpe });
      translator.noteOn(note({ detune }), { nowMs: 0 });
      return all(translator.expressionTick(600, { tempo: 60 })).filter(m => m.type === 'bend' || m.type === 'pernotebend').map(m => m.value);
    };
    assert.equal(bends(0).length, 1);
    assert.deepEqual(bends(40), bends(0));
  }
});

test('MPE sends bend, timbre (CC 74) and pressure on the member channel before note on', () => {
  const messages = all(new MPETranslator().noteOn(note(), { nowMs: 0 }));
  assert.deepEqual(messages.map(m => m.type), ['bend', 'cc', 'channelpressure', 'noteon']);
  assert.equal(messages[1].index, 74);
  assert.equal(new Set(messages.map(m => m.channel)).size, 1);
});

test('native per-note mode uses Brightness (74), never Pitch 7.25, for timbre', () => {
  const translator = new MPETranslator({ mpe: false });
  const messages = all([...translator.noteOn(note(), { nowMs: 0 }), ...translator.expressionTick(600, {})]);
  const indices = new Set(messages.filter(m => m.type === 'registeredpernote').map(m => m.index));
  assert.ok(indices.has(RPNC.brightness));
  assert.ok(!indices.has(RPNC.pitch725));
});

test('a heavy random note stream stays balanced in both modes, including live MPE toggles', () => {
  const translator = new MPETranslator({ mpe: true, memberChannels: 3 });
  const tracker = new NoteTracker();
  const push = packets => all(packets).forEach(m => tracker.push(m));
  let seed = 1;
  const random = n => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const live = [];
  push(translator.configure());
  for (let i = 0; i < 3000; i++) {
    const action = random(10);
    if (action < 5) {
      const percussion = random(5) === 0;
      const event = note({ id: `e${i}`, part: percussion ? 'percussion' : 'melody', channel: percussion ? 10 : 1 + random(3), pitch: 40 + random(6), detune: random(3) * 20 });
      live.push(event.id);
      push(translator.noteOn(event, { nowMs: i * 20 }));
    } else if (action < 8 && live.length) push(translator.noteOff(live.splice(random(live.length), 1)[0]));
    else if (action === 8) push(translator.expressionTick(i * 20, {}));
    else if (random(8) === 0) push(translator.setMpe(!translator.mpe));
  }
  push(translator.releaseAll());
  assert.ok(tracker.noteOns > 1000);
  assert.equal(tracker.sounding.size, 0);
  assert.equal(translator.activeCount, 0);
  assert.deepEqual(translator.noteOff('missing'), []);
});

// ---------- Flex Data ----------

test('tempo is expressed in 10 ns units per quarter note across the supported range', () => {
  for (let bpm = 20; bpm <= 300; bpm++) assert.equal(decode(flex.tempo(bpm)).tenNs, Math.round(6e9 / bpm));
});

test('time signature and metronome fields land in the specified bytes', () => {
  const time = decode(flex.timeSignature(7, 3, 8, { group: 4 }));
  assert.deepEqual([time.group, time.numerator, time.denominatorPower, time.thirtySeconds], [4, 7, 3, 8]);
  const metronome = decode(flex.metronome({ clocksPerPrimary: 24, barAccent1: 3, barAccent2: 2, barAccent3: 1, subdiv1: 2, subdiv2: 4 }));
  assert.deepEqual([metronome.clocks, metronome.accents, metronome.subdivisions], [24, [3, 2, 1], [2, 4]]);
});

test('key signatures for all twelve roots follow the circle of fifths', () => {
  const major = [[3, 0], [4, -5], [4, 2], [5, -3], [5, 4], [6, -1], [6, 6], [7, 1], [1, -4], [1, 3], [2, -2], [2, 5]];
  major.forEach(([tonic, sharpsFlats], root) => {
    const key = decode(flex.keySignature(root, 'major'));
    assert.deepEqual([key.tonic, key.sharpsFlats], [tonic, sharpsFlats]);
    const relative = decode(flex.keySignature((root + 9) % 12, 'minor'));
    assert.equal(Math.abs(relative.sharpsFlats - sharpsFlats) % 12, 0, `relative minor of root ${root}`);
  });
});

test('chord types use the specified Flex Data numbers', () => {
  const expected = {
    C: 0x01, C6: 0x02, Cmaj7: 0x03, Cmaj9: 0x04, Cadd9: 0x01, Cm: 0x07, Cm6: 0x08, Cm7: 0x09, Cm9: 0x0a, 'Cm(add9)': 0x07,
    C7: 0x0d, 'C7♭9': 0x0d, C9: 0x0e, C11: 0x0f, C13: 0x10, 'C+': 0x11, 'C+maj7': 0x11, Caug7: 0x12,
    'C°': 0x13, 'C°7': 0x14, 'Cø7': 0x15, 'Cm7b5': 0x15, 'Cm(maj7)': 0x16, Csus2: 0x19, Csus4: 0x1a, C7sus4: 0x1b
  };
  for (const [symbol, type] of Object.entries(expected)) assert.equal(decode(flex.chordName(symbol)).chordType, type, symbol);
});

test('chord tonics and slash basses keep their accidentals', () => {
  for (const [symbol, tonic, sharpsFlats] of [['A', 1, 0], ['B♭', 2, -1], ['C♯', 3, 1], ['E♭m', 5, -1], ['F#7', 6, 1], ['G', 7, 0]]) {
    const chord = decode(flex.chordName(symbol));
    assert.deepEqual([chord.tonic, chord.sharpsFlats], [tonic, sharpsFlats], symbol);
  }
  const slash = decode(flex.chordName('D/F♯'));
  assert.deepEqual([slash.bassTonic, slash.bassSharpsFlats], [6, 1]);
});

test('text messages use the specified status numbers', () => {
  const status = build => { const m = decode(build('x')[0]); return [m.bank, m.status]; };
  assert.deepEqual(status(flex.projectName), [1, 0x01]);
  assert.deepEqual(status(flex.compositionName), [1, 0x02]);
  assert.deepEqual(status(flex.clipName), [1, 0x03]);
  assert.deepEqual(status(flex.composerName), [1, 0x05]);
  assert.deepEqual(status(flex.textEvent), [1, 0x00]);
  assert.deepEqual(status(flex.lyric), [2, 0x01]);
});

test('text of any length, including multi-byte characters, reassembles exactly', () => {
  const samples = ['', 'a', 'exactly12byt', 'thirteen byte', 'x'.repeat(24), 'x'.repeat(61), 'E♭ minor · façade 🎹 ready to play'];
  for (const text of samples) {
    const result = collectText(all(flex.compositionName(text, { group: 3 })));
    assert.deepEqual(result.map(r => r.text), [text]);
  }
  const channelled = decode(flex.lyric('la', { groupAddressed: false, channel: 5 })[0]);
  assert.deepEqual([channelled.address, channelled.channel], [0, 5]);
});

// ---------- Profiles ----------

test('piano profile articulation uses Release Time and Volume, and pedals are CC 64/66/67', () => {
  const piano = new PianoProfileGenerator();
  const articulation = all(piano.noteArticulation(note(), { channel: 2 }));
  assert.deepEqual(articulation.map(m => m.index), [RPNC.releaseTime, RPNC.volume]);
  for (const mpe of [true, false]) {
    const pedals = all([...piano.onPhraseStart({ genre: 'jazz', emotion: 'joy', energy: 0.5, mpe }), ...piano.onBarChange({ barIdx: 4, genre: 'jazz', emotion: 'joy', energy: 0.5, mpe }), ...piano.releasePedals({ mpe })]);
    assert.ok(pedals.every(m => m.type === 'cc' && [64, 66, 67].includes(m.index)));
    assert.deepEqual([...new Set(pedals.map(m => m.channel))], mpe ? [0] : [0, 2]);
    for (const m of pedals.slice(mpe ? -3 : -6)) assert.equal(m.value, 0);
  }
});

test('drum profile uses Pan, Brightness and Release Time for every GM percussion note', () => {
  const drums = new DrumProfileGenerator();
  for (let pitch = 0; pitch < 128; pitch++) {
    const messages = all(drums.onDrumHit({ pitch, velocity: 0.8 }, {})).filter(m => m.type !== 'polypressure');
    assert.deepEqual(messages.map(m => m.type), ['management', 'registeredpernote', 'registeredpernote', 'registeredpernote', 'pernotebend', 'noteon']);
    assert.deepEqual(messages.slice(1, 4).map(m => m.index), [RPNC.pan, RPNC.brightness, RPNC.releaseTime]);
    assert.ok(messages.every(m => m.note === pitch && m.channel === 9));
    assert.equal(messages.at(-1).attributeType, 2);
  }
});

// ---------- Whole broadcast, driven by real composed music ----------

// Plays composed phrases through the instrument's dispatch path without waiting for real time.
async function render(settings, { phrases = 2 } = {}) {
  const instrument = new MockInstrument(settings);
  await instrument.ensureLoaded();
  const words = [];
  instrument.onUmp((_index, packet) => words.push(packet));
  instrument.playing = true;
  instrument.session = { beat: 0 };
  instrument.emitPackets(instrument.translator.configure());
  for (let index = 0; index < phrases; index++) {
    const phrase = composer.composePhrase(instrument.toComposerOptions(), index, index * 32);
    instrument.currentPhrase = phrase;
    for (const event of phrase.events) instrument.eventsById.set(event.id, event);
    instrument.emitPhraseFlexData(phrase);
    if (instrument.pianoProfileEnabled) instrument.emitPackets(instrument.piano.onPhraseStart({ ...instrument.options, mpe: instrument.mpe }));
    if (instrument.drumProfileEnabled) instrument.emitPackets(instrument.drums.onPhraseStart(instrument.options));
    const timeline = phrase.events.flatMap(e => [
      { at: e.start, on: true, e },
      { at: e.start + e.duration, on: false, e }
    ]).sort((a, b) => a.at - b.at || a.on - b.on);
    for (const { at, on, e } of timeline) {
      instrument.session.beat = at - phrase.start;
      instrument.handleDispatch({ eventId: e.id, bytes: [(on ? 0x90 : 0x80) | (e.channel - 1), e.pitch, on ? Math.max(1, Math.round(e.velocity * 127)) : 0] });
      instrument.emitPackets(instrument.translator.expressionTick(Date.now() + 300, instrument.currentBarContext()));
    }
  }
  instrument.session = null;
  instrument.stop();
  return words;
}

function checkStream(words) {
  const tracker = new NoteTracker();
  const messages = words.map(w => {
    validateUMP(w);
    lib.parseUMP(w);
    return tracker.push(decode(w));
  });
  assert.ok(tracker.noteOns > 0, 'no notes were played');
  assert.equal(tracker.sounding.size, 0, 'stuck notes after stop');
  collectText(messages);
  const pedals = new Map();
  for (const m of messages) if (m.type === 'cc' && [64, 66, 67].includes(m.index)) pedals.set(`${m.channel}:${m.index}`, m.value);
  assert.ok([...pedals.values()].every(v => v === 0), 'pedal left down after stop');
  return messages;
}

const GENRES = ['pop', 'house', 'techno', 'boom-bap', 'trap', 'jazz', 'bossa', 'reggae', 'rock', 'galant', 'minimal', 'ambient', 'chiptune', 'dnb', 'funk', 'afrobeat', 'waltz', 'synthwave', 'latin', 'garage'];

for (const genre of GENRES) {
  test(`${genre}: the whole broadcast is conformant with and without MPE`, async () => {
    for (const mpe of [true, false]) {
      const messages = checkStream(await render({ mpe, options: { genre, seed: `conformance-${genre}` } }));
      assert.ok(messages.some(m => m.type === 'chord'));
      assert.ok(messages.some(m => m.type === 'tempo'));
    }
  });
}

test('every mode, emotion and tuning produces a conformant broadcast', async () => {
  for (const mode of composer.MODES) checkStream(await render({ options: { mode, genre: 'jazz' } }, { phrases: 1 }));
  for (const emotion of composer.FAMILIES) checkStream(await render({ options: { emotion } }, { phrases: 1 }));
  for (const tuning of composer.TUNINGS) checkStream(await render({ mpe: false, options: { tuning } }, { phrases: 1 }));
});

test('every chord the composer names is sent with a matching Flex Data chord type', async () => {
  const types = { '': 1, maj7: 3, maj9: 4, add9: 1, 7: 13, '7♭9': 13, 9: 14, m: 7, m7: 9, m9: 10, 'm(add9)': 7, 'm(maj7)': 22, '+': 17, '+maj7': 17, '°': 19, '°7': 20, 'ø7': 21 };
  const seen = new Set();
  for (const genre of GENRES) {
    for (const mode of composer.MODES) {
      for (const bar of composer.composePhrase({ genre, mode, seed: genre + mode }).bars) {
        const suffix = /^[A-G][♯♭#b]?(.*)$/.exec(bar.chord.split('/')[0])[1];
        assert.ok(suffix in types, `unmapped composer chord ${bar.chord}`);
        assert.equal(decode(flex.chordName(bar.chord)).chordType, types[suffix], bar.chord);
        seen.add(suffix);
      }
    }
  }
  assert.ok(seen.size >= 5);
});

test('switched-off features broadcast none of their messages', async () => {
  const messages = checkStream(await render({ flexData: false, pianoProfile: false, drumProfile: false, options: { genre: 'rock' } }));
  assert.ok(messages.every(m => m.mt === 4));
  assert.ok(!messages.some(m => m.type === 'cc' && [64, 66, 67].includes(m.index)));
  assert.ok(!messages.some(m => m.attributeType === 2));
});
