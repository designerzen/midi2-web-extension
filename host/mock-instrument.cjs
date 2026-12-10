'use strict';

const { EventEmitter } = require('node:events');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { MPETranslator } = require('./ump-mpe.cjs');
const { flex, PianoProfileGenerator, DrumProfileGenerator } = require('./ump-profiles.cjs');

const VIRTUAL_INPUT_ID = 'audiobus-composer-mock';
const VIRTUAL_INPUT_NAME = 'AudioBus Composer (MIDI 2.0)';
const VIRTUAL_INPUT_MANUFACTURER = 'AudioBus';
const VIRTUAL_INPUT_INDEX = 999001;

const MAX_LYRIC_LENGTH = 256;
const EXPRESSION_INTERVAL_MS = 40; // 25 Hz smooth expressive modulation
const DEFAULT_PARTS = ['melody', 'bass', 'harmony', 'percussion'];

const DEFAULT_MUSIC = Object.freeze({
  seed: 'midi2-bridge',
  genre: 'pop',
  emotion: 'joy',
  tempo: 108,
  energy: 0.55,
  intensity: 0.67,
  root: 0,
  mode: 'auto',
  algorithm: 'motif',
  tuning: 'equal',
  parts: DEFAULT_PARTS,
  programs: true
});

let composerPromise = null;
function loadComposer() {
  if (!composerPromise) {
    composerPromise = import(pathToFileURL(path.join(__dirname, 'composer/index.js')).href);
  }
  return composerPromise;
}

function clamp(v, min, max) {
  return !Number.isFinite(v) ? min : v < min ? min : v > max ? max : v;
}

const spoken = value => String(value).replace(/-/g, ' ');
const SPOKEN_SETTINGS = {
  genre: v => `Genre ${spoken(v)}`,
  emotion: v => `Mood ${spoken(v)}`,
  tempo: v => `Tempo ${v} beats per minute`,
  energy: v => `Energy ${Math.round(v * 100)} percent`,
  root: v => `Key ${['C', 'C sharp', 'D', 'E flat', 'E', 'F', 'F sharp', 'G', 'A flat', 'A', 'B flat', 'B'][v]}`,
  mode: v => `Mode ${spoken(v)}`,
  tuning: v => `Tuning ${spoken(v)}`,
  algorithm: v => `Algorithm ${spoken(v)}`,
  parts: v => `Parts: ${v.map(p => p === 'percussion' ? 'drums' : p).join(', ')}`,
  mpe: v => `M P E ${v ? 'on' : 'off'}`
};
function describeChanges(before, after) {
  return Object.entries(SPOKEN_SETTINGS)
    .filter(([key]) => String(before[key]) !== String(after[key]))
    .map(([key, describe]) => describe(after[key]))
    .join('. ');
}

class MockInstrument extends EventEmitter {
  constructor({ enabled = true, mpe = true, flexData = true, pianoProfile = true, drumProfile = true, assistiveText = false, options = {} } = {}) {
    super();
    this.enabled = Boolean(enabled);
    this.playing = false;
    this.flexData = Boolean(flexData);
    this.pianoProfileEnabled = Boolean(pianoProfile);
    this.drumProfileEnabled = Boolean(drumProfile);
    this.assistiveText = Boolean(assistiveText);
    this.announcement = null; // last description sent: { id, text }
    this.announcedSection = '';
    this.translator = new MPETranslator({ mpe });
    this.piano = new PianoProfileGenerator();
    this.drums = new DrumProfileGenerator();
    this.options = { ...DEFAULT_MUSIC, ...options, parts: [...(options.parts ?? DEFAULT_PARTS)] };
    this.composer = null;
    this.session = null;
    this.currentPhrase = null;
    this.eventsById = new Map();
    this.umpListeners = new Set();
    this.expressionTimer = null;
    this.packetCount = 0;
    this.lastBar = -1;
    this.lastBarKey = '';
    this.nowPlaying = null;
    this.catalog = {
      genres: ['pop', 'house', 'techno', 'boom-bap', 'trap', 'jazz', 'bossa', 'reggae', 'rock', 'galant', 'minimal', 'ambient', 'chiptune', 'dnb', 'funk', 'afrobeat', 'waltz', 'synthwave', 'latin', 'garage'],
      emotions: ['joy', 'trust', 'fear', 'surprise', 'sadness', 'disgust', 'anger', 'anticipation'],
      algorithms: ['motif', 'markov', 'life', 'evolution', 'grammar', 'euclidean', 'torus'],
      modes: ['auto', 'major', 'minor', 'dorian', 'mixolydian', 'lydian', 'phrygian', 'harmonic-minor', 'locrian'],
      tunings: ['equal', 'just', 'pythagorean', 'meantone', 'werckmeister', 'kirnberger', 'baroque', 'verdi', 'maqam-rast', 'maqam-bayati', 'pelog', 'slendro', 'bohlen-pierce'],
      parts: [...DEFAULT_PARTS]
    };
  }

