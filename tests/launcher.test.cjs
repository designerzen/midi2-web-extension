const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { register } = require('../desktop/launcher.cjs');
const { EXTENSION_ID } = require('../shared/protocol.cjs');
const { key } = require('../extension/manifest.json');
test('the fixed extension ID matches the manifest key', () => {
  const digest = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  assert.equal(EXTENSION_ID, [...digest].map(c => String.fromCharCode(97 + parseInt(c, 16))).join(''));
});
test('the launcher starts the app detached and answers the browser', { timeout: 20000 }, async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'midi2 launcher '));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const script = path.join(folder, 'app.cjs'), marker = path.join(folder, 'started.txt');
  // Writes after the launcher has exited, proving the app outlives it.
  fs.writeFileSync(script, "setTimeout(() => require('fs').writeFileSync(process.argv[2], process.argv[3]), 500)");
  const { executable, manifest } = register({ directory: folder, command: [process.execPath, script, marker, '--hidden'], system: false });
  assert.deepEqual(JSON.parse(fs.readFileSync(manifest)).allowed_origins, [`chrome-extension://${EXTENSION_ID}/`]);
  const child = spawn(executable, [], { windowsHide: true }), chunks = [];
  child.stdout.on('data', chunk => chunks.push(chunk)); child.stdin.end();
  assert.equal(await new Promise(resolve => child.on('close', resolve)), 0);
  const reply = Buffer.concat(chunks);
  assert.equal(reply.readUInt32LE(0), reply.length - 4); assert.deepEqual(JSON.parse(reply.subarray(4)), { started: true });
  for (const end = Date.now() + 5000; !fs.existsSync(marker);) { assert.ok(Date.now() < end, 'app did not run'); await new Promise(r => setTimeout(r, 50)); }
  await new Promise(r => setTimeout(r, 100));
  assert.equal(fs.readFileSync(marker, 'utf8'), '--hidden');
});
