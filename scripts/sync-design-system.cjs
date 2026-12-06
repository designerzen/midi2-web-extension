'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const sourceDir = path.join(root, 'shared', 'design-system');
const targetDir = path.join(root, 'extension', 'design-system');

fs.mkdirSync(targetDir, { recursive: true });
for (const file of ['tokens.css', 'components.css']) {
  fs.copyFileSync(path.join(sourceDir, file), path.join(targetDir, file));
}
console.log('Synced design system stylesheets to extension/design-system/.');
