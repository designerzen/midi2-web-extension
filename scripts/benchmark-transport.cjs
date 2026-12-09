'use strict';
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { BridgeServer } = require('../host/server.cjs');
const { createBackend } = require('../host/backend.cjs');
const { createExperimentalRTC } = require('../host/experimental-rtc.cjs');
const { setup } = require('../tests/worker-fixture.cjs');
const { EXTENSION_ID } = require('../shared/protocol.cjs');
const { reportHTML } = require('./render-transport-report.cjs');
const root = path.join(__dirname, '..');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function pipeline(serialized) {
  const cleanup = [], timers = new Set();
  const fixture = await setup({ after: fn => cleanup.push(fn) }, { 'https://example.com': { devices: '*', sysex: false } }, {
    sourceTransform: source => {
      if (!serialized) return source;
      assert.equal(source.split("if (message.op === 'send') {").length, 2, 'serial fixture must change exactly one acknowledgement barrier');
      return source.replace("if (message.op === 'send') {", 'if (false) {');
    }
  });
  try {
    await fixture.ui({ ui: 'link' });
    const deadline = Date.now() + 10000;
    while ((await fixture.ui({ ui: 'status' })).result.state !== 'ready') { assert.ok(Date.now() < deadline); await wait(10); }
    const page = fixture.page(); const connected = await page.request({ op: 'connect' });
    const port = connected.result.outputs[0].id; await page.request({ op: 'open', port });
    const request = fixture.server.request.bind(fixture.server), write = fixture.server.write.bind(fixture.server);
    let sending = false;
    fixture.server.request = (connection, message) => {
      sending = message.op === 'send'; try { request(connection, message); } finally { sending = false; }
    };
    fixture.server.write = (connection, message, control) => {
      if (sending && message.id) {
        const timer = setTimeout(() => { timers.delete(timer); write(connection, message, control); }, 15); timers.add(timer);
      } else write(connection, message, control);
    };
    const trials = [];
    for (let trial = 0; trial < 3; trial++) {
      const started = performance.now();
      const replies = await Promise.all(Array.from({ length: 32 }, (_, value) => page.request({ op: 'send', port, words: [0x40b04a00, value] })));
      assert.ok(replies.every(reply => reply.result === true)); trials.push(performance.now() - started);
    }
    return { mode: serialized ? 'Serial acknowledgements' : 'Pipelined sends', packets: 32, injectedAcknowledgementDelayMs: 15, trialsMs: trials, medianBurstMs: [...trials].sort((a, b) => a - b)[1] };
  } finally { for (const timer of timers) clearTimeout(timer); for (const run of cleanup) await run(); }
}

async function main() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'midi2-transport-benchmark-'));
  let context, activeRTC;
  const server = new BridgeServer({ backend: createBackend({ mock: true }), port: 0, rtcFactory: async options => { activeRTC = await createExperimentalRTC(options); return activeRTC; } });
  const results = { created: new Date().toISOString(), environment: { platform: process.platform, node: process.version }, limitations: [
    'Single computer, Chromium to Node.js; no physical network or MIDI hardware measurement.',
    'Pipeline tests run the real worker in a Node VM with stub browser messaging/storage and a real paired WebSocket.',
    'The pipeline comparison injects 15 ms into send acknowledgements only; it is not network packet loss.',
    'WebRTC uses the experimental werift Node implementation; results do not predict an Electron Chromium endpoint.',
    'werift 0.29.3 does not honour maxRetransmits=0 on its send path. Unordered probes use a 5 ms maxPacketLifeTime instead; this is not a 5 ms end-to-end deadline.',
    'Loss injection uses a seeded PRNG to drop approximately 10% of outbound host ICE application datagrams in-process after connection. It does not simulate TCP packet loss.',
    'No OS-level packet loss, Ethernet or Wi-Fi shaping was performed. Use transport:lab --lan on another computer for real network measurements.'
  ], pipeline: [], transports: [] };
  server.on('pairing', pairing => server.approve(pairing.id)); // Isolated loopback fixture only.
  try {
    for (const serialized of [true, false]) {
      const result = await pipeline(serialized); results.pipeline.push(result);
      console.log(`${result.mode}: ${result.medianBurstMs.toFixed(2)} ms for 32 packets`);
    }
    await server.start();
    const directory = path.join(temporary, 'extension'); fs.cpSync(path.join(root, 'extension'), directory, { recursive: true });
    context = await chromium.launchPersistentContext(path.join(temporary, 'profile'), { channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${directory}`, `--load-extension=${directory}`, '--disable-background-timer-throttling'] });
    results.environment.chromium = context.browser()?.version() || 'persistent Chromium';
    const lab = await context.newPage(); lab.on('pageerror', error => console.error('Lab error:', error.message));
    await lab.goto(`chrome-extension://${EXTENSION_ID}/transport-lab.html`);
    console.log('Measuring paired WebSocket…');
    await lab.evaluate(address => window.lab.connect(address), `ws://127.0.0.1:${server.port}`);
    assert.equal(await lab.evaluate(() => window.lab.loopback()), true);
    await lab.evaluate(() => window.lab.measure({ count: 20 }));
    for (let trial = 0; trial < 3; trial++) results.transports.push({ scenario: 'Local, no injected loss', trial, ...await lab.evaluate(() => window.lab.measure()) });
    console.log('Negotiating WebRTC…'); await lab.evaluate(() => window.lab.upgrade());
    assert.equal(await lab.evaluate(() => window.lab.loopback()), true);
    await lab.evaluate(() => window.lab.measure({ count: 20 }));
    for (let trial = 0; trial < 3; trial++) results.transports.push({ scenario: 'Local, no injected loss', trial, ...await lab.evaluate(() => window.lab.measure()) });
    for (let trial = 0; trial < 3; trial++) results.transports.push({ scenario: 'Local, no injected loss', trial, ...await lab.evaluate(() => window.lab.measure({ unreliable: true })) });
    for (const unreliable of [false, true]) {
      activeRTC.configureLoss(10);
      const measurement = await lab.evaluate(unreliable => window.lab.measure({ unreliable }), unreliable);
      const loss = activeRTC.lossStats(); assert.ok(loss.dropped > 0, 'loss injection must actually drop datagrams');
      results.transports.push({ scenario: 'Seeded 10% host ICE application datagram loss', trial: 0, ...measurement, loss });
    }
    activeRTC.configureLoss(0); await lab.evaluate(() => window.lab.close());
    const directoryOut = path.join(root, 'reports'); fs.mkdirSync(directoryOut, { recursive: true });
    fs.writeFileSync(path.join(directoryOut, 'transport-benchmark.json'), JSON.stringify(results, null, 2));
    fs.writeFileSync(path.join(directoryOut, 'transport-benchmark.html'), reportHTML(results));
    console.log(`Results saved to ${directoryOut}`);
    for (const item of results.transports) console.log(`${item.transport}: median ${item.medianMs?.toFixed(2)} ms, p95 ${item.p95Ms?.toFixed(2)} ms, missing ${item.lost}`);
  } finally {
    await context?.close(); await server.stop();
    fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
