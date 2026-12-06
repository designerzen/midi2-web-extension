'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const files = {
  '/': ['index.html', 'text/html'],
  '/demo.js': ['demo.js', 'text/javascript'],
  '/midi2.js': ['../lib/midi2.js', 'text/javascript'],
  '/tokens.css': ['../shared/design-system/tokens.css', 'text/css'],
  '/components.css': ['../shared/design-system/components.css', 'text/css'],
  '/style.css': ['style.css', 'text/css']
};
http.createServer((req, res) => {
  const file = files[new URL(req.url, 'http://localhost').pathname];
  if (!file) { res.writeHead(404); res.end(); return; }
  res.setHeader('Content-Type', file[1]); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(fs.readFileSync(path.join(__dirname, '../demo', file[0])));
}).listen(8787, '127.0.0.1', () => console.log('Test bench: http://127.0.0.1:8787'));
