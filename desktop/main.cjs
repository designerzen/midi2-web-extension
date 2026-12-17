'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, Notification, nativeImage, nativeTheme, shell, net, clipboard } = require('electron');
const path = require('node:path');
const { createBackend, attachVirtualInput } = require('../host/backend.cjs');
const { MockInstrument } = require('../host/mock-instrument.cjs');
const { OutputMonitor } = require('../host/output-monitor.cjs');
const { AssistiveReader } = require('../host/assistive-reader.cjs');
const { probe } = require('./probe.cjs');
const { tapInputs } = require('../host/input-tap.cjs');
const { BridgeServer } = require('../host/server.cjs');
const { connectionCards } = require('../host/network.cjs');
const { PairingStore } = require('../host/pairing.cjs');
const preferences = require('./settings.cjs');
const launcher = require('./launcher.cjs');
const { Updates, updateMode } = require('./updater.cjs');
const { isPage } = require('./trust.cjs');
const { TrayIndicator, trayState } = require('./tray-state.cjs');
const { QUIT_CODE } = require('../shared/protocol.cjs');
const { DeviceLookup } = require('./device-lookup.cjs');
const page = path.join(__dirname, 'index.html');
const mock = process.env.MIDI2_BRIDGE_MOCK === '1';
const smoke = process.env.MIDI2_BRIDGE_SMOKE === '1';
const monitor = new OutputMonitor();
const reader = new AssistiveReader();
let tap = null;
let deviceLookup, deviceLookupError = null, lastDevices;
reader.on('text', message => {
  if (state.window && !state.window.isDestroyed()) state.window.webContents.send('assistive-text', message);
});
// Reading devices is opt-in: on Windows an open input can be unavailable to other programs.
function watchDevices() {
  try {
    tap?.watch(state.settings.readDevices ? tap.getUmpInputs() : []);
    const devices = JSON.stringify(deviceLookup.connected(backend.getUmpInputs(), backend.getUmpOutputs()));
    if (devices !== lastDevices) { lastDevices = devices; update(); }
  }
  catch (error) { console.error('Cannot read MIDI inputs:', error.message); }
}
const state = { window: null, tray: null, server: null, settings: null, updates: null, instrument: null, indicator: null };
let backend, backendError = null, store, settingsFile, quitting = false, updating = false;
let changing = Promise.resolve(), launcherError = null, stopping = null, drained = false;
// Tests and demo mode must not change which app the user's browsers start.
const mayRegister = !smoke && !mock && process.env.MIDI2_BRIDGE_NO_REGISTER !== '1';

