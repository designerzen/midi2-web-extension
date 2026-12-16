'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const library = import('../lib/midi2.js');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const text = (status, format, ...bytes) => {
  const b = [...bytes, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0].slice(0, 14);
  const word = i => (b[i] << 24 | b[i + 1] << 16 | b[i + 2] << 8 | b[i + 3]) >>> 0;
  return [(0xf0000000 | format << 26 | status << 16 | b[0] << 8 | b[1]) >>> 0, word(2), word(6), word(10)];
};

test('UMP Stream messages match the reference byte layouts', async () => {
  const { streamPackets, parseUMP } = await library;
  assert.deepEqual(streamPackets.endpointDiscovery(), [0xf0000101, 31, 0, 0]);
  assert.deepEqual(streamPackets.functionBlockDiscovery(), [0xf010ff03, 0, 0, 0]);
  assert.deepEqual(streamPackets.streamConfigurationRequest(2), [0xf0050200, 0, 0, 0]);
  assert.equal(parseUMP(streamPackets.endpointDiscovery()).type, 'endpointdiscovery');
  const identity = parseUMP([0xf0020000, 0x00002109, 0x302e3100, 0x05000400]);
  assert.equal(identity.type, 'deviceidentity');
  assert.deepEqual(identity.manufacturer, [0, 0x21, 0x09]);
  assert.equal(identity.family, 0x30 | 0x2e << 7);
  assert.equal(identity.revision, 5 | 4 << 14);
  const info = parseUMP([0xf0010101, 0x03000300, 0, 0]);
  assert.deepEqual([info.type, info.functionBlocks, info.protocols, info.staticFunctionBlocks], ['endpointinfo', 3, { midi1: true, midi2: true }, false]);
  assert.equal(parseUMP([0xf0010101, 0x83000000, 0, 0]).staticFunctionBlocks, true);
  const block = parseUMP([0xf0118005, 0x00040100, 0, 0]);
  assert.equal(block.type, 'functionblockinfo');
  assert.deepEqual([block.block, block.active, block.direction, block.firstGroup, block.groups, block.ciVersion], [0, true, 'input', 0, 4, 1]);
  assert.equal(parseUMP([0xf0ff0000, 0, 0, 0]).type, 'stream');
});

test('endpoint names that span packets are put back together', async () => {
  const { EndpointCollector, parseUMP } = await library;
  const collector = new EndpointCollector(), bytes = [...Buffer.from('A long device name')];
  collector.add(parseUMP([0xf0010101, 0x01000300, 0, 0]));
  collector.add(parseUMP(text(0x03, 1, ...bytes.slice(0, 14))));
  assert.equal(collector.result().name, undefined);
  collector.add(parseUMP(text(0x03, 3, ...bytes.slice(14))));
  collector.add(parseUMP(text(0x12, 0, 0x00, ...Buffer.from('Main'))));
  assert.equal(collector.complete, false);
  collector.add(parseUMP([0xf0118005, 0x00040100, 0, 0]));
  assert.equal(collector.complete, true);
  const result = collector.result();
  assert.equal(result.name, 'A long device name');
  assert.equal(result.functionBlocks[0].groups, 4);
});

test('MIDI-CI messages match the reference byte vectors', async () => {
  const { ciMessages, parseCI, ci } = await library;
  const bytes = ciMessages.discoveryInquiry({ source: 0x01223344, identity: { manufacturer: [0x7d, 0, 0], family: 0, model: 0, revision: 0 }, categories: 4, maxSysexSize: 512 });
  assert.deepEqual(bytes.slice(0, 13), [0x7e, 0x7f, 0x0d, 0x70, 2, 0x44, 0x66, 0x08, 0x09, 0x7f, 0x7f, 0x7f, 0x7f]);
  const parsed = parseCI(bytes);
  assert.equal(parsed.type, 'discoveryinquiry');
  assert.equal(parsed.source, 0x01223344 & 0x0fffffff);
  assert.equal(parsed.destination, ci.broadcast);
  assert.equal(parsed.maxSysexSize, 512);
  assert.equal(parsed.categories.profiles, true);
  assert.equal(parseCI([0x7e, 0x7f, 0x09, 0x01]), null);
  assert.throws(() => parseCI([...bytes.slice(0, 13), 0, 0]), /Truncated/);
  const profile = [0x7e, 0x00, 0x01, 0x02, 0x03];
  const reply = parseCI(ciMessages.profileInquiryReply({ source: 5, destination: 6, enabled: [profile], disabled: [[0x7e, 1, 2, 3, 4]] }));
  assert.deepEqual([reply.type, reply.enabled, reply.disabled], ['profilereply', [profile], [[0x7e, 1, 2, 3, 4]]]);
  const on = parseCI(ciMessages.setProfileOn({ source: 5, destination: 6, profile, scope: 3, channels: 2 }));
  assert.deepEqual([on.type, on.deviceId, on.channels, on.profile], ['profileon', 3, 2, profile]);
  assert.equal(parseCI(ciMessages.profileEnabled({ source: 5, profile })).type, 'profileenabled');
  assert.equal(parseCI(ciMessages.invalidateMUID({ source: 5, target: 9 })).target, 9);
  assert.throws(() => ciMessages.profileInquiry({ source: 0x10000000, destination: 1 }), RangeError);
});

