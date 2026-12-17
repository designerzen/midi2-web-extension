'use strict';
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DeviceLookup, connectedPorts } = require('../desktop/device-lookup.cjs');

let catalogue;
before(async () => { catalogue = new DeviceLookup(); await catalogue.load(); });
function lookup(options) {
  const instance = new DeviceLookup(options);
  instance.profiles = catalogue.profiles;
  instance.match = catalogue.match;
  return instance;
}
const input = (id = 'keyboard-1', name = 'minilogue', index = 0) => ({ id, name, index, protocol: 1 });

test('bundled midi-devices catalogue matches existing ports and wrapped native names offline', () => {
  const devices = lookup();
  assert.ok(devices.profiles.size > 200);
  const ports = devices.connected([input(), input('keyboard-2', 'MIDIIN2 (MPK mini 3)', 1)], []);
  assert.equal(ports[0].profile.id, 'korg-minilogue');
  assert.equal(ports[1].profile.id, 'akai-mpk-mini-mk3');
  assert.equal(ports[0].source, 'automatic');
  assert.equal(ports[0].isNew, false);
});

test('new connections are identified, expire their New badge, and are detected again after unplug', () => {
  let time = 0;
  const devices = lookup({ now: () => time });
  devices.connected([], []);
  let ports = devices.connected([input()], []);
  assert.equal(ports[0].isNew, true);
  assert.equal(ports[0].profile.id, 'korg-minilogue');
  time = 15000;
  assert.equal(devices.connected([input()], [])[0].isNew, false);
  devices.connected([], []);
  time++;
  ports = devices.connected([input()], []);
  assert.equal(ports[0].isNew, true);
});

test('same-name hardware stays distinct while shared input/output IDs form one row', () => {
  const ports = connectedPorts([input('one'), input('two', 'minilogue', 1)], [input('one'), input('two', 'minilogue', 1)]);
  assert.equal(ports.length, 2);
  assert.deepEqual(ports.map(port => port.directions), [['In', 'Out'], ['In', 'Out']]);
  assert.notEqual(ports[0].key, ports[1].key);
  assert.equal(ports[0].canRemember, true);
  const duplicate = connectedPorts([input(), input('keyboard-1', 'minilogue', 1)], []);
  assert.equal(duplicate.length, 2);
  assert.ok(duplicate.every(port => !port.canRemember));
});

test('unknown, ambiguous and different-generation names require manual selection', () => {
  const ports = lookup().connected(['USB MIDI', 'Keyboard', 'minilogue xd', 'MPK mini'].map((name, index) => input(String(index), name, index)), []);
  assert.ok(ports.every(port => port.profile === null));
});

test('manual selection is remembered by stable identity, survives reindexing and can be reset', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'device-lookup-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'profiles.json');
  const devices = lookup({ file });
  const hardware = input('interface-1', 'USB MIDI');
  devices.select(devices.connected([hardware], [])[0], 'korg-minilogue');
  const restarted = lookup({ file });
  const port = restarted.connected([{ ...hardware, index: 4 }], [])[0];
  assert.equal(port.profile.id, 'korg-minilogue');
  assert.equal(port.source, 'manual');
  assert.equal(restarted.connected([input('interface-2', 'USB MIDI', 4)], [])[0].profile, null);
  restarted.select(port, null);
  assert.equal(restarted.connected([hardware], [])[0].profile, null);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {});
});

test('ports without stable IDs never inherit manual profiles after unplug or restart', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'device-lookup-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'profiles.json');
  const devices = lookup({ file });
  const hardware = input('', 'USB MIDI');
  const port = devices.connected([hardware], [])[0];
  assert.equal(port.canRemember, false);
  devices.select(port, 'korg-minilogue');
  assert.equal(devices.connected([hardware], [])[0].source, 'manual');
  assert.equal(fs.existsSync(file), false);
  assert.equal(lookup({ file }).connected([hardware], [])[0].profile, null);
  devices.connected([], []);
  assert.equal(devices.connected([hardware], [])[0].profile, null);
});

test('search finds manufacturer/model aliases and profile details include setup notes and manuals', () => {
  const devices = lookup();
  assert.equal(devices.search('KORG minilogue').items[0].id, 'korg-minilogue');
  assert.equal(devices.search('MPK mini 3').items[0].id, 'akai-mpk-mini-mk3');
  assert.equal(devices.search('no-such-device').total, 0);
  assert.equal(devices.search('').items.length, 30);
  const profile = devices.profile('korg-minilogue');
  assert.match(profile.notice, /MIDI Tx CC/);
  assert.ok(profile.documentation.length);
  assert.match(devices.documentationUrl(profile.id, 0), /^https:\/\//);
  assert.throws(() => devices.documentationUrl(profile.id, -1), /Unknown/);
  assert.throws(() => devices.profile('../package.json'), /Unknown/);
  assert.throws(() => devices.select(undefined, profile.id), /no longer connected/);
  assert.throws(() => devices.select({}, 'bogus'), /Unknown/);
  assert.throws(() => devices.search('x'.repeat(121)), /120/);
});

test('documentation opens only validated web links from installed profiles', () => {
  const devices = lookup();
  devices.profiles = new Map([['bad', { documentation: [{ url: 'file:///etc/passwd' }, { url: 'https://user:pass@example.com' }] }]]);
  assert.throws(() => devices.documentationUrl('bad', 0), /Unsupported/);
  assert.throws(() => devices.documentationUrl('bad', 1), /Unsupported/);
});
