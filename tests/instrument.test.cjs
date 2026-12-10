'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { validateUMP } = require('../shared/protocol.cjs');
const { createBackend, attachVirtualInput } = require('../host/backend.cjs');
const { Session } = require('../host/session.cjs');
const { ump, MPETranslator, encodePitch79, ATTR_PITCH_7_9, PNRC_TIMBRE } = require('../host/ump-mpe.cjs');
const { flex, PianoProfileGenerator, DrumProfileGenerator, ATTR_PROFILE_SPECIFIC, PNRC_PAN, PNRC_RELEASE_TIME, PNRC_VOLUME } = require('../host/ump-profiles.cjs');
const { MockInstrument, VIRTUAL_INPUT_ID, VIRTUAL_INPUT_NAME } = require('../host/mock-instrument.cjs');

let parseUMP;
test.before(async () => {
  ({ parseUMP } = await import(pathToFileURL(path.join(__dirname, '../lib/midi2.js')).href));
});

test('MIDI 2.0 UMP builders produce valid 64-bit packets and accurate Pitch 7.9 encoding', () => {
  assert.equal(encodePitch79(60, 0), 60 << 9);
  assert.equal(encodePitch79(60, 50), (60 << 9) + 256);
  assert.equal(encodePitch79(60, -50), (59 << 9) + 256);

  const noteOn = ump.noteOn(60, { channel: 2, velocity: 0.75, detune: 25 });
  validateUMP(noteOn);
  const parsedOn = parseUMP(noteOn);
  assert.equal(parsedOn.type, 'noteon');
  assert.equal(parsedOn.protocol, 2);
  assert.equal(parsedOn.channel, 2);
  assert.equal(parsedOn.note, 60);
  assert.equal(parsedOn.attributeType, ATTR_PITCH_7_9);
  assert.equal(parsedOn.attribute, encodePitch79(60, 25));
  assert.ok(Math.abs(parsedOn.velocityNormalized - 0.75) < 0.001);

  const pnBend = ump.perNotePitchBend(64, 0.25, { channel: 0 });
  validateUMP(pnBend);
  const parsedBend = parseUMP(pnBend);
  assert.equal(parsedBend.type, 'pernotepitchbend');
  assert.equal(parsedBend.note, 64);
  assert.ok(Math.abs(parsedBend.valueNormalized - 0.25) < 0.001);

  const pnCtrl = ump.perNoteController(64, PNRC_TIMBRE, 0.8, { channel: 0, registered: true });
  validateUMP(pnCtrl);
  const parsedCtrl = parseUMP(pnCtrl);
  assert.equal(parsedCtrl.type, 'pernotecontroller');
  assert.equal(parsedCtrl.registered, true);
  assert.equal(parsedCtrl.index, PNRC_TIMBRE);
  assert.ok(Math.abs(parsedCtrl.valueNormalized - 0.8) < 0.001);
});

