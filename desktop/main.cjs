'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, Notification, nativeImage, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createBackend } = require('../host/backend.cjs');
const { BridgeServer } = require('../host/server.cjs');
const { PairingStore } = require('../host/pairing.cjs');
const preferences = require('./settings.cjs');
const launcher = require('./launcher.cjs');
const { QUIT_CODE } = require('../shared/protocol.cjs');
const page = pathToFileURL(path.join(__dirname, 'index.html')).href;
const mock = process.env.MIDI2_BRIDGE_MOCK === '1';
const smoke = process.env.MIDI2_BRIDGE_SMOKE === '1';
const state = { window: null, tray: null, server: null, settings: null };
let backend, backendError = null, store, settingsFile, quitting = false, updating = false;
let changing = Promise.resolve(), launcherError = null;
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
    const text = summary();
    state.tray.setToolTip(`MIDI 2 Bridge\n${text}`);
    state.tray.setContextMenu(Menu.buildFromTemplate([
      { label: text, enabled: false },
      { type: 'separator' },
      { label: 'Open MIDI 2 Bridge', click: showWindow },
      { label: 'Minimise to tray', type: 'checkbox', checked: state.settings.minimizeToTray, click: item => changeSettings({ minimizeToTray: item.checked }) },
      { label: 'Start in tray', type: 'checkbox', checked: state.settings.startInTray, click: item => changeSettings({ startInTray: item.checked }) },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() }
    ]));
  });
}
async function startServer() {
  const override = process.env.MIDI2_BRIDGE_PORT;
  const server = state.server = new BridgeServer({ backend, store, port: override === undefined ? state.settings.port : Number(override) });
  server.on('change', update);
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
  if (state.settings.port !== previous.port && !quitting) { await state.server.stop(); await startServer(); }
  update(); return state.settings;
}
const extensionFolder = () => app.isPackaged ? path.join(process.resourcesPath, 'extension') : path.join(__dirname, '../extension');
function status() {
  let capabilities = { backend: 'Unavailable', error: backendError }, inputs = [], outputs = [];
  if (backend) {
    try { capabilities = backend.getCapabilities(); inputs = backend.getUmpInputs(); outputs = backend.getUmpOutputs(); }
    catch (error) { capabilities = { backend: 'Unavailable', error: error.message }; }
  }
  return { capabilities, inputs, outputs, mock, server: state.server.status(), settings: state.settings, packaged: app.isPackaged, extensionFolder: extensionFolder(), launcherError };
}
function handle(channel, action) {
  ipcMain.handle(channel, (event, value) => {
    if (event.senderFrame?.url !== page) throw new Error('Untrusted renderer');
    return action(value);
  });
}
async function start() {
  const data = app.getPath('userData');
  settingsFile = path.join(data, 'settings.json');
  state.settings = preferences.load(settingsFile);
  store = new PairingStore(path.join(data, 'pairings.json'));
  try { backend = createBackend({ mock }); }
  catch (error) { backendError = error.message; console.error('Native MIDI backend unavailable:', error.message); }
  await startServer();
  applyLauncher();
  handle('status', status);
  handle('approve', id => state.server.approve(id));
  handle('deny', id => state.server.deny(id));
  handle('revoke', origin => state.server.revoke(origin));
  handle('settings', changeSettings);
  handle('extension-folder', () => shell.openPath(extensionFolder()));
  handle('hide', hideWindow);
  const icon = path.join(__dirname, 'assets/icon.png');
  const window = state.window = new BrowserWindow({ show: false, width: 820, height: 760, minWidth: 520, title: 'MIDI 2 Bridge', icon, autoHideMenuBar: true, webPreferences: {
    preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true
  } });
  window.setMenu(null);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== page) event.preventDefault(); });
  window.on('minimize', () => { if (state.settings.minimizeToTray && state.tray) hideWindow(); });
  window.on('close', event => { if (!quitting && state.tray) { event.preventDefault(); hideWindow(); } });
  try {
    let image = nativeImage.createFromPath(path.join(__dirname, 'assets/tray.png'));
    if (process.platform === 'darwin') image = image.resize({ width: 18, height: 18 });
    state.tray = new Tray(image);
    state.tray.on('click', showWindow); state.tray.on('double-click', showWindow);
  } catch (error) { console.error('System tray unavailable:', error.message); }
  const hidden = state.tray && (state.settings.startInTray || process.argv.includes('--hidden'));
  window.once('ready-to-show', () => { if (hidden) app.dock?.hide(); else window.show(); });
  window.loadFile(path.join(__dirname, 'index.html'));
  update();
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.setAppUserModelId('org.midi2bridge.desktop');
  // A launch requested by the browser while already running must not pop up the window.
  app.on('second-instance', (_event, argv) => { if (!argv.includes('--hidden')) showWindow(); });
  app.on('activate', showWindow);
  app.on('window-all-closed', () => { if (!state.tray) app.quit(); });
  app.on('before-quit', () => { quitting = true; });
  // Releases held notes and sustain, and tells browsers this quit was deliberate.
  // stop() does both before its first await, so quitting need not be delayed.
  app.on('will-quit', () => { state.server?.stop(QUIT_CODE).catch(error => console.error(error.message)); state.tray?.destroy(); });
  app.whenReady().then(start).catch(error => { console.error(error); app.exit(1); });
}
module.exports = { state };