// A device behind a fake MIDI 2.0 access: what the library sends is answered by `respond`.
function device(respond) {
  const access = new EventTarget(), sent = [];
  const input = Object.assign(new EventTarget(), { id: 'in', name: 'Synth', type: 'input', state: 'connected', connection: 'closed', async open() { this.connection = 'open'; }, async close() {} });
  const reply = words => { const event = new Event('umpmessage'); event.data = Uint32Array.from(words); event.receivedTime = 1; input.dispatchEvent(event); };
  const output = Object.assign(new EventTarget(), { id: 'out', name: 'Synth', type: 'output', state: 'connected', connection: 'closed', async open() { this.connection = 'open'; }, async close() {}, clear() {},
    async sendUMP(words) { sent.push(Array.from(words)); await pause(0); respond(Array.from(words), reply, sent); } });
  Object.assign(access, { inputs: new Map([['in', input]]), outputs: new Map([['out', output]]), sysexEnabled: true, capabilities: {}, async close() {} });
  return { access, sent, reply };
}
async function connect(respond) {
  const { connectMIDI2 } = await library, fake = device(respond);
  const client = await connectMIDI2({ navigator: { requestMIDI2Access: async () => fake.access }, sysex: true, reconnect: false });
  return { client, ...fake };
}

test('discoverEndpoint asks for the blocks the endpoint reports and returns one description', async () => {
  const { client } = await connect((words, reply) => {
    if (words[0] === 0xf0000101) {
      reply([0xf0010101, 0x01000300, 0, 0]);
      reply([0xf0020000, 0x00002109, 0x302e3100, 0x05000400]);
      reply(text(0x03, 0, ...Buffer.from('Synth')));
    } else if (words[0] === 0xf010ff03) {
      reply([0xf0118005, 0x00040100, 0, 0]);
      reply(text(0x12, 0, 0x00, ...Buffer.from('Keys')));
    }
  });
  const found = await client.discoverEndpoint('in', 'out', { timeout: 2000 });
  assert.equal(found.name, 'Synth');
  assert.deepEqual(found.protocols, { midi1: true, midi2: true });
  assert.equal(found.functionBlocks.length, 1);
  assert.equal(found.functionBlocks[0].name, 'Keys');
  assert.equal(found.identity.family, 0x30 | 0x2e << 7);
  await client.close();
});

test('discoverEndpoint fails clearly when nothing answers', async () => {
  const { client } = await connect(() => {});
  await assert.rejects(client.discoverEndpoint('in', 'out', { timeout: 60 }), /timed out|No reply/);
  await assert.rejects(client.discoverEndpoint('in', 'nope'), RangeError);
  await client.close();
});

test('MIDI-CI discovery and profile changes work against a responder', async () => {
  const { ciMessages, parseCI, packets } = await library, deviceMUID = 0x0abcdef, profile = [0x7e, 1, 2, 3, 4];
  const speak = (bytes, reply) => { for (const words of packets.sysex(bytes)) reply(words); };
  const heard = [];
  const { client } = await connect((words, reply, sent) => {
    // Reassemble the library's SysEx and answer as a device would.
    heard.push(words);
    const part = words[0] >>> 20 & 15;
    if (part !== 0 && part !== 3) return;
    const mine = [];
    for (const w of sent.filter(w => w[0] >>> 28 === 3)) {
      const count = w[0] >>> 16 & 15, b = [w[0] >>> 8 & 255, w[0] & 255, w[1] >>> 24, w[1] >>> 16 & 255, w[1] >>> 8 & 255, w[1] & 255];
      if ((w[0] >>> 20 & 15) <= 1) mine.length = 0;
      mine.push(...b.slice(0, count));
    }
    const message = parseCI(mine);
    if (!message) return;
    if (message.type === 'discoveryinquiry') speak(ciMessages.discoveryReply({ source: deviceMUID, destination: message.source, categories: 4 }), reply);
    if (message.type === 'profileinquiry') speak(ciMessages.profileInquiryReply({ source: deviceMUID, destination: message.source, enabled: [], disabled: [profile] }), reply);
    if (message.type === 'profileon') speak(ciMessages.profileEnabled({ source: deviceMUID, destination: message.source, profile }), reply);
  });
  const found = await client.discoverCI('in', 'out', { timeout: 300 });
  assert.equal(found.length, 1);
  assert.equal(found[0].source, deviceMUID);
  assert.equal(found[0].categories.profiles, true);
  const profiles = await client.inquireProfiles('in', 'out', { source: found.muid, destination: deviceMUID, timeout: 1000 });
  assert.deepEqual(profiles.disabled, [profile]);
  const done = await client.setProfile('in', 'out', { source: found.muid, destination: deviceMUID, profile, timeout: 1000 });
  assert.equal(done.type, 'profileenabled');
  await client.close();
});

test('MIDI-CI needs SysEx access and surfaces a refusal', async () => {
  const { ciMessages, packets } = await library;
  const { client, access } = await connect(() => {});
  access.sysexEnabled = false;
  await assert.rejects(client.discoverCI('in', 'out'), { name: 'NotAllowedError' });
  await client.close();
  const refuser = await connect((words, reply) => {
    if ((words[0] >>> 20 & 15) === 3) for (const w of packets.sysex([0x7e, 0x7f, 0x0d, 0x7f, 2, 6, 0, 0, 0, 5, 0, 0, 0, 0x22, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], {})) reply(w);
  });
  await assert.rejects(refuser.client.setProfile('in', 'out', { source: 5, destination: 6, profile: [0x7e, 1, 2, 3, 4], timeout: 500 }), /refused/);
  await refuser.client.close();
});