test('MPETranslator with MPE enabled sends MCM, allocates member channels 1..8, keeps drums on ch 9, and steals oldest voice', () => {
  const translator = new MPETranslator({ mpe: true, memberChannels: 4 });
  const init = translator.configure().map(w => parseUMP(validateUMP(w)));

  // First packet is MCM (RPN bank 0, controller 6) on master channel 0 with 4 member channels.
  assert.equal(init[0].type, 'registeredcontroller');
  assert.equal(init[0].channel, 0);
  assert.equal(init[0].bank, 0);
  assert.equal(init[0].controller, 6);
  assert.equal(init[0].value >>> 25, 4);

  // Pitch bend sensitivity for master (2) and 4 member channels (48).
  assert.equal(init[1].controller, 0);
  assert.equal(init[1].channel, 0);
  assert.equal(init[1].value >>> 25, 2);
  assert.equal(init[2].channel, 1);
  assert.equal(init[2].value >>> 25, 48);

  // Polyphonic notes get distinct member channels 1..4 with Pitch Bend + CC 74 + Pressure before Note On.
  const usedChannels = new Set();
  for (let i = 0; i < 4; i++) {
    const pkts = translator.noteOn({ id: `n${i}`, part: 'melody', channel: 1, pitch: 60 + i, velocity: 0.7, duration: 1, detune: 14 }, { nowMs: 1000 + i * 10 });
    const parsed = pkts.map(w => parseUMP(validateUMP(w)));
    assert.deepEqual(parsed.map(p => p.type), ['pitchbend', 'controlchange', 'channelpressure', 'noteon']);
    const ch = parsed[3].channel;
    assert.ok(ch >= 1 && ch <= 4);
    assert.equal(parsed[1].index, 74);
    assert.equal(parsed[3].attributeType, ATTR_PITCH_7_9);
    usedChannels.add(ch);
  }
  assert.equal(usedChannels.size, 4);

  // 5th melodic note steals the oldest voice cleanly with a Note Off first.
  const stolenPkts = translator.noteOn({ id: 'n4', part: 'harmony', channel: 3, pitch: 67, velocity: 0.6, duration: 1 }, { nowMs: 1100 }).map(w => parseUMP(validateUMP(w)));
  assert.equal(stolenPkts[0].type, 'noteoff');
  assert.equal(stolenPkts[0].note, 60);
  assert.equal(stolenPkts[stolenPkts.length - 1].type, 'noteon');
  assert.equal(stolenPkts[stolenPkts.length - 1].channel, stolenPkts[0].channel);

  // Percussion stays on channel 9 outside the MPE Lower Zone.
  const drumPkts = translator.noteOn({ id: 'd1', part: 'percussion', channel: 10, pitch: 36, velocity: 0.9, duration: 0.25 }, { nowMs: 1120 }).map(w => parseUMP(validateUMP(w)));
  assert.equal(drumPkts.length, 1);
  assert.equal(drumPkts[0].type, 'noteon');
  assert.equal(drumPkts[0].channel, 9);

  // Sustained expression tick emits MPE channel pressure, CC 74, and pitch bend vibrato.
  const expr = translator.expressionTick(1400, { energy: 0.7, intensity: 0.8, tension: 0.6 }).map(w => parseUMP(validateUMP(w)));
  assert.ok(expr.some(p => p.type === 'channelpressure'));
  assert.ok(expr.some(p => p.type === 'controlchange' && p.index === 74));
  assert.ok(expr.some(p => p.type === 'pitchbend'));
});

test('MPETranslator with MPE disabled sends MCM=0 and uses native MIDI 2.0 per-note expression', () => {
  const translator = new MPETranslator({ mpe: true });
  translator.noteOn({ id: 'm1', part: 'melody', channel: 1, pitch: 64, velocity: 0.8, duration: 1 }, { nowMs: 100 });

  // Disabling MPE releases active voices and sends MCM with 0 member channels.
  const disablePkts = translator.setMpe(false).map(w => parseUMP(validateUMP(w)));
  assert.equal(disablePkts[0].type, 'noteoff');
  const mcm = disablePkts.find(p => p.type === 'registeredcontroller' && p.controller === 6);
  assert.ok(mcm);
  assert.equal(mcm.value, 0);
  assert.equal(translator.activeCount, 0);

  // Notes now stay on their natural part channel and use MIDI 2.0 per-note controllers/pitch bend.
  const pkts = translator.noteOn({ id: 'm2', part: 'melody', channel: 1, pitch: 67, velocity: 0.8, duration: 2, detune: -18 }, { nowMs: 200 }).map(w => parseUMP(validateUMP(w)));
  assert.equal(pkts[0].type, 'pernotemanagement');
  assert.equal(pkts[0].reset, true);
  assert.equal(pkts[1].type, 'pernotecontroller');
  assert.equal(pkts[1].index, PNRC_TIMBRE);
  assert.equal(pkts[2].type, 'noteon');
  assert.equal(pkts[2].channel, 0);
  assert.equal(pkts[2].attributeType, ATTR_PITCH_7_9);

  // Expression tick uses Poly Pressure, Per-Note Controller, and Per-Note Pitch Bend.
  const expr = translator.expressionTick(500, { energy: 0.6, intensity: 0.8, tension: 0.5 }).map(w => parseUMP(validateUMP(w)));
  assert.ok(expr.some(p => p.type === 'polypressure' && p.note === 67 && p.channel === 0));
  assert.ok(expr.some(p => p.type === 'pernotecontroller' && p.note === 67));
  assert.ok(expr.some(p => p.type === 'pernotepitchbend' && p.note === 67));

  // Note Off detaches per-note controllers cleanly.
  const offPkts = translator.noteOff('m2').map(w => parseUMP(validateUMP(w)));
  assert.equal(offPkts[0].type, 'noteoff');
  assert.equal(offPkts[1].type, 'pernotemanagement');
  assert.equal(offPkts[1].detach, true);
});