function showWindow() {
  const { window } = state;
  if (!window) return;
  app.dock?.show();
  if (window.isMinimized()) window.restore();
  window.show(); window.focus();
}
function hideWindow() {
  // Without a tray icon a hidden window could never be brought back.
  if (!state.tray) { state.window.minimize(); return; }
  state.window.hide(); app.dock?.hide();
}
const extensionName = origin => origin.replace('chrome-extension://', '');
function summary() {
  const server = state.server.status();
  if (!server.listening) return server.error || 'Starting…';
  if (server.pending.length) return 'An extension is waiting for approval';
  const browsers = server.paired.reduce((total, item) => total + item.connections, 0);
  return `Listening on port ${server.port} · ${browsers} browser${browsers === 1 ? '' : 's'} connected`;
}
function update() {
  if (updating) return;
  updating = true;
  setImmediate(() => {
    updating = false;
    if (quitting) return;
    if (state.window && !state.window.isDestroyed()) state.window.webContents.send('changed');
    if (!state.tray) return;
    state.indicator.set(trayState(state.server.status()));
    const text = summary();
    state.tray.setToolTip(`MIDI 2 Bridge\n${text}`);
    state.tray.setContextMenu(Menu.buildFromTemplate([
      { label: text, enabled: false },
      { type: 'separator' },
      { label: 'Open MIDI 2 Bridge', click: showWindow },
      { label: 'Minimise to tray', type: 'checkbox', checked: state.settings.minimizeToTray, click: item => changeSettings({ minimizeToTray: item.checked }) },
      { label: 'Start in tray', type: 'checkbox', checked: state.settings.startInTray, click: item => changeSettings({ startInTray: item.checked }) },
      { type: 'separator' },
      ...(state.updates.mode === 'off' ? [] : [{ label: state.updates.action() || updateProgress(), enabled: !!state.updates.action(), click: () => runUpdate() }]),
      { label: 'Quit', click: () => app.quit() }
    ]));
  });
}
async function startServer() {
  const override = process.env.MIDI2_BRIDGE_PORT;
  const server = state.server = new BridgeServer({ backend, store, networkSharing: state.settings.networkSharing, port: override === undefined ? state.settings.port : Number(override) });
  server.on('change', update);
  server.on('traffic', () => state.indicator?.activity());
  server.on('pairing', request => {
    if (smoke) return;
    showWindow();
    if (Notification.isSupported()) {
      const notification = new Notification({ title: 'Approve browser extension?', body: `Pairing code ${request.code}` });
      notification.on('click', showWindow); notification.show();
    }
  });
  try { await server.start(); } catch (error) { console.error(error.message); }
  if (quitting) await server.stop();
}
// Releases held notes and sustain, and tells browsers this quit was deliberate. The
// limit keeps a stray connection to the port from holding the app open.
function shutDown() {
  state.instrument?.stop();
  return stopping ||= Promise.race([state.server.stop(QUIT_CODE), new Promise(resolve => setTimeout(resolve, 2000))])
    .catch(error => console.error(error.message));
}
async function resume() { stopping = null; await startServer(); }
function applyLauncher() {
  if (!mayRegister) return;
  try {
    launcherError = null;
    if (!state.settings.browserLaunch) { launcher.unregister(); return; }
    // An AppImage runs from a temporary mount, so register the file the user launched.
    const command = [process.env.APPIMAGE || process.execPath, ...(app.isPackaged ? [] : [app.getAppPath()]), '--hidden'];
    launcher.register({ directory: path.join(app.getPath('userData'), 'launcher'), command });
  } catch (error) { launcherError = `The browser cannot start this app: ${error.message}`; console.error(launcherError); }
}
const updateProgress = () => state.updates.current.state === 'downloading' ? `Downloading update… ${state.updates.current.percent}%` : 'Checking for updates…';
const runUpdate = () => state.updates.act().catch(error => console.error('Update:', error.message));
function createUpdates() {
  const mode = updateMode({ packaged: app.isPackaged, platform: process.platform, execPath: process.execPath, env: process.env });
  const autoUpdater = mode === 'install' ? require('electron-updater').autoUpdater : null;
  // A new AppImage has a new file name, which the browser launcher must follow.
  autoUpdater?.on('appimage-filename-updated', file => { process.env.APPIMAGE = file; applyLauncher(); });
  const updates = state.updates = new Updates({ mode, version: app.getVersion(), autoUpdater, fetch: (url, options) => net.fetch(url, options), openPage: url => shell.openExternal(url),
    // The installer starts before the app quits, so browsers must already know not to relaunch it.
    prepare: shutDown, resume });
  updates.on('change', update);
  updates.on('found', found => {
    if (!Notification.isSupported()) return;
    const body = found.state === 'ready' ? 'It installs when you quit, or restart now from the tray menu.' : 'Open MIDI 2 Bridge to download it.';
    const notification = new Notification({ title: `MIDI 2 Bridge ${found.next} is ${found.state === 'ready' ? 'ready to install' : 'available'}`, body });
    notification.on('click', showWindow); notification.show();
  });
}
// One change at a time: overlapping port changes would leave an untracked server listening.
function changeSettings(patch) {
  const result = changing.then(() => applySettings(patch));
  changing = result.catch(error => console.error(error.message));
  return result;
}
async function applySettings(patch) {
  const previous = state.settings;
  state.settings = { ...previous, ...preferences.clean(patch) };
  preferences.save(settingsFile, state.settings);
  if (app.isPackaged && state.settings.launchAtLogin !== previous.launchAtLogin) app.setLoginItemSettings({ openAtLogin: state.settings.launchAtLogin, args: ['--hidden'] });
  if (state.settings.browserLaunch !== previous.browserLaunch) applyLauncher();
  if (state.settings.autoUpdate !== previous.autoUpdate) state.updates.automatic(state.settings.autoUpdate);
  if ((state.settings.port !== previous.port || state.settings.networkSharing !== previous.networkSharing) && !quitting) { await state.server.stop(); await startServer(); }
  if (state.settings.readDevices !== previous.readDevices) watchDevices();
  update(); return state.settings;
}
const extensionFolder = () => app.isPackaged ? path.join(process.resourcesPath, 'extension') : path.join(__dirname, '../extension');
async function status() {
  let capabilities = { backend: 'Unavailable', error: backendError }, inputs = [], outputs = [];
  if (backend) {
    try {
      capabilities = { ...backend.getCapabilities(), ...(backendError ? { error: backendError } : {}) };
      inputs = backend.getUmpInputs(); outputs = backend.getUmpOutputs();
    }
    catch (error) { capabilities = { backend: 'Unavailable', error: error.message }; }
  }
  const server = state.server.status();
  const connections = server.listening ? await connectionCards(server.port, server.networkSharing) : [];
  return { capabilities, inputs, outputs, devices: deviceLookup.connected(inputs, outputs), deviceLookupError, mock, server, connections, settings: state.settings, updates: state.updates.status(), instrument: state.instrument?.status(), packaged: app.isPackaged, extensionFolder: extensionFolder(), launcherError };
}
function handle(channel, action) {
  ipcMain.handle(channel, (event, value) => {
    if (!isPage(event.senderFrame?.url, page)) throw new Error('Untrusted renderer');
    return action(value);
  });
}
async function start() {
  const data = app.getPath('userData');
  settingsFile = path.join(data, 'settings.json');
  state.settings = preferences.load(settingsFile);
  deviceLookup = new DeviceLookup({ file: path.join(data, 'device-profiles.json') });
  try { await deviceLookup.load(); }
  catch (error) { deviceLookupError = 'Device catalogue unavailable. Reinstall the app to restore profile lookup.'; console.error('Device catalogue:', error.message); }
  store = new PairingStore(path.join(data, 'pairings.json'));
  state.instrument = new MockInstrument({ enabled: !smoke, mpe: true, assistiveText: true });
  state.instrument.on('change', update);
  state.instrument.on('packets', packets => {
    monitor.record(packets);
    for (const words of packets) reader.push('mock instrument', words);
  });
  state.instrument.on('port-change', () => { state.server?.checkDevices(); update(); });
  let baseBackend = null;
  try { baseBackend = createBackend({ mock }); }
  catch (error) { backendError = error.message; console.error('Native MIDI backend unavailable:', error.message); }
  if (baseBackend) {
    tap = tapInputs(baseBackend, (index, words) => reader.push(`input ${index}`, words));
    // Native methods are not copied by spreading, so forward the ones the app uses.
    for (const name of ['getCapabilities', 'getUmpInputs', 'getUmpOutputs', 'openUmpOutput', 'closeUmpOutput', 'sendUmp']) tap[name] = (...args) => baseBackend[name](...args);
  }
  backend = attachVirtualInput(tap, state.instrument);
  createUpdates();
  await startServer();
  watchDevices();
  // Devices can be plugged in at any time.
  setInterval(watchDevices, 2000).unref?.();
  applyLauncher();
  state.updates.automatic(state.settings.autoUpdate);
  handle('status', status);
  handle('approve', id => state.server.approve(id));
  handle('deny', id => state.server.deny(id));
  handle('revoke', origin => state.server.revoke(origin));
  handle('settings', changeSettings);
  handle('device-search', query => deviceLookup.search(query));
  handle('device-profile', id => deviceLookup.profile(id));
  handle('device-select', ({ key, profileId }) => {
    const ports = deviceLookup.connected(backend.getUmpInputs(), backend.getUmpOutputs());
    deviceLookup.select(ports.find(port => port.key === key), profileId);
    update();
  });
  handle('device-probe', async key => {
    const port = deviceLookup.connected(backend.getUmpInputs(), backend.getUmpOutputs()).find(item => item.key === key);
    const input = port?.endpoints.find(e => e.direction === 'In'), output = port?.endpoints.find(e => e.direction === 'Out');
    if (!input || !output) throw new Error('This device needs both an input and an output to be asked.');
    const busy = item => state.settings.readDevices || [...(state.server.session?.owners.values() || [])].some(owners => owners.device.type === 'input' && owners.device.nativeIndex === item.index);
    return probe({ backend, input, output, busy });
  });
  handle('device-documentation', ({ id, index }) => shell.openExternal(deviceLookup.documentationUrl(id, index)));
  handle('extension-folder', async () => { const problem = await shell.openPath(extensionFolder()); if (problem) throw new Error(problem); });
  handle('copy-extensions-address', () => clipboard.writeText('chrome://extensions'));
  handle('copy-connection-address', async address => {
    const cards = await connectionCards(state.server.port, state.server.networkSharing);
    if (!cards.some(card => card.web === address || card.websocket === address)) throw new Error('Unknown bridge address');
    clipboard.writeText(address);
  });
  handle('update', () => state.updates.act());
  // Each performance gets fresh statistics.
  handle('instrument-start', () => { monitor.reset(); return state.instrument.start(); });
  handle('instrument-monitor', () => monitor.snapshot());
  handle('instrument-say', ({ text, kind }) => state.instrument.say(text, kind));
  handle('instrument-stop', () => state.instrument.stop());
  handle('instrument-config', patch => state.instrument.configure(patch));
  handle('instrument-randomize', () => state.instrument.randomize());
  // The logo is black or white, so match it to the taskbar's light or dark theme.
  const themedIcon = () => path.join(__dirname, nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? 'assets/icon-white.png' : 'assets/icon.png');
  const icon = themedIcon();
  const window = state.window = new BrowserWindow({ show: false, width: 500, height: 760, minWidth: 400, minHeight: 520, useContentSize: true, backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0e14' : '#f4f6fa', title: 'MIDI 2 Bridge', icon, autoHideMenuBar: true, webPreferences: {
    preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true
  } });
  window.setMenu(null);
  nativeTheme.on('updated', () => { if (!window.isDestroyed()) window.setIcon(themedIcon()); });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (!isPage(url, page)) event.preventDefault(); });
  window.on('minimize', () => { if (state.settings.minimizeToTray && state.tray) hideWindow(); });
  window.on('close', event => { if (!quitting && state.tray) { event.preventDefault(); hideWindow(); } });
  try {
    const images = Object.fromEntries(['red', 'orange', 'green', 'flash'].map(name => {
      const image = nativeImage.createFromPath(path.join(__dirname, `assets/tray-${name}.png`));
      return [name, process.platform === 'darwin' ? image.resize({ width: 18, height: 18 }) : image];
    }));
    state.tray = new Tray(images.red);
    state.indicator = new TrayIndicator(name => { if (!state.tray.isDestroyed()) state.tray.setImage(images[name]); });
    state.tray.on('click', showWindow); state.tray.on('double-click', showWindow);
  } catch (error) { console.error('System tray unavailable:', error.message); }
  const hidden = state.tray && (state.settings.startInTray || process.argv.includes('--hidden'));
  window.once('ready-to-show', () => { if (hidden) app.dock?.hide(); else window.show(); });
  window.loadFile(page);
  update();
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.setAppUserModelId('org.midi2bridge.desktop');
  // A launch requested by the browser while already running must not pop up the window.
  app.on('second-instance', (_event, argv) => { if (!argv.includes('--hidden')) showWindow(); });
  app.on('activate', showWindow);
  app.on('window-all-closed', () => { if (!state.tray) app.quit(); });
  // A connected browser must receive the quit code before the process ends, or it could
  // restart the app while an update is installing. So quit once the sockets have closed.
  app.on('before-quit', event => {
    quitting = true;
    if (drained || !state.server?.connections.size) return;
    event.preventDefault();
    shutDown().then(() => { drained = true; app.quit(); });
  });
  app.on('will-quit', () => { state.instrument?.destroy(); if (state.server) shutDown(); state.indicator?.stop(); state.tray?.destroy(); });
  app.whenReady().then(start).catch(error => { console.error(error); app.exit(1); });
}
module.exports = { state };
