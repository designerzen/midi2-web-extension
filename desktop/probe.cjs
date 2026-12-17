'use strict';
// Asks one device to describe itself (UMP Stream endpoint discovery, then MIDI-CI discovery).
// This sends messages to the hardware, so it only runs when the user asks for it.
const library = () => import('../lib/midi2.js');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function probe({ backend, input, output, busy = () => false, timeout = 1200, lib = library() }) {
  const { streamPackets, packets, parseUMP, EndpointCollector, ciMessages, parseCI, randomMUID } = await lib;
  if (input.protocol !== 2 || output.protocol !== 2) throw new Error('Only MIDI 2.0 endpoints can be asked. MIDI 1.0 ports do not carry these messages.');
  if (busy(input)) throw new Error('This input is in use by a browser or the device reader. Close it there and try again.');
  const endpoint = new EndpointCollector(), devices = [], muid = randomMUID(), sysex = new Map();
  let asked = false;
  const onPacket = (_index, words) => {
    let message;
    try { message = parseUMP(words); } catch { return; }
    if (endpoint.add(message)) {
      if (message.type === 'endpointinfo' && !asked && message.functionBlocks) { asked = true; send(streamPackets.functionBlockDiscovery()); }
    } else if (message.type === 'sysex') {
      const bytes = message.part < 2 ? [] : sysex.get(message.group);
      if (!bytes) return;
      bytes.push(...message.data);
      if (message.part === 1 || message.part === 2) { sysex.set(message.group, bytes); return; }
      sysex.delete(message.group);
      let reply = null;
      try { reply = parseCI(bytes); } catch {}
      if (reply?.type === 'discoveryreply' && reply.destination === muid && !devices.some(d => d.source === reply.source)) devices.push(reply);
    }
  };
  const send = words => { try { backend.sendUmp(output.index, words); } catch {} };
  backend.openUmpInput(input.index, onPacket);
  try {
    backend.openUmpOutput(output.index);
    try {
      send(streamPackets.endpointDiscovery());
      await sleep(timeout);
      if (!endpoint.info) throw new Error('The device did not answer. It may not support UMP endpoint discovery.');
      for (const words of packets.sysex(ciMessages.discoveryInquiry({ source: muid }))) send(words);
      await sleep(Math.min(timeout, 600));
    } finally { try { backend.closeUmpOutput(output.index); } catch {} }
  } finally { backend.closeUmpInput(input.index); }
  return { ...endpoint.result(), ci: devices.map(d => ({ muid: d.source, identity: d.identity, categories: d.categories, maxSysexSize: d.maxSysexSize })) };
}
module.exports = { probe };