  get mpe() {
    return this.translator.mpe;
  }

  portDescriptor() {
    return {
      index: VIRTUAL_INPUT_INDEX,
      id: VIRTUAL_INPUT_ID,
      name: VIRTUAL_INPUT_NAME,
      manufacturer: VIRTUAL_INPUT_MANUFACTURER,
      protocol: 2
    };
  }

  async ensureLoaded() {
    if (this.composer) return this.composer;
    const mod = await loadComposer();
    this.composer = mod;
    this.catalog = {
      genres: [...mod.GENRES],
      emotions: [...mod.FAMILIES],
      algorithms: [...mod.ALGORITHMS],
      modes: [...mod.MODES],
      tunings: [...mod.TUNINGS],
      parts: [...mod.PARTS]
    };
    return mod;
  }

  onUmp(listener) {
    this.umpListeners.add(listener);
    // Announce current MPE / MIDI 2.0 configuration to newly attached receivers.
    if (this.playing) {
      const initPackets = this.translator.configure();
      for (const words of initPackets) listener(VIRTUAL_INPUT_INDEX, words, Date.now());
    }
  }

  offUmp(listener) {
    this.umpListeners.delete(listener);
  }

  emitPackets(packets) {
    if (!packets.length) return;
    this.packetCount += packets.length;
    this.emit('packets', packets);
    const timestamp = Date.now();
    for (const words of packets) {
      for (const listener of this.umpListeners) {
        try { listener(VIRTUAL_INPUT_INDEX, words, timestamp); }
        catch {}
      }
    }
  }

  // Describes the instrument in words, for a receiver to speak or show in braille.
  announce(text) {
    if (!this.assistiveText || !this.enabled) return;
    this.sendAssistive(text);
  }

  sendAssistive(text) {
    const packets = flex.assistiveText(text);
    this.announcement = { id: (this.announcement?.id ?? 0) + 1, text };
    this.emitPackets(packets);
    this.emit('change');
    return packets;
  }

  // Sends typed words as a Flex Data lyric or as assistive text, playing or not.
  say(text, kind = 'lyric') {
    // A zero byte would end the message early, so control characters become spaces.
    const words = String(text ?? '').replace(/\p{Cc}+/gu, ' ').trim();
    if (!words) throw new Error('Type some text to send');
    if (words.length > MAX_LYRIC_LENGTH) throw new Error(`Text is limited to ${MAX_LYRIC_LENGTH} characters`);
    if (!this.enabled) throw new Error('Turn on the virtual MIDI 2.0 input port first');
    let packets;
    if (kind === 'assistive') packets = this.sendAssistive(words);
    else this.emitPackets(packets = flex.lyric(words));
    return { text: words, packets: packets.length, receivers: this.umpListeners.size };
  }

  currentBarContext() {
    const phrase = this.currentPhrase;
    const beat = this.session?.beat ?? 0;
    const barIdx = phrase ? clamp(Math.floor(beat / 4), 0, Math.max(0, phrase.bars.length - 1)) : 0;
    const bar = phrase?.bars?.[barIdx];
    return {
      barIdx,
      bar,
      energy: this.options.energy,
      intensity: this.options.intensity,
      tension: bar?.tension ?? 0.45,
      tempo: this.options.tempo,
      nowMs: Date.now()
    };
  }

  emitPhraseFlexData(phrase) {
    if (!this.flexData || !phrase) return;
    const o = this.options;
    const isWaltz = o.genre === 'waltz';
    const packets = [
      flex.tempo(o.tempo),
      flex.timeSignature(isWaltz ? 3 : 4, 2, 8),
      flex.metronome({ clocksPerPrimary: 24, barAccent1: isWaltz ? 3 : 4, subdiv1: 2 }),
      flex.keySignature(phrase.root ?? o.root, phrase.mode ?? o.mode),
      ...flex.projectName('AudioBus Composer'),
      ...flex.compositionName(`${o.genre} · ${o.emotion} (${o.algorithm})`),
      ...flex.clipName(phrase.section || `Phrase ${phrase.index + 1}`)
    ];
    this.emitPackets(packets);
  }

