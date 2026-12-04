'use strict';
// Windows only. Builds two real installers, installs the first into a temporary folder,
// offers it the second from a local feed and checks that it upgrades itself on quit.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const { execFileSync, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { _electron } = require('playwright');
const { registryKeys } = require('../desktop/launcher.cjs');
const { PairingStore } = require('../host/pairing.cjs');
const { QUIT_CODE } = require('../shared/protocol.cjs');
const { connect, ORIGIN } = require('../tests/helpers.cjs');
const root = path.resolve(__dirname, '..'), output = path.join(root, 'release/update-test');
const NEXT = '99.0.0', CACHE = 'midi2-bridge-update-test';
const progress = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const freePort = () => new Promise(resolve => { const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
// reg exits 1 when nothing matches. Anything else means the check did not happen, and
// installing without knowing could replace a copy in use.
function registry(...args) {
  const result = spawnSync(path.join(process.env.SystemRoot, 'System32/reg.exe'), args, { encoding: 'utf8' });
  if (result.error || ![0, 1].includes(result.status)) throw new Error(`Cannot read the registry: ${result.error?.message || result.stderr}`);
  return result.status === 0 ? result.stdout : '';
}
const installed = () => registry('query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/f', 'MIDI 2 Bridge', '/d').includes('DisplayName');
async function until(what, test, timeout = 120000) {
  progress.push(what);
  for (const end = Date.now() + timeout; ; await delay(500)) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}
function build(folder, ...extra) {
  const cli = require.resolve('electron-builder/cli.js');
  // A separate app ID gives the test builds their own installer identity.
  execFileSync(process.execPath, [cli, '--win', 'nsis', '--x64', '--publish', 'never', '--config.appId=org.midi2bridge.updatetest', `--config.directories.output=${folder}`, ...extra], { cwd: root, stdio: 'inherit', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
  return path.join(folder, fs.readdirSync(folder).find(name => name.endsWith('.exe')));
}
async function main() {
  if (process.platform !== 'win32') return console.log('The update test installs the Windows build; skipped on this platform.');
  // Installing and uninstalling would disturb a copy that is already set up here.
  if (installed() || registryKeys.some(key => registry('query', key))) return console.log('MIDI 2 Bridge is already installed or registered on this machine; skipped.');
  fs.rmSync(output, { recursive: true, force: true });
  const base = build(path.join(output, 'base'));
  build(path.join(output, 'next'), `--config.extraMetadata.version=${NEXT}`);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'midi2-update-'));
  const directory = path.join(temporary, 'app'), data = path.join(temporary, 'data');
  const executable = path.join(directory, 'MIDI 2 Bridge.exe'), uninstaller = path.join(directory, 'Uninstall MIDI 2 Bridge.exe');
  const version = () => { try { return JSON.parse(fs.readFileSync(path.join(directory, 'resources/app/package.json'))).version; } catch { return null; } };
  const caches = [CACHE, 'midi2-web-extension-updater'].map(name => path.join(process.env.LOCALAPPDATA, name)).filter(folder => !fs.existsSync(folder));
  const requests = [];
  const feed = http.createServer((request, response) => {
    const name = path.basename(decodeURIComponent(new URL(request.url, 'http://feed').pathname));
    requests.push(name);
    const file = [path.join(output, 'next', name), path.join(output, 'base', name)].find(candidate => fs.existsSync(candidate));
    if (!file) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'content-length': fs.statSync(file).size }); fs.createReadStream(file).pipe(response);
  });
  let app;
  try {
    await new Promise(resolve => feed.listen(0, '127.0.0.1', resolve));
    execFileSync(base, ['/S', `/D=${directory}`]);
    await until('the installation', () => fs.existsSync(executable) && fs.existsSync(uninstaller));
    const previous = version();
    fs.writeFileSync(path.join(directory, 'resources/app-update.yml'), `provider: generic\nurl: http://127.0.0.1:${feed.address().port}\nupdaterCacheDirName: ${CACHE}\n`);
    const port = await freePort(), token = new PairingStore(path.join(data, 'pairings.json')).issue(ORIGIN);
    const env = { ...process.env, MIDI2_BRIDGE_PORT: String(port), MIDI2_BRIDGE_NO_REGISTER: '1' };
    delete env.ELECTRON_RUN_AS_NODE; delete env.MIDI2_BRIDGE_MOCK; delete env.MIDI2_BRIDGE_NO_UPDATE;
    app = await _electron.launch({ executablePath: executable, args: [`--user-data-dir=${data}`, '--hidden'], env });
    const window = await app.firstWindow();
    const ready = await until('the download', async () => {
      const { updates } = await window.evaluate(() => globalThis.bridge.status());
      if (updates.state === 'error') throw new Error(updates.error);
      return updates.state === 'ready' && updates;
    });
    assert.equal(ready.mode, 'install'); assert.equal(ready.next, NEXT);
    assert.equal(await window.locator('#update').textContent(), `Restart to update to ${NEXT}`);
    assert.equal(version(), previous, 'nothing installs while the app is running');
    const browser = await connect(port, { token });
    await browser.next(message => message.type === 'ready');
    // Playwright's close is an ordinary app.quit(), which also detaches its debugger.
    await app.close(); app = null;
    assert.equal(await browser.done, QUIT_CODE, 'browsers are told not to restart the app during the installation');
    await until('the upgrade', () => version() === NEXT && fs.existsSync(executable));
    console.log(`Update passed: ${previous} downloaded ${NEXT} from the feed and installed it on quit.`);
  } catch (error) {
    console.error('Feed requests:', requests.join(', '));
    throw error;
  } finally {
    await app?.close().catch(() => {});
    feed.closeAllConnections(); feed.close();
    if (fs.existsSync(uninstaller)) {
      // The installer may still be finishing when the new version first appears.
      await delay(10000);
      execFileSync(uninstaller, ['/S']);
      await until('the uninstallation', () => !fs.existsSync(executable) && !installed());
    }
    for (const folder of [temporary, ...caches]) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  }
}
main().catch(error => {
  console.error(error);
  // Shown on the run's summary page, which is readable without the full log.
  const report = String(error.stack || error).slice(0, 1500).replace(/[%\r\n]/g, character => encodeURIComponent(character));
  if (process.env.GITHUB_ACTIONS) console.log(`::error::Update test, after waiting for ${progress.join(', ') || 'nothing'}: ${report}`);
  process.exitCode = 1;
});