test('MockInstrument plays audiobus-input-composer music as MIDI 2.0 UMP through Session with live MPE toggle', async () => {
  const instrument = new MockInstrument({
    enabled: true,
    mpe: true,
    options: { genre: 'jazz', emotion: 'joy', tempo: 140, tuning: 'just' }
  });
  const backend = attachVirtualInput(createBackend({ mock: true }), instrument);
  const received = [];
  const session = new Session(backend, message => {
    if (message.event === 'ump') received.push(parseUMP(validateUMP(message.words)));
  });

  try {
    const connected = session.handle({ op: 'connect', client: 'c1', origin: 'https://example.com', sysex: false });
    const virtualPort = connected.inputs.find(p => p.id === `input:${VIRTUAL_INPUT_ID}`);
    assert.ok(virtualPort, 'Virtual MIDI 2.0 instrument input should be listed');
    assert.equal(virtualPort.name, VIRTUAL_INPUT_NAME);
    assert.equal(virtualPort.protocol, 2);

    session.handle({ op: 'open', client: 'c1', port: virtualPort.id });
    await instrument.start();

    // Wait briefly for the first phrase's notes and expression to stream.
    await new Promise(resolve => setTimeout(resolve, 260));
    assert.ok(received.length > 0, 'Expected MIDI 2.0 UMP packets while playing');
    assert.ok(received.some(p => p.type === 'registeredcontroller' && p.controller === 6 && (p.value >>> 25) > 0), 'Expected MPE MCM');
    assert.ok(received.some(p => p.type === 'noteon' && p.protocol === 2), 'Expected MIDI 2.0 Note On');
    assert.ok(received.some(p => p.type === 'noteon' && p.attributeType === ATTR_PITCH_7_9), 'Expected Pitch 7.9 for Just Intonation');

    // Toggle MPE off live while playing.
    const beforeToggle = received.length;
    await instrument.configure({ mpe: false, genre: 'ambient' });
    await new Promise(resolve => setTimeout(resolve, 180));
    const afterToggle = received.slice(beforeToggle);
    assert.ok(afterToggle.some(p => p.type === 'registeredcontroller' && p.controller === 6 && p.value === 0), 'Expected MCM=0 when MPE disabled');

    instrument.stop();
    assert.equal(instrument.status().playing, false);
    assert.equal(instrument.status().activeVoices, 0);

    // Disabling virtual port removes it from backend inputs.
    await instrument.configure({ enabled: false });
    const ports = session.handle({ op: 'ports', client: 'c1' });
    assert.ok(!ports.inputs.some(p => p.id === virtualPort.id));
  } finally {
    instrument.destroy();
    session.destroy();
  }
});

test('MIDI 2.0 Flex Data (MT=0xD) builders round-trip through validateUMP and parseUMP', () => {
  const tempo = parseUMP(validateUMP(flex.tempo(120)));
  assert.equal(tempo.type, 'flexdata');
  assert.equal(tempo.flexKind, 'tempo');
  assert.equal(tempo.tenNsPerQuarter, 50_000_000);
  assert.equal(tempo.bpm, 120);

  const timeSig = parseUMP(validateUMP(flex.timeSignature(3, 2, 8)));
  assert.equal(timeSig.flexKind, 'timesignature');
  assert.equal(timeSig.numerator, 3);
  assert.equal(timeSig.denominator, 4);

  const metro = parseUMP(validateUMP(flex.metronome({ clocksPerPrimary: 24, barAccent1: 4, subdiv1: 2 })));
  assert.equal(metro.flexKind, 'metronome');
  assert.equal(metro.clocksPerPrimary, 24);
  assert.equal(metro.barAccent1, 4);

  const keySig = parseUMP(validateUMP(flex.keySignature(2, 'major'))); // D major = 2 sharps
  assert.equal(keySig.flexKind, 'keysignature');
  assert.equal(keySig.sharpsFlats, 2);
  assert.equal(keySig.tonic, 4); // D = 4

  const chord = parseUMP(validateUMP(flex.chordName('Bbmaj7/F')));
  assert.equal(chord.flexKind, 'chordname');
  assert.equal(chord.chord, 'Bb');
  assert.equal(chord.chordType, 0x03); // Major 7th

  // Multi-packet UTF-8 metadata text (> 12 bytes splits into Form 1 Start, 2 Continue, 3 End).
  const chunks = flex.compositionName('Jazz · Joy (Evolutionary Motif)');
  assert.ok(chunks.length >= 2);
  const parsed = chunks.map(w => parseUMP(validateUMP(w)));
  assert.equal(parsed[0].form, 1);
  assert.equal(parsed[parsed.length - 1].form, 3);
  assert.equal(parsed.map(p => p.text).join(''), 'Jazz · Joy (Evolutionary Motif)');
});

