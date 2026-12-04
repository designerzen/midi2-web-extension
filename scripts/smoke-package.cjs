'use strict';
// Starts the packaged app with an isolated profile and a pre-seeded pairing.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { PairingStore } = require('../host/pairing.cjs');
const { connect, ORIGIN } = require('../tests/helpers.cjs');
const freePort = () => new Promise(resolve => { const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
async function main() {
  const runtime = path.resolve(__dirname, '../release/win-unpacked/MIDI 2 Bridge.exe');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'midi2-package-'));
  const token = new PairingStore(path.join(data, 'pairings.json')).issue(ORIGIN);
  const port = await freePort();
  const env = { ...process.env, MIDI2_BRIDGE_PORT: String(port), MIDI2_BRIDGE_NO_REGISTER: '1' }; delete env.ELECTRON_RUN_AS_NODE; delete env.MIDI2_BRIDGE_MOCK;
  const child = spawn(runtime, [`--user-data-dir=${data}`, '--hidden'], { env, windowsHide: true });
  let stderr = ''; child.stderr.on('data', chunk => stderr += chunk);
  try {
    let client;
    for (const end = Date.now() + 15000; !client;) {
      try { client = await connect(port, { token }); }
      catch (error) { if (Date.now() > end) throw new Error(`Packaged app did not listen: ${error.message}\n${stderr}`); await new Promise(resolve => setTimeout(resolve, 200)); }
    }
    assert.equal((await client.next(message => message.type)).type, 'ready');
    const reply = await client.request({ op: 'connect', client: 'package-smoke', origin: 'https://example.com' });
    assert.ok(reply.result, JSON.stringify(reply)); assert.equal(reply.result.capabilities.nativeOSSupport, true);
    console.log('Packaged app passed:', JSON.stringify(reply.result.capabilities), `${reply.result.inputs.length} inputs, ${reply.result.outputs.length} outputs`);
    client.close();
  } finally {
    const exit = new Promise(resolve => child.once('exit', resolve)); child.kill(); await exit;
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
