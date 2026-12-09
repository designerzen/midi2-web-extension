'use strict';
const readline = require('node:readline');
const { BridgeServer } = require('../host/server.cjs');
const { createBackend } = require('../host/backend.cjs');
const { addresses } = require('../host/network.cjs');
const { createExperimentalRTC } = require('../host/experimental-rtc.cjs');
const { EXTENSION_ID } = require('../shared/protocol.cjs');

async function main() {
  const networkSharing = process.argv.includes('--lan');
  const server = new BridgeServer({ backend: createBackend({ mock: true }), port: 38621, networkSharing, rtcFactory: createExperimentalRTC });
  await server.start();
  console.log(`Mock MIDI transport lab listening on port ${server.port}${networkSharing ? ' (LAN enabled; trusted networks only)' : ' (local only)'}.`);
  for (const address of networkSharing ? addresses() : ['127.0.0.1']) console.log(`Bridge: ws://${address}:${server.port}`);
  console.log(`Open chrome-extension://${EXTENSION_ID}/transport-lab.html in a browser with the extension loaded.`);
  console.log('Pairing requests appear below. Type the matching six-digit code to approve, or Ctrl+C to stop.');
  const input = readline.createInterface({ input: process.stdin, output: process.stdout });
  server.on('pairing', request => console.log(`Pairing code ${request.code} from ${server.status().pending.find(item => item.id === request.id)?.peer}`));
  input.on('line', line => {
    const pending = server.status().pending.find(item => item.code === line.trim());
    if (pending) { server.approve(pending.id); console.log('Browser approved.'); } else console.log('No matching pairing request.');
  });
  const stop = async () => { input.close(); await server.stop(); };
  process.once('SIGINT', () => { stop().catch(console.error); });
  process.once('SIGTERM', () => { stop().catch(console.error); });
}
main().catch(error => { console.error(error); process.exitCode = 1; });