  emitBarData(phrase, barIdx) {
    const bar = phrase?.bars?.[barIdx];
    const barKey = `${phrase?.index ?? 0}:${barIdx}`;
    if (!bar || barKey === this.lastBarKey) return;
    this.lastBarKey = barKey;
    const packets = [];
    if (this.flexData && bar.chord) {
      packets.push(flex.chordName(bar.chord));
      const label = bar.roman ? `${bar.chord} (${bar.roman})` : bar.chord;
      packets.push(...flex.textEvent(label));
    }
    if (this.pianoProfileEnabled) {
      packets.push(...this.piano.onBarChange({
        barIdx,
        genre: this.options.genre,
        emotion: this.options.emotion,
        energy: this.options.energy,
        mpe: this.mpe
      }));
    }
    this.emitPackets(packets);
  }

  updateNowPlaying() {
    const phrase = this.currentPhrase;
    if (!this.playing || !phrase) {
      this.nowPlaying = null;
      return false;
    }
    const { barIdx, bar } = this.currentBarContext();
    const changed = this.lastBar !== barIdx || this.nowPlaying?.phraseIndex !== phrase.index || this.nowPlaying?.chord !== (bar?.chord ?? '');
    this.lastBar = barIdx;
    this.nowPlaying = {
      phraseIndex: phrase.index,
      section: phrase.section,
      mode: phrase.mode,
      chord: bar?.chord ?? '',
      bar: barIdx + 1,
      bars: phrase.bars.length
    };
    this.emitBarData(phrase, barIdx);
    return changed;
  }

  handleDispatch(record) {
    const bytes = record.bytes;
    if (!bytes || !bytes.length) return;
    const status = bytes[0] & 0xf0;
    const channel1 = (bytes[0] & 0x0f) + 1;

    if (status === 0xc0) {
      this.emitPackets(this.translator.programChange(channel1, bytes[1] ?? 0));
      return;
    }

    if (status === 0x90 && (bytes[2] ?? 0) > 0) {
      const event = this.eventsById.get(record.eventId) ?? {
        id: record.eventId,
        part: channel1 === 10 ? 'percussion' : 'melody',
        channel: channel1,
        pitch: bytes[1] ?? 60,
        velocity: (bytes[2] ?? 64) / 127,
        duration: 0.5
      };
      const ctx = {
        ...this.currentBarContext(),
        pianoProfile: this.pianoProfileEnabled ? this.piano : null,
        drumProfile: this.drumProfileEnabled ? this.drums : null
      };
      this.emitPackets(this.translator.noteOn(event, ctx));
      if (this.updateNowPlaying()) this.emit('change');
      return;
    }

    if (status === 0x80 || (status === 0x90 && (bytes[2] ?? 0) === 0)) {
      const event = this.eventsById.get(record.eventId);
      const releaseVel = this.pianoProfileEnabled && event && event.part !== 'percussion'
        ? this.piano.releaseVelocity(event, { energy: this.options.energy })
        : undefined;
      this.emitPackets(this.translator.noteOff(record.eventId, releaseVel));
    }
  }

