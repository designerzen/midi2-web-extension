'use strict';
// Isolated Chromium acceptance test: the real extension talks to an in-process
// bridge server with a mock backend. Nothing is registered on the machine.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const launcher = require('../desktop/launcher.cjs');
const { EXTENSION_ID } = require('../shared/protocol.cjs');
const reg = args => execFileSync('reg.exe', args, { stdio: 'pipe', windowsHide: true });
const exists = key => { try { reg(['QUERY', key]); return true; } catch { return false; } };
// Registers a temporary launcher, lets the extension start the real app, then cleans up.
async function checkLaunch({ temporary, ui, popup, port }) {
  if (process.platform !== 'win32') return 'skipped (Windows only)';
  const key = launcher.registryKeys[0], spare = launcher.registryKeys[2];
  if (exists(key) || exists(spare)) return 'skipped (a launcher is already registered; it was left untouched)';
  const profile = path.join(temporary, 'app');
  fs.mkdirSync(profile, { recursive: true });
  fs.copyFileSync(path.join(temporary, 'pairings.json'), path.join(profile, 'pairings.json'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ port }));
  const { manifest } = launcher.register({ directory: path.join(temporary, 'launcher'), system: false,
    command: [require('electron'), root, `--user-data-dir=${profile}`, '--hidden'] });
  try {
    for (const target of [key, spare]) reg(['ADD', target, '/ve', '/t', 'REG_SZ', '/d', manifest, '/f']);
    await ui({ ui: 'link', start: true });
    await popup.waitForFunction(async () => (await chrome.runtime.sendMessage({ ui: 'status' })).result.state === 'ready', null, { polling: 200, timeout: 20000 });
    // Still connected well after the launcher has exited.
    await new Promise(resolve => setTimeout(resolve, 3000));
    assert.equal((await ui({ ui: 'status' })).result.state, 'ready');
    return 'passed';
  } finally {
    for (const target of [key, spare]) { try { reg(['DELETE', target, '/f']); } catch {} }
    const filter = profile.replaceAll("'", "''");
    execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.CommandLine -like '*${filter}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { windowsHide: true });
  }
}
const { createBackend } = require('../host/backend.cjs');
const { BridgeServer } = require('../host/server.cjs');
const { PairingStore } = require('../host/pairing.cjs');
const { addresses } = require('../host/network.cjs');
const root = path.join(__dirname, '..');
async function main() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'midi2-browser-'));
  const store = new PairingStore(path.join(temporary, 'pairings.json'));
  let context, web, other, server;
  async function startBridge(port, networkSharing = false) {
    server = new BridgeServer({ backend: createBackend({ mock: true }), store, port, networkSharing });
    server.on('pairing', request => server.approve(request.id));
    return server.start();
  }
  try {
    const port = await startBridge(0);
    const extension = path.join(temporary, 'extension');
    fs.cpSync(path.join(root, 'extension'), extension, { recursive: true });
    const manifestPath = path.join(extension, 'manifest.json'), manifest = JSON.parse(fs.readFileSync(manifestPath));
    // Pregrant localhost in the test fixture to avoid automating Chrome's
    // native optional-host-permission dialog. Production permissions stay optional.
    manifest.host_permissions = ['http://127.0.0.1/*']; fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    web = http.createServer((req, res) => {
      if (req.url === '/midi2.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(fs.readFileSync(path.join(root, 'lib/midi2.js'))); return; }
      res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>MIDI acceptance test</title>');
    });
    await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
    other = http.createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Unapproved port</title>'); });
    await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${web.address().port}`;
    context = await chromium.launchPersistentContext(path.join(temporary, 'profile'), { channel: 'chromium', headless: true,
      env: { ...process.env, MIDI2_BRIDGE_MOCK: '1', MIDI2_BRIDGE_NO_REGISTER: '1' },
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = new URL(worker.url()).host;
    assert.equal(id, EXTENSION_ID);
    const popup = await context.newPage(); await popup.goto(`chrome-extension://${id}/popup.html`);
    const ui = message => popup.evaluate(message => chrome.runtime.sendMessage(message), message);
    assert.equal((await ui({ ui: 'port', port })).result, true);
    await ui({ ui: 'link' });
    await popup.waitForFunction(async () => (await chrome.runtime.sendMessage({ ui: 'status' })).result.state === 'ready', null, { polling: 100, timeout: 10000 });
    assert.equal(store.list()[0], `chrome-extension://${id}`);
    const enabled = await ui({ ui: 'enable', origin, devices: '*', sysex: false });
    assert.equal(enabled.result, true, JSON.stringify(enabled));
    const sibling = await context.newPage(); await sibling.goto(`http://127.0.0.1:${other.address().port}`);
    assert.equal(await sibling.evaluate(() => typeof navigator.requestMIDI2Access), 'undefined', 'another port must not be patched');
    const page = await context.newPage();
    page.on('pageerror', error => console.error('Website error:', error.message));
    await page.goto(origin);
    const result = await page.evaluate(async () => {
      const once = (register, label) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(label + ' timeout')), 5000);
        register(value => { clearTimeout(timer); resolve(value); });
      });
      const access = await navigator.requestMIDI2Access();
      const input = [...access.inputs.values()][0], output = [...access.outputs.values()][0];
      const received = once(done => { input.onumpmessage = event => done(Array.from(event.data)); }, 'UMP receive');
      await input.open(); await output.sendUMP([0x4f123c4a, 0xdeadbeef]);
      const words = await received; await access.close();
      const midi = await navigator.requestMIDIAccess();
      const midiInput = [...midi.inputs.values()][0], midiOutput = [...midi.outputs.values()][0];
      const bytesReceived = once(done => { midiInput.onmidimessage = event => done(Array.from(event.data)); }, 'MIDI receive');
      await midiInput.open(); await midiOutput.sendUMP([0x40b04a00, 0x12345678]);
      const bytes = await bytesReceived; await midi.close();
      // The userland library, end to end through the extension.
      const { connectMIDI2 } = await import('/midi2.js');
      const client = window.client = await connectMIDI2();
      const note = once(done => client.on('noteon', done), 'library note');
      await client.outputs[0].noteOn(60, { velocity16: 0xabcd });
      const event = await note;
      window.lifecycle = [];
      client.on('disconnect', () => window.lifecycle.push('disconnect'));
      client.on('connect', () => window.lifecycle.push('connect'));
      return { words, bytes, note: [event.note, event.velocity16 ?? event.velocity] };
    });
    assert.deepEqual(result.words, [0x4f123c4a, 0xdeadbeef]); assert.deepEqual(result.bytes, [0xb0, 74, 9]);
    assert.deepEqual(result.note, [60, 0xabcd]);
    // Restart the desktop side: the library should notice and reconnect by itself.
    await server.stop();
    await page.waitForFunction(() => window.lifecycle.includes('disconnect'), null, { timeout: 10000 });
    await startBridge(port);
    await page.waitForFunction(() => window.lifecycle.includes('connect'), null, { timeout: 20000 });
    await page.evaluate(() => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No note after reconnect')), 5000);
      window.client.on('noteon', () => { clearTimeout(timer); resolve(); });
      // Give the reattached input a moment to open before sending.
      setTimeout(() => window.client.outputs[0].noteOn(61), 250);
    }));
    await ui({ ui: 'disable', origin });
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(server.status().sessions, 0, 'revoking the site must release its sessions');
    // Exercise the real receiver address field against the host's LAN interface.
    const [address] = addresses();
    if (address) {
      await server.stop(); await startBridge(port, true);
      await popup.goto(`chrome-extension://${id}/popup.html`);
      await popup.locator('.disclosure-card > summary').click();
      await popup.locator('#address').fill(`http://${address}:${port}/?midi2bridge=1`);
      await popup.locator('#save-connection').click();
      await popup.waitForFunction(async () => (await chrome.runtime.sendMessage({ ui: 'status' })).result.state === 'ready', null, { timeout: 10000 });
      assert.equal((await ui({ ui: 'status' })).result.host, address);
      await ui({ ui: 'enable', origin, devices: '*', sysex: false });
      await page.reload();
      const words = await page.evaluate(async () => {
        const access = await navigator.requestMIDI2Access();
        const input = [...access.inputs.values()][0], output = [...access.outputs.values()][0];
        const received = new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('No LAN MIDI received')), 5000);
          input.onumpmessage = event => { clearTimeout(timer); resolve(Array.from(event.data)); };
        });
        await input.open(); await output.sendUMP([0x40903c00, 0xabcd0000]);
        const words = await received; await access.close(); return words;
      });
      assert.deepEqual(words, [0x40903c00, 0xabcd0000]);
      await ui({ ui: 'disable', origin });
      await ui({ ui: 'connection', address: `ws://127.0.0.1:${port}` });
      await ui({ ui: 'link' });
      await popup.waitForFunction(async () => (await chrome.runtime.sendMessage({ ui: 'status' })).result.state === 'ready', null, { timeout: 10000 });
    }
    await server.stop();
    console.log('Browser-started desktop app:', await checkLaunch({ temporary, ui, popup, port }));
    console.log('Chromium acceptance passed: pairing, WebSocket service worker, page worlds, UMP loopback, Web MIDI reduction, userland library, desktop restart recovery, site revocation, LAN address selection and MIDI loopback.');
  } finally {
    await context?.close();
    await server?.stop();
    if (web) await new Promise(resolve => web.close(resolve));
    if (other) await new Promise(resolve => other.close(resolve));
    fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