test('Piano Profile and Drum Profile generate spec-compliant MIDI 2.0 mock expression data', () => {
  const piano = new PianoProfileGenerator();
  const barPkts = piano.onBarChange({ barIdx: 0, genre: 'jazz', emotion: 'sadness', energy: 0.4, mpe: true }).map(w => parseUMP(validateUMP(w)));
  assert.ok(barPkts.some(p => p.type === 'controlchange' && p.index === 64 && p.channel === 0), 'Expected 32-bit half-pedal Sustain CC 64');
  assert.ok(barPkts.some(p => p.type === 'controlchange' && p.index === 67 && p.valueNormalized > 0.4), 'Expected 32-bit Soft Pedal CC 67');
  assert.ok(barPkts.some(p => p.type === 'controlchange' && p.index === 66 && p.valueNormalized > 0.5), 'Expected 32-bit Sostenuto CC 66');

  const artPkts = piano.noteArticulation({ part: 'melody', pitch: 64, velocity: 0.8 }, { channel: 1, energy: 0.5, tension: 0.6 }).map(w => parseUMP(validateUMP(w)));
  assert.ok(artPkts.some(p => p.type === 'pernotecontroller' && p.index === PNRC_RELEASE_TIME));
  assert.ok(artPkts.some(p => p.type === 'pernotecontroller' && p.index === PNRC_VOLUME));

  const releasePkts = piano.releasePedals({ mpe: true }).map(w => parseUMP(validateUMP(w)));
  assert.ok(releasePkts.every(p => p.type === 'controlchange' && p.value === 0));

  const drums = new DrumProfileGenerator();
  const kitPkts = drums.onPhraseStart({ genre: 'jazz' }).map(w => parseUMP(validateUMP(w)));
  assert.equal(kitPkts[0].type, 'programchange');
  assert.equal(kitPkts[0].channel, 9);
  assert.equal(kitPkts[0].program, 32);

  // Open hi-hat followed by closed hi-hat emits per-note pan/timbre/decay/pitch, Profile-Specific attr, and Poly Pressure choke.
  const openHat = drums.onDrumHit({ pitch: 46, velocity: 0.75 }, { energy: 0.6, tension: 0.5 }).map(w => parseUMP(validateUMP(w)));
  assert.ok(openHat.some(p => p.type === 'pernotecontroller' && p.index === PNRC_PAN && p.channel === 9));
  assert.ok(openHat.some(p => p.type === 'pernotecontroller' && p.index === PNRC_TIMBRE && p.channel === 9));
  assert.ok(openHat.some(p => p.type === 'pernotecontroller' && p.index === PNRC_RELEASE_TIME && p.channel === 9));
  assert.ok(openHat.some(p => p.type === 'pernotepitchbend' && p.note === 46 && p.channel === 9));
  const hatNote = openHat.find(p => p.type === 'noteon');
  assert.equal(hatNote.attributeType, ATTR_PROFILE_SPECIFIC);

  const closedHat = drums.onDrumHit({ pitch: 42, velocity: 0.8 }, { energy: 0.6, tension: 0.5 }).map(w => parseUMP(validateUMP(w)));
  assert.ok(closedHat.some(p => p.type === 'polypressure' && p.note === 46 && p.channel === 9), 'Expected Poly Pressure choke on open hi-hat');
});

