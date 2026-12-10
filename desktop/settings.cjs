'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_PORT } = require('../shared/protocol.cjs');
const DEFAULTS = Object.freeze({ port: DEFAULT_PORT, networkSharing: false, readDevices: false, minimizeToTray: true, startInTray: false, launchAtLogin: false, browserLaunch: true, autoUpdate: true });
const validPort = port => Number.isInteger(port) && port >= 1024 && port <= 65535;
// Keeps only known settings with usable values.
function clean(values) {
  const result = {};
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const value = values?.[key];
    if (key === 'port' ? validPort(value) : typeof value === typeof fallback) result[key] = value;
  }
  return result;
}
function load(file) {
  try { return { ...DEFAULTS, ...clean(JSON.parse(fs.readFileSync(file, 'utf8'))) }; }
  catch { return { ...DEFAULTS }; }
}
function save(file, settings) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2));
}
module.exports = { DEFAULTS, clean, load, save };
