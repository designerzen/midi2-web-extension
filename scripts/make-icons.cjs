'use strict';
// Draws the logo, app, tray and extension icons without an image toolchain.
// The logo is the five round pin holes of a DIN socket turned upside down, so they
// arch like a bridge. It is a single colour on a transparent background.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// Geometry in unit coordinates (0..1, y down); the arch is centred in the square.
const HOLE = 0.1, ARCH = { x: 0.5, y: 0.69, r: 0.38 };
const holes = [180, 225, 270, 315, 360].map(angle => [ARCH.x + ARCH.r * Math.cos(angle * Math.PI / 180), ARCH.y + ARCH.r * Math.sin(angle * Math.PI / 180)]);
const filled = (u, v) => holes.some(([x, y]) => Math.hypot(u - x, v - y) < HOLE);

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4);
  return out;
}
function png(size, colour) {
  const raw = Buffer.alloc((size * 4 + 1) * size), samples = 4;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let coverage = 0;
    for (let sy = 0; sy < samples; sy++) for (let sx = 0; sx < samples; sx++) {
      if (filled((x + (sx + 0.5) / samples) / size, (y + (sy + 0.5) / samples) / size)) coverage++;
    }
    const offset = y * (size * 4 + 1) + 1 + x * 4;
    raw.set(colour, offset);
    raw[offset + 3] = Math.round(coverage * 255 / samples ** 2);
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// Black on light backgrounds, white on dark ones.
function svg() {
  const n = value => +(value * 512).toFixed(2);
  const dots = holes.map(([x, y]) => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(HOLE)}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><title>MIDI 2 Bridge</title>`
    + `<style>circle{fill:#000}@media (prefers-color-scheme:dark){circle{fill:#fff}}</style>`
    + `${dots}</svg>\n`;
}

const assets = path.join(__dirname, '../desktop/assets');
fs.mkdirSync(assets, { recursive: true });
fs.writeFileSync(path.join(assets, 'logo.svg'), svg());
// PNGs cannot follow the colour scheme, so each logo image comes in black (the default,
// for light backgrounds) and white (for dark ones).
const mono = { '': [0, 0, 0], '-white': [255, 255, 255] };
for (const [suffix, colour] of Object.entries(mono)) fs.writeFileSync(path.join(assets, `icon${suffix}.png`), png(512, colour));
// Tray status colours; "flash" alternates with green while MIDI data is moving.
const tray = { red: [220, 53, 69], orange: [245, 140, 20], green: [34, 160, 75], flash: [120, 255, 150] };
for (const [name, colour] of Object.entries(tray)) fs.writeFileSync(path.join(assets, `tray-${name}.png`), png(32, colour));
const extensionIcons = path.join(__dirname, '../extension/icons');
fs.mkdirSync(extensionIcons, { recursive: true });
for (const size of [16, 32, 48, 128]) for (const [suffix, colour] of Object.entries(mono)) fs.writeFileSync(path.join(extensionIcons, `icon-${size}${suffix}.png`), png(size, colour));
