'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { flex } = require('../host/ump-profiles.cjs');
const { AssistiveReader } = require('../host/assistive-reader.cjs');
const { tapInputs } = require('../host/input-tap.cjs');

const collect = () => {
  const reader = new AssistiveReader(), heard = [];
  reader.on('text', message => heard.push(message));
  return { reader, heard };
};

test('reads back exactly the assistive text that was sent, at any length', () => {
  const { reader, heard } = collect();
  const samples = ['Stopped', 'exactly12byt', 'Filter cutoff, 3012 hertz', 'Café ♪ E♭ minor, a much longer description 🎹'];
  for (const text of samples) for (const words of flex.assistiveText(text)) reader.push('mock', words);
  assert.deepEqual(heard.map(h => h.text), samples);
});

test('interleaved sources stay separate; lyrics, notes and broken messages are ignored', () => {
  const { reader, heard } = collect();
  const a = flex.assistiveText('the first device is talking'), b = flex.assistiveText('and so is the second one');
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]) reader.push('a', a[i]);
    if (b[i]) reader.push('b', b[i]);
  }
  assert.deepEqual(heard.map(h => h.text).sort(), ['and so is the second one', 'the first device is talking']);
  heard.length = 0;
  for (const words of [...flex.lyric('la la'), ...flex.textEvent('Am'), [0x40903c00, 0xffff0000]]) reader.push('a', words);
  for (const words of a.slice(1)) reader.push('c', words); // start missed
  for (let i = 0; i < 200; i++) reader.push('d', a[i === 0 ? 0 : 1]); // never ends
  assert.deepEqual(heard, []);
});

test('an input is shared between the app and the bridge, and closed when neither needs it', () => {
  const native = new Map(), log = [];
  const backend = {
    openUmpInput: (id, fn) => { log.push(`open ${id}`); native.set(id, fn); },
    closeUmpInput: id => { log.push(`close ${id}`); native.delete(id); }
  };
  const app = [], browser = [];
  const tap = tapInputs(backend, (_id, words) => app.push(words[0]));
  const device = { index: 0, id: 'synth', name: 'Synth' };
  tap.watch([device]);
  tap.openUmpInput(0, (_id, words) => browser.push(words[0]));
  native.get(0)(0, [1]);
  tap.watch([]);
  native.get(0)(0, [2]);
  tap.watch([device]);
  tap.closeUmpInput(0);
  native.get(0)(0, [3]);
  tap.watch([]);
  assert.deepEqual(app, [1, 3]);
  assert.deepEqual(browser, [1, 2]);
  assert.deepEqual(log, ['open 0', 'close 0']);
});
