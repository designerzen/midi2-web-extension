'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ump } = require('../host/ump-mpe.cjs');
const { flex } = require('../host/ump-profiles.cjs');
const { OutputMonitor, categorize } = require('../host/output-monitor.cjs');
const { MockInstrument } = require('../host/mock-instrument.cjs');

test('packets are grouped into notes, expression, controls and text', () => {
  assert.equal(categorize(ump.noteOn(60)), 'notes');
  assert.equal(categorize(ump.noteOff(60)), 'notes');
  assert.equal(categorize(ump.pitchBend(0)), 'expression');
  assert.equal(categorize(ump.controlChange(74, 0.5)), 'expression');
  assert.equal(categorize(ump.perNoteController(60, 74, 0.5)), 'expression');
  assert.equal(categorize(ump.controlChange(64, 1)), 'controls');
  assert.equal(categorize(ump.programChange(1)), 'controls');
  assert.equal(categorize(ump.registeredController(0, 6, 0)), 'controls');
  assert.equal(categorize(flex.tempo(120)), 'text');
});

test('totals, rate, sounding notes and recent notes follow the stream', () => {
  let time = 100000;
  const monitor = new OutputMonitor({ now: () => time });
  monitor.record([ump.noteOn(60, { channel: 1, velocity16: 500 }), ump.noteOn(64), ump.pitchBend(0)]);
  time += 500;
  monitor.record([ump.noteOff(64), flex.tempo(120)]);
  time += 500;
  const shot = monitor.snapshot();
  assert.equal(shot.total, 5);
  assert.equal(shot.perSecond, 5);
  assert.deepEqual(shot.totals, { notes: 3, expression: 1, controls: 0, text: 1 });
  assert.deepEqual(shot.sounding, ['C4']);
  assert.deepEqual(shot.recent.map(r => r.name), ['E4', 'C4']);
  assert.deepEqual([shot.recent[1].channel, shot.recent[1].velocity], [2, 500]);
  assert.deepEqual(shot.history.slice(-3), [[2, 1, 0, 0], [1, 0, 0, 1], [0, 0, 0, 0]]);
});

test('history and the recent list stay bounded, and reset clears everything', () => {
  let time = 0;
  const monitor = new OutputMonitor({ now: () => time });
  for (let i = 0; i < 500; i++) { time += 500; monitor.record([ump.noteOn(i % 128)]); }
  assert.equal(monitor.snapshot().history.length, 60);
  assert.ok(monitor.buckets.size <= 61);
  assert.equal(monitor.snapshot().recent.length, 12);
  time += 60000;
  assert.equal(monitor.snapshot().perSecond, 0);
  monitor.reset();
  assert.equal(monitor.snapshot().total, 0);
});

test('the instrument reports what it sends even with no browser listening', async () => {
  const instrument = new MockInstrument();
  const monitor = new OutputMonitor();
  instrument.on('packets', packets => monitor.record(packets));
  try {
    await instrument.start();
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(monitor.snapshot().total, instrument.status().packetCount);
    instrument.stop();
    assert.deepEqual(monitor.snapshot().sounding, []);
  } finally {
    instrument.destroy();
  }
});
