'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Updates, updateMode, newer, DOWNLOAD_PAGE } = require('../desktop/updater.cjs');

function fakeUpdater(run) {
  const updater = Object.assign(new EventEmitter(), { checks: 0, installs: [] });
  updater.checkForUpdates = async () => { updater.checks++; return run(updater); };
  updater.quitAndInstall = (...args) => updater.installs.push(args);
  return updater;
}
const release = (tag, ok = true) => async () => ({ ok, status: ok ? 200 : 403, json: async () => ({ tag_name: tag }) });
const notifying = (fetch, extra) => new Updates({ mode: 'notify', version: '0.3.0', fetch, ...extra });

test('only installed Windows copies and AppImages install updates', () => {
  const base = { packaged: true, execPath: 'C:\\Apps\\MIDI 2 Bridge\\MIDI 2 Bridge.exe', env: {} };
  const uninstaller = file => file === 'C:\\Apps\\MIDI 2 Bridge\\Uninstall MIDI 2 Bridge.exe';
  assert.equal(updateMode({ ...base, platform: 'win32', exists: uninstaller }), 'install');
  assert.equal(updateMode({ ...base, platform: 'win32', exists: () => false }), 'notify');
  assert.equal(updateMode({ ...base, platform: 'linux', env: { APPIMAGE: '/home/a/bridge.AppImage' } }), 'install');
  assert.equal(updateMode({ ...base, platform: 'linux' }), 'notify');
  assert.equal(updateMode({ ...base, platform: 'darwin' }), 'notify');
  assert.equal(updateMode({ ...base, platform: 'darwin', packaged: false }), 'off');
  assert.equal(updateMode({ ...base, platform: 'darwin', env: { MIDI2_BRIDGE_NO_UPDATE: '1' } }), 'off');
});
test('versions compare numerically', () => {
  assert.equal(newer('v0.10.0', '0.9.9'), true);
  assert.equal(newer('v1.0.0', '0.9.9'), true);
  assert.equal(newer('v0.3.0', '0.3.0'), false);
  assert.equal(newer('v0.2.9', '0.3.0'), false);
  assert.equal(newer('nonsense', '0.3.0'), false);
});
test('a copy that cannot update itself announces a release once and opens the download page', async () => {
  const opened = [], found = [];
  const updates = notifying(release('v0.4.0'), { openPage: async url => opened.push(url) });
  updates.on('found', status => found.push(status.next));
  await updates.act(); await updates.check();
  assert.deepEqual(found, ['0.4.0']);
  assert.equal(updates.action(), 'Download version 0.4.0');
  await updates.act();
  assert.deepEqual(opened, [DOWNLOAD_PAGE]);
});
test('an unchanged release is current and a refused request is reported', async () => {
  const same = notifying(release('v0.3.0'));
  await same.check();
  assert.equal(same.status().state, 'current');
  const refused = notifying(release('v9.0.0', false));
  await refused.check();
  assert.equal(refused.status().error, 'GitHub answered 403');
  assert.equal(refused.action(), 'Check for updates');
});
test('an installed copy downloads, then restarts only when asked', async () => {
  const updater = fakeUpdater(self => {
    self.emit('update-available', { version: '0.4.0' });
    self.emit('download-progress', { percent: 41.7 });
    return {};
  });
  const updates = new Updates({ mode: 'install', version: '0.3.0', autoUpdater: updater });
  await updates.check();
  assert.equal(updater.autoInstallOnAppQuit, true);
  assert.deepEqual([updates.status().state, updates.status().percent, updates.action()], ['downloading', 41, null]);
  await updates.act();
  assert.equal(updater.checks, 1);
  updater.emit('update-downloaded', { version: '0.4.0' });
  updater.emit('error', new Error('later failure'));
  await updates.check();
  assert.deepEqual([updates.status().state, updater.checks, updater.installs.length], ['ready', 1, 0]);
  await updates.act();
  assert.deepEqual(updater.installs, [[true, true]]);
});
test('a failed download is reported briefly and can be retried', async () => {
  const updater = fakeUpdater(self => {
    self.emit('update-available', { version: '0.4.0' });
    const downloadPromise = Promise.reject(new Error('sha512 mismatch\nheaders: many'));
    queueMicrotask(() => self.emit('error', new Error('sha512 mismatch\nheaders: many')));
    return { downloadPromise };
  });
  const updates = new Updates({ mode: 'install', version: '0.3.0', autoUpdater: updater });
  await updates.check();
  assert.equal(updates.status().error, 'sha512 mismatch');
  await updates.act();
  assert.equal(updater.checks, 2);
});
test('a failed installation restarts the bridge, offers the download and can be retried', async () => {
  const steps = [], opened = [];
  const updater = fakeUpdater(self => { self.emit('update-downloaded', { version: '0.4.0' }); return {}; });
  let broken = true;
  updater.quitAndInstall = () => { steps.push('install'); if (broken) updater.emit('error', new Error('EACCES: permission denied')); };
  const updates = new Updates({ mode: 'install', version: '0.3.0', autoUpdater: updater, openPage: async url => opened.push(url),
    prepare: async () => steps.push('prepare'), resume: async () => steps.push('resume') });
  await updates.check(); await updates.act();
  assert.deepEqual(steps, ['prepare', 'install', 'resume']);
  assert.deepEqual([updates.status().state, updates.status().error, updates.action()], ['available', 'EACCES: permission denied', 'Download version 0.4.0']);
  await updates.act();
  assert.deepEqual(opened, [DOWNLOAD_PAGE]);
  broken = false; steps.length = 0;
  await updates.check(); await Promise.all([updates.act(), updates.act()]);
  assert.deepEqual(steps, ['prepare', 'install']);
});
test('a development run never checks', async () => {
  const updates = new Updates({ mode: 'off', version: '0.3.0', fetch: () => assert.fail('checked') });
  updates.automatic(true);
  await updates.act();
  assert.deepEqual([updates.status().state, updates.action(), updates.timers.length], ['off', null, 0]);
});
