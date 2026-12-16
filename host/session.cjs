'use strict';
const { performance } = require('node:perf_hooks');
const { validateUMP, isSysEx } = require('../shared/protocol.cjs');
class Session {
  constructor(backend, emit, clock = () => performance.now()) {
    this.backend = backend; this.emit = emit; this.clock = clock;
    this.clients = new Map(); this.owners = new Map(); this.queue = new Map();
    this.closed = false;
  }
  ports() {
    // WinMM has no endpoint ID and ALSA card numbers are reused, so include the name:
    // a different device in the same slot must not inherit a site's device grant.
    const identity = p => !p.id ? `#${p.index}:${p.name}` : p.id.startsWith('hw:') ? `${p.id}:${p.name}` : p.id;
    const list = direction => this.backend[direction === 'input' ? 'getUmpInputs' : 'getUmpOutputs']().map(p => ({
      id: `${direction}:${identity(p)}`, nativeIndex: p.index, name: p.name, manufacturer: p.manufacturer || '',
      type: direction, protocol: p.protocol || 1
    }));
    this.devices = [...list('input'), ...list('output')];
    return { inputs: this.devices.filter(p => p.type === 'input'), outputs: this.devices.filter(p => p.type === 'output') };
  }
  requireClient(message) {
    if (typeof message.client !== 'string' || message.client.length > 160) throw new TypeError('Invalid client');
    const client = this.clients.get(message.client);
    if (!client) throw new Error('Client has not connected');
    return client;
  }
  handle(message) {
    if (this.closed || !message || typeof message !== 'object') throw new Error('Session closed or invalid message');
    if (message.op === 'connect') {
      if (typeof message.client !== 'string' || message.client.length > 160 || typeof message.origin !== 'string') throw new TypeError('Invalid client');
      const url = new URL(message.origin);
      if (url.origin !== message.origin || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('A secure origin is required');
      if (this.clients.has(message.client)) this.disconnect(message.client);
    this.clients.set(message.client, { origin: message.origin, sysex: message.sysex === true, ports: new Set(), notes: new Map(), sustain: new Map(), abandoned: new Set() });
      return { ...this.ports(), capabilities: this.backend.getCapabilities(), hostTime: this.clock() };
    }
    const client = this.requireClient(message);
    if (message.op === 'disconnect') { this.disconnect(message.client); return true; }
    if (message.op === 'ports') return this.ports();
    if (message.op === 'clock') return this.clock();
    const device = this.devices?.find(p => p.id === message.port);
    if (!device) throw new Error('Unknown or disconnected MIDI port');
    if (message.op === 'open') {
      let owners = this.owners.get(device.id);
      if (!owners) {
        owners = new Set();
        owners.device = { ...device };
        if (device.type === 'input') this.backend.openUmpInput(device.nativeIndex, (_index, words, nativeTimestamp) => {
          try { validateUMP(words); } catch { return; }
          const hostTime = this.clock(); // One capture time shared by every receiver.
          for (const owner of this.owners.get(device.id) || []) {
            if (isSysEx(words) && !this.clients.get(owner)?.sysex) continue;
            this.emit({ event: 'ump', client: owner, port: device.id, words, hostTime, nativeTimestamp: String(nativeTimestamp || 0) });
          }
        });
        else this.backend.openUmpOutput(device.nativeIndex);
        this.owners.set(device.id, owners);
      }
      owners.add(message.client); client.ports.add(device.id); return true;
    }
    if (message.op === 'close') { this.closePort(message.client, device.id); return true; }
    if (message.op === 'clear') { this.clear(message.client, device.id); return true; }
    if (message.op !== 'send' || device.type !== 'output' || !client.ports.has(device.id)) throw new Error('Output is not open or operation is invalid');
    const words = validateUMP(message.words);
    if (isSysEx(words) && !client.sysex) throw new Error('System Exclusive access denied');
    const delay = message.at == null ? 0 : message.at - this.clock();
    if (!Number.isFinite(delay) || delay > 60000) throw new RangeError('Schedule must be within 60 seconds');
    const openedDevice = this.owners.get(device.id).device;
    if (delay <= 0) this.send(client, openedDevice, words);
    else {
      if (this.queue.size >= 4096) throw new Error('Scheduled message queue is full');
      const timer = setTimeout(() => {
        this.queue.delete(timer);
        try { this.send(client, openedDevice, words); }
        catch (error) { this.emit({ event: 'error', client: message.client, message: error.message }); }
      }, delay);
      this.queue.set(timer, { client: message.client, port: device.id });
    }
    return true;
  }
  clear(client, port) {
    for (const [timer, item] of this.queue) if (item.client === client && (!port || item.port === port)) { clearTimeout(timer); this.queue.delete(timer); }
  }
  // A SysEx message is useless once one packet is lost, so after a failure the rest of
  // it is dropped instead of sent as a corrupt tail. The next message starts afresh.
  transmit(client, device, words) {
    const type = words[0] >>> 28;
    if (type !== 3 && type !== 5) return this.backend.sendUmp(device.nativeIndex, words);
    const key = `${device.id}:${type}:${words[0] >>> 24 & 15}`, status = words[0] >>> 20 & 15, abandoned = client.abandoned;
    if (status <= 1) abandoned.delete(key);
    if (abandoned.has(key)) {
      if (status === 3) abandoned.delete(key);
      throw new Error('SysEx transfer abandoned after an earlier failure');
    }
    try { this.backend.sendUmp(device.nativeIndex, words); }
    catch (error) { if (status === 1 || status === 2) abandoned.add(key); throw error; }
  }
  send(client, device, words) {
    this.transmit(client, device, words);
    const type = words[0] >>> 28, kind = words[0] >>> 20 & 15;
    if ([2, 4].includes(type) && kind === 11 && (words[0] >>> 8 & 127) === 64) {
      const key = `${device.id}:${words[0] >>> 24 & 15}:${words[0] >>> 16 & 15}`;
      const held = type === 4 ? words[1] >= 0x80000000 : (words[0] & 127) >= 64;
      if (held) client.sustain.set(key, { device, words: [(words[0] & 0xffffff00) >>> 0, ...(type === 4 ? [0] : [])] });
      else client.sustain.delete(key);
    }
    if (![2, 4].includes(type) || ![8, 9].includes(kind)) return;
    const key = `${device.id}:${words[0] >>> 24 & 15}:${words[0] >>> 16 & 15}:${words[0] >>> 8 & 127}`;
    const active = kind === 9 && (type === 4 || (words[0] & 127) !== 0);
    if (active) client.notes.set(key, { device, words: [((words[0] & 0xff0fff00) | 0x00800000) >>> 0, ...(type === 4 ? [0] : [])] });
    else client.notes.delete(key);
  }
  closePort(clientId, portId) {
    this.clear(clientId, portId);
    const client = this.clients.get(clientId), owners = this.owners.get(portId);
    for (const [key, note] of client?.notes || []) if (note.device.id === portId) {
      client.notes.delete(key);
      if (![...this.clients.values()].some(other => other !== client && other.notes.has(key))) {
        try { this.backend.sendUmp(note.device.nativeIndex, note.words); } catch {}
      }
    }
    for (const [key, pedal] of client?.sustain || []) if (pedal.device.id === portId) {
      client.sustain.delete(key);
      if (![...this.clients.values()].some(other => other !== client && other.sustain.has(key))) {
        try { this.backend.sendUmp(pedal.device.nativeIndex, pedal.words); } catch {}
      }
    }
    client?.ports.delete(portId);
    if (!owners?.delete(clientId) || owners.size) return;
    this.owners.delete(portId);
    const device = owners.device;
    if (device) this.backend[device.type === 'input' ? 'closeUmpInput' : 'closeUmpOutput'](device.nativeIndex);
  }
  disconnect(id) {
    for (const port of [...(this.clients.get(id)?.ports || [])]) { try { this.closePort(id, port); } catch {} }
    this.clear(id); this.clients.delete(id);
  }
  refresh() {
    const ports = this.ports();
    const changed = new Set();
    for (const [id, owners] of [...this.owners]) {
      const next = this.devices.find(p => p.id === id);
      if (!next || next.nativeIndex !== owners.device.nativeIndex) {
        changed.add(id);
        for (const owner of [...owners]) { try { this.closePort(owner, id); } catch {} }
      }
    }
    if (changed.size) for (const client of this.clients.keys()) this.emit({ event: 'ports', client,
      inputs: ports.inputs.filter(p => !changed.has(p.id)), outputs: ports.outputs.filter(p => !changed.has(p.id)) });
    for (const client of this.clients.keys()) this.emit({ event: 'ports', client, ...ports });
  }
  destroy() { for (const id of [...this.clients.keys()]) this.disconnect(id); this.closed = true; }
}
module.exports = { Session };
