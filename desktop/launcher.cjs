'use strict';
// Registers the launcher that lets the browser extension start this app.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { EXTENSION_ID, LAUNCHER_NAME } = require('../shared/protocol.cjs');
const registryKeys = ['Google\\Chrome', 'Microsoft\\Edge', 'Chromium'].map(vendor => `HKCU\\Software\\${vendor}\\NativeMessagingHosts\\${LAUNCHER_NAME}`);
function browserFolders(home) {
  const base = process.platform === 'darwin' ? path.join(home, 'Library/Application Support') : path.join(home, '.config');
  const browsers = process.platform === 'darwin' ? ['Google/Chrome', 'Microsoft Edge', 'Chromium'] : ['google-chrome', 'microsoft-edge', 'chromium'];
  return browsers.map(browser => path.join(base, browser, 'NativeMessagingHosts'));
}
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
function build(directory, command) {
  fs.mkdirSync(directory, { recursive: true });
  if (process.platform !== 'win32') {
    const executable = path.join(directory, 'midi2-launcher');
    fs.writeFileSync(executable, `#!/bin/sh\nunset ELECTRON_RUN_AS_NODE\nnohup ${command.map(shellQuote).join(' ')} >/dev/null 2>&1 &\nprintf '\\020\\000\\000\\000{"started":true}'\n`);
    fs.chmodSync(executable, 0o700);
    return executable;
  }
  const source = path.join(__dirname, 'launcher.cs');
  // Named by source hash: rebuilt only when it changes, never over a running copy.
  const executable = path.join(directory, `midi2-launcher-${createHash('sha256').update(fs.readFileSync(source)).digest('hex').slice(0, 8)}.exe`);
  if (!fs.existsSync(executable)) {
    const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
    execFileSync(compiler, ['/nologo', '/target:exe', `/out:${executable}`, source], { windowsHide: true });
  }
  fs.writeFileSync(executable + '.settings', command.join('\n'));
  return executable;
}
// command is the program and arguments that start the app.
function register({ directory, command, system = true, home = os.homedir() }) {
  const executable = build(directory, command);
  const manifest = path.join(directory, LAUNCHER_NAME + '.json');
  const data = JSON.stringify({ name: LAUNCHER_NAME, description: 'Starts the MIDI 2 Bridge tray app', path: executable, type: 'stdio',
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`] }, null, 2);
  fs.writeFileSync(manifest, data);
  if (system && process.platform === 'win32') {
    for (const key of registryKeys) execFileSync('reg.exe', ['ADD', key, '/ve', '/t', 'REG_SZ', '/d', manifest, '/f'], { windowsHide: true, stdio: 'pipe' });
  } else if (system) {
    for (const folder of browserFolders(home)) { fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, LAUNCHER_NAME + '.json'), data); }
  }
  return { executable, manifest };
}
function unregister({ home = os.homedir() } = {}) {
  if (process.platform === 'win32') {
    for (const key of registryKeys) { try { execFileSync('reg.exe', ['DELETE', key, '/f'], { windowsHide: true, stdio: 'pipe' }); } catch {} }
  } else for (const folder of browserFolders(home)) fs.rmSync(path.join(folder, LAUNCHER_NAME + '.json'), { force: true });
}
module.exports = { register, unregister, registryKeys };
