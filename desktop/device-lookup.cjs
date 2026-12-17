'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Ports with a shared stable ID and name can share a row. Names alone cannot
// distinguish two identical keyboards, and native indices can change on unplug.
function connectedPorts(inputs, outputs) {
  const found = new Map();
  for (const [direction, ports] of [['In', inputs], ['Out', outputs]]) {
    const occurrences = new Map();
    for (const port of ports) {
      const stable = typeof port.id === 'string' && port.id.length > 0;
      const base = JSON.stringify(stable ? [port.id, port.name] : [direction, port.index, port.name]);
      const ordinal = occurrences.get(base) || 0;
      occurrences.set(base, ordinal + 1);
      const key = JSON.stringify([base, ordinal]);
      if (!found.has(key)) found.set(key, { key, name: port.name, canRemember: stable, endpoints: [], directions: [] });
      const item = found.get(key);
      item.endpoints.push({ ...port, direction });
      item.directions.push(direction);
    }
  }
  const values = [...found.values()];
  // Duplicate IDs/names are indistinguishable across reconnections.
  for (const item of values) {
    if (values.some(other => other !== item && other.endpoints[0].id === item.endpoints[0].id && other.name === item.name)) item.canRemember = false;
  }
  return values;
}

class DeviceLookup {
  constructor({ file, now = Date.now } = {}) {
    this.file = file;
    this.now = now;
    this.profiles = new Map();
    this.match = () => undefined;
    this.seen = new Map();
    this.started = false;
    this.choices = new Map();
    this.temporaryChoices = new Map();
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved && !Array.isArray(saved) && typeof saved === 'object') {
        this.choices = new Map(Object.entries(saved).filter(([, id]) => typeof id === 'string'));
      }
    } catch {}
  }

  async load() {
    const [{ MIDI_DEVICE_DIRECTORY, midiDeviceFolders }, { createMidiMatcher }] = await Promise.all([
      import('midi-devices'), import('midi-devices/midi-match.js')
    ]);
    for (const entry of midiDeviceFolders()) {
      const profile = JSON.parse(fs.readFileSync(path.join(MIDI_DEVICE_DIRECTORY, entry.path, `${entry.id}.json`), 'utf8'));
      this.profiles.set(profile.id, profile);
    }
    this.match = createMidiMatcher(this.profiles.values());
  }

  connected(inputs, outputs) {
    const ports = connectedPorts(inputs, outputs);
    const present = new Set(ports.map(port => port.key));
    for (const key of this.seen.keys()) if (!present.has(key)) this.seen.delete(key);
    for (const key of this.temporaryChoices.keys()) if (!present.has(key)) this.temporaryChoices.delete(key);
    const now = this.now();
    for (const port of ports) {
      if (!this.seen.has(port.key)) this.seen.set(port.key, this.started ? now : -Infinity);
      port.isNew = now - this.seen.get(port.key) < 15000;
      const selected = (port.canRemember ? this.choices : this.temporaryChoices).get(port.key);
      // Disagreeing endpoint matches require manual selection.
      const matches = new Set(port.endpoints.map(endpoint => this.match(endpoint)).filter(Boolean));
      const automatic = matches.size === 1 ? [...matches][0] : undefined;
      const id = this.profiles.has(selected) ? selected : automatic;
      const profile = this.profiles.get(id);
      port.profile = profile ? { id, name: profile.name, manufacturer: profile.manufacturer } : null;
      port.source = profile ? (id === selected ? 'manual' : 'automatic') : null;
    }
    this.started = true;
    return ports;
  }

  search(query) {
    if (typeof query !== 'string' || query.length > 120) throw new Error('Search must be at most 120 characters');
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const all = [...this.profiles.values()].filter(profile => {
      const text = [profile.id, profile.name, profile.manufacturer, profile.description, ...(profile.portNames || []), ...(profile.abilities || [])].join(' ').toLowerCase();
      return terms.every(term => text.includes(term));
    }).sort((a, b) => a.name.localeCompare(b.name));
    return { total: all.length, items: all.slice(0, 30).map(({ id, name, manufacturer, description }) => ({ id, name, manufacturer, description })) };
  }

  profile(id) {
    const profile = this.profiles.get(id);
    if (!profile) throw new Error('Unknown device profile');
    const { name, manufacturer, description, notice, abilities = [], documentation = [] } = profile;
    return { id, name, manufacturer, description, notice, abilities, documentation: documentation.map(({ title }, index) => ({ title, index })) };
  }

  select(port, id) {
    if (!port) throw new Error('This port is no longer connected');
    if (id !== null && !this.profiles.has(id)) throw new Error('Unknown device profile');
    if (!port.canRemember) {
      if (id === null) this.temporaryChoices.delete(port.key);
      else this.temporaryChoices.set(port.key, id);
      return;
    }
    const next = new Map(this.choices);
    if (id === null) next.delete(port.key);
    else next.set(port.key, id);
    if (this.file) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(next), null, 2));
    }
    this.choices = next;
  }

  documentationUrl(id, index) {
    const doc = this.profiles.get(id)?.documentation?.[index];
    if (!Number.isInteger(index) || !doc) throw new Error('Unknown documentation link');
    const url = new URL(doc.url);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Unsupported documentation address');
    return url.href;
  }
}

module.exports = { DeviceLookup, connectedPorts };
