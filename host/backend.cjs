'use strict';
const path = require('node:path');
const { VIRTUAL_INPUT_INDEX } = require('./mock-instrument.cjs');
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
function attachVirtualInput(base, instrument) {
  let activeListener = null;
  return {
    getCapabilities: () => base ? base.getCapabilities() : { backend: 'Virtual MIDI 2.0 Instrument', umpSupport: true, midi2Support: true, mock: true, scheduledOutput: false },
    getUmpInputs: () => [...(base ? base.getUmpInputs() : []), ...(instrument.enabled ? [instrument.portDescriptor()] : [])],
    getUmpOutputs: () => base ? base.getUmpOutputs() : [],
    openUmpInput(id, fn) {
      if (id === VIRTUAL_INPUT_INDEX) {
        if (activeListener) instrument.offUmp(activeListener);
        activeListener = fn;
        instrument.onUmp(fn);
        return;
      }
      base?.openUmpInput(id, fn);
    },
    closeUmpInput(id) {
      if (id === VIRTUAL_INPUT_INDEX) {
        if (activeListener) { instrument.offUmp(activeListener); activeListener = null; }
        return;
      }
      base?.closeUmpInput(id);
    },
    openUmpOutput: id => base?.openUmpOutput(id),
    closeUmpOutput: id => base?.closeUmpOutput(id),
    sendUmp: (id, words) => base?.sendUmp(id, words)
  };
}
module.exports = { createBackend, attachVirtualInput };
