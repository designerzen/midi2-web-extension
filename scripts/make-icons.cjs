'use strict';
// Draws the app and tray icons (a five-pin DIN socket) without an image toolchain.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4);
  return out;
}
function png(size, colour = [91, 124, 250]) {
  const raw = Buffer.alloc((size * 4 + 1) * size), samples = 4;
  const pins = [180, 135, 90, 45, 0].map(angle => [0.5 + 0.25 * Math.cos(angle * Math.PI / 180), 0.47 + 0.25 * Math.sin(angle * Math.PI / 180)]);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let alpha = 0, light = 0;
    for (let sy = 0; sy < samples; sy++) for (let sx = 0; sx < samples; sx++) {
      const u = (x + (sx + 0.5) / samples) / size, v = (y + (sy + 0.5) / samples) / size;
      if (Math.hypot(u - 0.5, v - 0.5) > 0.49) continue;
      alpha++;
      if (pins.some(([px, py]) => Math.hypot(u - px, v - py) < 0.075)) light++;
    }
    const offset = y * (size * 4 + 1) + 1 + x * 4, mix = alpha ? light / alpha : 0;
    colour.forEach((base, i) => { raw[offset + i] = Math.round(base + (255 - base) * mix); });
    raw[offset + 3] = Math.round(alpha * 255 / samples ** 2);
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const folder = path.join(__dirname, '../desktop/assets');
fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(folder, 'icon.png'), png(512));
// Tray status colours; "flash" alternates with green while MIDI data is moving.
const tray = { red: [220, 53, 69], orange: [245, 140, 20], green: [34, 160, 75], flash: [120, 255, 150] };
for (const [name, colour] of Object.entries(tray)) fs.writeFileSync(path.join(folder, `tray-${name}.png`), png(32, colour));