  async start() {
    const mod = await this.ensureLoaded();
    let portChanged = false;
    if (!this.enabled) {
      this.enabled = true;
      portChanged = true;
    }
    if (this.playing) this.stop();

    this.packetCount = 0;
    this.lastBar = -1;
    this.lastBarKey = '';
    this.drums.reset();
    this.eventsById.clear();
    this.currentPhrase = null;
    this.playing = true;

    // Emit MPE Configuration Message + Pitch Bend Sensitivity before music begins.
    this.emitPackets(this.translator.configure());

    const sink = { label: VIRTUAL_INPUT_NAME, send() {} };
    const composerOpts = this.toComposerOptions();

    this.session = new mod.ComposerSession(composerOpts, sink, {
      onPhrase: phrase => {
        this.currentPhrase = phrase;
        // Keep a bounded lookup map so carried notes from the previous phrase still resolve.
        if (this.eventsById.size > 4096) this.eventsById.clear();
        for (const event of phrase.events) this.eventsById.set(event.id, event);
        this.emitPhraseFlexData(phrase);
        if (this.pianoProfileEnabled) {
          this.emitPackets(this.piano.onPhraseStart({
            genre: this.options.genre,
            emotion: this.options.emotion,
            energy: this.options.energy,
            mpe: this.mpe
          }));
        }
        if (this.drumProfileEnabled) {
          this.emitPackets(this.drums.onPhraseStart({ genre: this.options.genre }));
        }
        this.updateNowPlaying();
        // Only a new section is worth interrupting the listener for.
        if (phrase.section && phrase.section !== this.announcedSection) {
          this.announcedSection = phrase.section;
          this.announce(`New section: ${spoken(phrase.section)}`);
        }
        this.emit('change');
      },
      onRevise: phrase => {
        this.currentPhrase = phrase;
        for (const event of phrase.events) this.eventsById.set(event.id, event);
        this.updateNowPlaying();
        this.emit('change');
      },
      onEvent: record => this.handleDispatch(record),
      onStop: () => {
        if (this.playing) this.cleanupPlayback();
      },
      onError: error => {
        console.error('Mock MIDI 2.0 instrument error:', error?.message || error);
      }
    }, { maxGapMs: 2000 });

    const o = this.options;
    this.announcedSection = '';
    this.announce(`Playing ${spoken(o.genre)} music, mood ${spoken(o.emotion)}, ${o.tempo} beats per minute, M P E ${this.mpe ? 'on' : 'off'}`);
    this.session.start();

    this.expressionTimer = setInterval(() => {
      if (!this.playing) return;
      const packets = this.translator.expressionTick(Date.now(), this.currentBarContext());
      this.emitPackets(packets);
      if (this.updateNowPlaying()) this.emit('change');
    }, EXPRESSION_INTERVAL_MS);
    if (this.expressionTimer.unref) this.expressionTimer.unref();

    if (portChanged) this.emit('port-change');
    this.emit('change');
    return this.status();
  }

  cleanupPlayback() {
    if (this.expressionTimer) {
      clearInterval(this.expressionTimer);
      this.expressionTimer = null;
    }
    this.playing = false;
    this.nowPlaying = null;
    if (this.pianoProfileEnabled) this.emitPackets(this.piano.releasePedals({ mpe: this.mpe }));
    this.drums.reset();
    this.emitPackets(this.translator.releaseAll());
    this.emit('change');
  }

  stop() {
    const wasPlaying = this.playing;
    if (this.expressionTimer) {
      clearInterval(this.expressionTimer);
      this.expressionTimer = null;
    }
    const session = this.session;
    this.session = null;
    this.playing = false;
    this.nowPlaying = null;
    if (session) {
      try { session.stop('stopped'); } catch {}
    }
    if (this.pianoProfileEnabled) this.emitPackets(this.piano.releasePedals({ mpe: this.mpe }));
    this.drums.reset();
    this.emitPackets(this.translator.releaseAll());
    this.eventsById.clear();
    this.currentPhrase = null;
    this.lastBarKey = '';
    if (wasPlaying) this.announce('Stopped');
    this.emit('change');
    return this.status();
  }

  toComposerOptions() {
    const o = this.options;
    return {
      seed: o.seed,
      genre: o.genre,
      emotion: o.emotion,
      tempo: o.tempo,
      energy: o.energy,
      intensity: o.intensity,
      root: o.root,
      mode: o.mode,
      algorithm: o.algorithm,
      tuning: o.tuning === 'equal' ? undefined : o.tuning,
      parts: [...o.parts],
      programs: o.programs
    };
  }

