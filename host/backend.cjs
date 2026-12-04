'use strict';
const path = require('node:path');
function createBackend({ mock = false } = {}) {
  if (mock) {
    const listeners = new Map();
    return {
      getCapabilities: () => ({ backend: 'Demo loopback (no hardware)', umpSupport: true, midi2Support: true, mock: true, scheduledOutput: false }),
      getUmpInputs: () => [{ index: 0, id: 'demo-loopback', name: 'Demo UMP loopback', protocol: 2 }],
      getUmpOutputs: () => [{ index: 0, id: 'demo-loopback', name: 'Demo UMP loopback', protocol: 2 }],
      openUmpInput: (id, fn) => listeners.set(id, fn), closeUmpInput: id => listeners.delete(id),
      openUmpOutput() {}, closeUmpOutput() {},
      sendUmp: (id, words) => listeners.get(id)?.(id, [...words], 0)
    };
  }
  const binding = require(path.join(__dirname, '../build/Release/midi2-native.node'));
  return binding;
}
module.exports = { createBackend };
