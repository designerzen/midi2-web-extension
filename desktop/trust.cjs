'use strict';
const { fileURLToPath } = require('node:url');
// Compares the files two addresses name. Chromium and Node escape characters such as
// the ~ in a short Windows path differently, so the address text need not match.
function isPage(url, file) {
  try { return fileURLToPath(url) === file; } catch { return false; }
}
module.exports = { isPage };
