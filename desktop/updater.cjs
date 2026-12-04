'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const REPOSITORY = 'designerzen/midi2-web-extension';
const DOWNLOAD_PAGE = `https://github.com/${REPOSITORY}/releases/latest`;
const LATEST = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const FIRST_CHECK = 10000, INTERVAL = 6 * 60 * 60 * 1000;

// Only the Windows installer and the AppImage can replace themselves. macOS refuses to
// update unsigned apps, and the zip and tar.gz copies have no installer to run.
function updateMode({ packaged, platform, execPath, env, exists = fs.existsSync }) {
  if (!packaged || env.MIDI2_BRIDGE_NO_UPDATE === '1') return 'off';
  if (platform === 'win32') return exists(path.win32.join(path.win32.dirname(execPath), 'Uninstall MIDI 2 Bridge.exe')) ? 'install' : 'notify';
  if (platform === 'linux') return env.APPIMAGE ? 'install' : 'notify';
  return 'notify';
}
const numbers = version => String(version).replace(/^v/, '').split(/[.+-]/).slice(0, 3).map(Number);
function newer(candidate, current) {
  const a = numbers(candidate), b = numbers(current);
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] > b[index];
  return false;
}

// State: off, idle, checking, current, available (download by hand), downloading, ready, error.
class Updates extends EventEmitter {
  constructor({ mode, version, autoUpdater, fetch, openPage, prepare, resume }) {
    super();
    Object.assign(this, { mode, version, autoUpdater, fetch, openPage, prepare, resume, timers: [] });
    this.current = { state: mode === 'off' ? 'off' : 'idle', next: null, percent: 0, error: null };
    if (mode !== 'install') return;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('update-available', info => this.set({ state: 'downloading', next: info.version, percent: 0 }));
    autoUpdater.on('download-progress', progress => this.set({ state: 'downloading', percent: Math.floor(progress.percent) }));
    autoUpdater.on('update-not-available', () => this.set({ state: 'current', next: null }));
    autoUpdater.on('update-downloaded', info => this.set({ state: 'ready', next: info.version, percent: 100 }));
    autoUpdater.on('error', error => this.fail(error));
  }
  status() { return { mode: this.mode, version: this.version, ...this.current, action: this.action() }; }
  set(patch) {
    const next = { ...this.current, error: null, ...patch };
    if (JSON.stringify(next) === JSON.stringify(this.current)) return;
    const previous = this.current;
    this.current = next;
    if ((next.state === 'ready' || next.state === 'available') && (previous.state !== next.state || previous.next !== next.next) && next.next !== this.announced) {
      this.announced = next.next; this.emit('found', this.status());
    }
    this.emit('change');
  }
  // Updater errors carry response headers and stacks; the first line says enough.
  fail(error) {
    const brief = String(error?.message || error).split('\n')[0].slice(0, 200);
    if (this.current.state !== 'ready') this.set({ state: 'error', error: brief });
    // A failed installation leaves the download page as the way forward; the next check retries.
    else if (this.installing) this.set({ state: 'available', error: brief });
    else console.error('Update:', brief);
  }
  async install() {
    if (this.installing) return;
    this.installing = true;
    await this.prepare?.();
    try { this.autoUpdater.quitAndInstall(true, true); }
    catch (error) { this.fail(error); }
    // Still ready means the app is on its way out.
    if (this.current.state === 'ready') return;
    this.installing = false;
    await this.resume?.();
  }
  async check() {
    if (['off', 'checking', 'downloading', 'ready'].includes(this.current.state) || this.busy) return;
    this.busy = true;
    // A repeated check keeps offering a known update until it learns otherwise.
    if (this.current.state !== 'available') this.set({ state: 'checking' });
    try {
      if (this.mode === 'install') {
        const result = await this.autoUpdater.checkForUpdates();
        // Download failures also arrive as an error event.
        result?.downloadPromise?.catch(() => {});
      } else {
        const response = await this.fetch(LATEST, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
        const tag = String((await response.json()).tag_name);
        if (newer(tag, this.version)) this.set({ state: 'available', next: tag.replace(/^v/, '') });
        else this.set({ state: 'current', next: null });
      }
    } catch (error) { this.fail(error); }
    finally { this.busy = false; }
  }
  // The one thing the button and tray item can do right now.
  action() {
    const { state, next } = this.current;
    if (state === 'off' || state === 'checking' || state === 'downloading') return null;
    if (state === 'ready') return `Restart to update to ${next}`;
    if (state === 'available') return `Download version ${next}`;
    return 'Check for updates';
  }
  async act() {
    const { state } = this.current;
    if (state === 'ready') await this.install();
    else if (state === 'available') await this.openPage(DOWNLOAD_PAGE);
    else await this.check();
  }
  automatic(enabled) {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    if (!enabled || this.mode === 'off') return;
    this.timers = [setTimeout(() => this.check(), FIRST_CHECK), setInterval(() => this.check(), INTERVAL)];
    for (const timer of this.timers) timer.unref?.();
  }
}
module.exports = { Updates, updateMode, newer, DOWNLOAD_PAGE, LATEST };
