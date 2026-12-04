'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { isPage } = require('../desktop/trust.cjs');

test('the window page is recognised however its address is escaped', () => {
  const file = path.resolve('RUNNER~1', 'a [b] c', 'index.html');
  const url = pathToFileURL(file).href;
  assert.equal(isPage(url, file), true);
  assert.equal(isPage(url.replace('%7E', '~').replace('%5B', '[').replace('%5D', ']'), file), true);
});
test('other pages and addresses are refused', () => {
  const file = path.resolve('app', 'index.html');
  for (const url of [pathToFileURL(path.resolve('app', 'other.html')).href, pathToFileURL(file).href + '/more', 'https://example.com/index.html', 'about:blank', '', undefined]) {
    assert.equal(isPage(url, file), false, String(url));
  }
});
