'use strict';
// Paired extensions. Only token hashes are written to disk.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const MAX_TOKENS = 128; // One per browser profile, including network receivers.
const hash = token => createHash('sha256').update(token).digest();
class PairingStore {
  constructor(file) {
    this.file = file; this.origins = new Map();
    if (!file) return;
    try {
      for (const [origin, hashes] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) {
        if (Array.isArray(hashes)) this.origins.set(origin, hashes.filter(h => /^[0-9a-f]{64}$/.test(h)));
      }
    } catch (error) { if (error.code !== 'ENOENT') console.error('Ignoring unreadable pairing file:', error.message); }
  }
  verify(origin, token) {
    if (typeof token !== 'string' || token.length > 128) return false;
    const actual = hash(token);
    return (this.origins.get(origin) || []).some(stored => timingSafeEqual(Buffer.from(stored, 'hex'), actual));
  }
  issue(origin) {
    const token = randomBytes(32).toString('base64url');
    this.origins.set(origin, [...(this.origins.get(origin) || []), hash(token).toString('hex')].slice(-MAX_TOKENS));
    this.save(); return token;
  }
  revoke(origin) { this.origins.delete(origin); this.save(); }
  list() { return [...this.origins.keys()]; }
  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(Object.fromEntries(this.origins), null, 2), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }
}
module.exports = { PairingStore };