  async configure(patch = {}) {
    await this.ensureLoaded();
    let portChanged = false;
    const before = { ...this.options, mpe: this.mpe };
    const assistiveTurnedOn = patch.assistiveText === true && !this.assistiveText;
    if (typeof patch.assistiveText === 'boolean') this.assistiveText = patch.assistiveText;

    if (typeof patch.enabled === 'boolean' && patch.enabled !== this.enabled) {
      if (!patch.enabled && this.playing) this.stop();
      this.enabled = patch.enabled;
      portChanged = true;
    }

    if (typeof patch.mpe === 'boolean' && patch.mpe !== this.translator.mpe) {
      if (this.playing && this.pianoProfileEnabled) this.emitPackets(this.piano.releasePedals({ mpe: this.mpe }));
      const packets = this.translator.setMpe(patch.mpe);
      if (this.playing) this.emitPackets(packets);
    }

    if (typeof patch.flexData === 'boolean') this.flexData = patch.flexData;
    if (typeof patch.pianoProfile === 'boolean' && patch.pianoProfile !== this.pianoProfileEnabled) {
      if (!patch.pianoProfile && this.playing) this.emitPackets(this.piano.releasePedals({ mpe: this.mpe }));
      this.pianoProfileEnabled = patch.pianoProfile;
    }
    if (typeof patch.drumProfile === 'boolean') this.drumProfileEnabled = patch.drumProfile;

    const next = { ...this.options };
    if (typeof patch.seed === 'string' && patch.seed.trim()) next.seed = patch.seed.trim().slice(0, 128);
    if (this.catalog.genres.includes(patch.genre)) next.genre = patch.genre;
    if (this.catalog.emotions.includes(patch.emotion)) next.emotion = patch.emotion;
    if (this.catalog.algorithms.includes(patch.algorithm)) next.algorithm = patch.algorithm;
    if (this.catalog.modes.includes(patch.mode)) next.mode = patch.mode;
    if (this.catalog.tunings.includes(patch.tuning)) next.tuning = patch.tuning;
    if (Number.isFinite(patch.tempo)) next.tempo = Math.round(clamp(patch.tempo, 30, 240));
    if (Number.isFinite(patch.energy)) next.energy = clamp(patch.energy, 0, 1);
    if (Number.isFinite(patch.intensity)) next.intensity = clamp(patch.intensity, 0, 1);
    if (Number.isInteger(patch.root) && patch.root >= 0 && patch.root <= 11) next.root = patch.root;
    if (typeof patch.programs === 'boolean') next.programs = patch.programs;
    if (Array.isArray(patch.parts)) {
      const valid = [...new Set(patch.parts.filter(p => this.catalog.parts.includes(p)))];
      if (valid.length) next.parts = valid;
    }

    this.options = next;
    if (this.session && this.playing) {
      this.session.update(this.toComposerOptions());
    }

    if (portChanged) this.emit('port-change');
    if (assistiveTurnedOn) this.announce(`Spoken descriptions on. The instrument is ${this.playing ? 'playing' : 'stopped'}.`);
    const changes = describeChanges(before, { ...this.options, mpe: this.mpe });
    if (changes) this.announce(changes);
    this.emit('change');
    return this.status();
  }

  async randomize() {
    const mod = await this.ensureLoaded();
    const pick = list => list[Math.floor(Math.random() * list.length)];
    const genre = pick(this.catalog.genres);
    const profile = mod.GENRE_PROFILES?.[genre];
    const tempo = profile?.tempo
      ? Math.round(profile.tempo[0] + Math.random() * (profile.tempo[1] - profile.tempo[0]))
      : Math.round(80 + Math.random() * 64);
    const patch = {
      genre,
      emotion: pick(this.catalog.emotions),
      algorithm: pick(this.catalog.algorithms),
      root: Math.floor(Math.random() * 12),
      mode: 'auto',
      tempo,
      energy: Math.round((0.3 + Math.random() * 0.6) * 20) / 20,
      intensity: Math.round((0.4 + Math.random() * 0.5) * 20) / 20,
      seed: `jam-${Math.random().toString(36).slice(2, 8)}`
    };
    await this.configure(patch);
    if (!this.playing) await this.start();
    return this.status();
  }

  status() {
    return {
      enabled: this.enabled,
      playing: this.playing,
      mpe: this.translator.mpe,
      flexData: this.flexData,
      pianoProfile: this.pianoProfileEnabled,
      drumProfile: this.drumProfileEnabled,
      assistiveText: this.assistiveText,
      announcement: this.announcement,
      portName: VIRTUAL_INPUT_NAME,
      activeVoices: this.translator.activeCount,
      packetCount: this.packetCount,
      nowPlaying: this.nowPlaying,
      options: { ...this.options, parts: [...this.options.parts] },
      catalog: this.catalog
    };
  }

  destroy() {
    this.stop();
    this.umpListeners.clear();
  }
}

module.exports = {
  MockInstrument,
  VIRTUAL_INPUT_ID,
  VIRTUAL_INPUT_NAME,
  VIRTUAL_INPUT_INDEX
};
