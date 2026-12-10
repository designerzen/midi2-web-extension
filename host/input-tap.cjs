'use strict';
// Lets the desktop app read MIDI inputs alongside the browsers. A native input has one
// callback, so it is opened once and shared; it closes when nobody needs it.

function tapInputs(backend, onPacket) {
  const clients = new Map(); // index -> callback registered by the bridge session
  const open = new Set(); // indexes opened natively
  const watched = new Map(); // index -> device identity
  const ensure = index => {
    if (open.has(index)) return;
    backend.openUmpInput(index, (id, words, timestamp) => {
      if (watched.has(index)) onPacket(index, words);
      clients.get(index)?.(id, words, timestamp);
    });
    open.add(index);
  };
  const release = index => {
    if (clients.has(index) || watched.has(index) || !open.delete(index)) return;
    backend.closeUmpInput(index);
  };
  return {
    ...backend,
    openUmpInput(index, callback) {
      clients.set(index, callback);
      try { ensure(index); }
      catch (error) { clients.delete(index); throw error; }
    },
    closeUmpInput(index) { clients.delete(index); release(index); },
    // Reads exactly these devices; call again whenever the device list changes.
    watch(devices) {
      const wanted = new Map(devices.map(d => [d.index, `${d.id}:${d.name}`]));
      for (const [index, identity] of watched) {
        if (wanted.get(index) !== identity) { watched.delete(index); release(index); }
      }
      for (const [index, identity] of wanted) {
        if (watched.has(index)) continue;
        // A device another program holds is skipped and tried again next time.
        try { ensure(index); watched.set(index, identity); }
        catch (error) { console.error('Cannot read MIDI input:', error.message); }
      }
    }
  };
}

module.exports = { tapInputs };