test('MockInstrument streams Flex Data, Piano Profile, and Drum Profile packets end-to-end', async () => {
  const instrument = new MockInstrument({
    enabled: true,
    mpe: true,
    flexData: true,
    pianoProfile: true,
    drumProfile: true,
    options: { genre: 'pop', emotion: 'joy', tempo: 132 }
  });
  const backend = attachVirtualInput(createBackend({ mock: true }), instrument);
  const received = [];
  const session = new Session(backend, message => {
    if (message.event === 'ump') received.push(parseUMP(validateUMP(message.words)));
  });

  try {
    session.handle({ op: 'connect', client: 'c1', origin: 'https://example.com', sysex: false });
    session.handle({ op: 'open', client: 'c1', port: `input:${VIRTUAL_INPUT_ID}` });
    await instrument.start();
    await new Promise(resolve => setTimeout(resolve, 260));

    assert.ok(received.some(p => p.type === 'flexdata' && p.flexKind === 'tempo' && p.bpm === 132), 'Expected Flex Data tempo');
    assert.ok(received.some(p => p.type === 'flexdata' && p.flexKind === 'timesignature'), 'Expected Flex Data time signature');
    assert.ok(received.some(p => p.type === 'flexdata' && p.flexKind === 'keysignature'), 'Expected Flex Data key signature');
    assert.ok(received.some(p => p.type === 'flexdata' && p.flexKind === 'chordname'), 'Expected Flex Data chord name');
    assert.ok(received.some(p => p.type === 'flexdata' && p.flexKind === 'text'), 'Expected Flex Data metadata text');
    assert.ok(received.some(p => p.type === 'controlchange' && p.index === 64), 'Expected Piano Profile CC 64 sustain');
    assert.ok(received.some(p => p.type === 'pernotecontroller' && p.index === PNRC_PAN && p.channel === 9), 'Expected Drum Profile per-note pan');
    assert.ok(received.some(p => p.type === 'noteon' && p.attributeType === ATTR_PROFILE_SPECIFIC), 'Expected Profile-Specific Note On attribute');

    instrument.stop();
    // Stopping releases sustain pedal to 0.
    const lastCC64 = [...received].reverse().find(p => p.type === 'controlchange' && p.index === 64);
    assert.equal(lastCC64?.value, 0);
  } finally {
    instrument.destroy();
    session.destroy();
  }
});

test('typed text is sent as a Flex Data lyric that reassembles exactly', async () => {
  const { decode, collectText } = require('./ump-spec.cjs');
  const instrument = new MockInstrument({ enabled: true });
  const received = [];
  instrument.onUmp((_index, words) => received.push(validateUMP(words)));
  const text = 'Sing this longer line, café ♪';

  const sent = instrument.say(`  ${text}\n`);
  assert.deepEqual(sent, { text, packets: received.length, receivers: 1 });
  assert.ok(received.length > 1);
  assert.deepEqual(collectText(received.map(decode)), [{ bank: 2, status: 1, text }]);
  assert.equal(collectText((instrument.say('a\u0000b'), received.slice(sent.packets).map(decode)))[0].text, 'a b');

  assert.throws(() => instrument.say('   '), /Type some text/);
  assert.throws(() => instrument.say('x'.repeat(257)), /256/);
  await instrument.configure({ enabled: false });
  assert.throws(() => instrument.say('hi'), /virtual MIDI 2.0 input port/);
  instrument.destroy();
});

test('assistive text describes playback and setting changes as Flex Data', async () => {
  const { decode, collectText } = require('./ump-spec.cjs');
  const instrument = new MockInstrument({ assistiveText: true });
  let received = [];
  instrument.onUmp((_index, words) => received.push(words));
  // Assistive text uses performance text status 0 until the specification assigns one.
  const spokenSince = () => {
    const texts = collectText(received.filter(w => w[0] >>> 28 === 0xd).map(decode));
    received = [];
    return texts.filter(t => t.bank === 2 && t.status === 0).map(t => t.text);
  };
  try {
    await instrument.start();
    assert.match(spokenSince()[0], /^Playing pop music, mood joy, 108 beats per minute, M P E on$/);
    await instrument.configure({ tempo: 120, mpe: false });
    assert.deepEqual(spokenSince(), ['Tempo 120 beats per minute. M P E off']);
    await instrument.configure({ tempo: 120 });
    assert.deepEqual(spokenSince(), []);
    instrument.stop();
    assert.deepEqual(spokenSince(), ['Stopped']);

    await instrument.configure({ assistiveText: false, genre: 'jazz' });
    assert.deepEqual(spokenSince(), []);
    instrument.say('Preset 24, warm pad', 'assistive');
    assert.deepEqual(spokenSince(), ['Preset 24, warm pad']);
    assert.equal(instrument.status().announcement.text, 'Preset 24, warm pad');
  } finally {
    instrument.destroy();
  }
});
