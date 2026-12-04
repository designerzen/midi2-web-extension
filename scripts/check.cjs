'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
for (const folder of ['extension', 'desktop', 'host', 'shared', 'scripts', 'demo', 'tests', 'lib']) {
  for (const file of fs.readdirSync(path.join(__dirname, '..', folder))) {
    if (/\.(cjs|js|mjs)$/.test(file)) execFileSync(process.execPath, ['--check', path.join(__dirname, '..', folder, file)], { stdio: 'inherit' });
  }
}
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../extension/manifest.json')));
for (const file of [manifest.background.service_worker, manifest.action.default_popup]) {
  if (!fs.existsSync(path.join(__dirname, '../extension', file))) throw new Error('Missing extension file: ' + file);
}
console.log('JavaScript syntax and extension entry points checked.');
