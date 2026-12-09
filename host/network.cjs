'use strict';
const os = require('node:os');
const QRCode = require('qrcode');

function addresses(interfaces = os.networkInterfaces()) {
  return [...new Set(Object.values(interfaces).flat().filter(item => item && !item.internal && item.family === 'IPv4').map(item => item.address))]
    .sort((a, b) => Number(a.startsWith('169.254.')) - Number(b.startsWith('169.254.')));
}
let cachedKey, cachedCards;
function connectionCards(port, shared) {
  const hosts = shared ? addresses() : ['127.0.0.1'];
  const key = JSON.stringify([port, hosts]);
  if (key !== cachedKey) {
    cachedKey = key;
    cachedCards = Promise.all(hosts.map(async host => {
      const web = `http://${host}:${port}/?midi2bridge=1`;
      return { host, web, websocket: `ws://${host}:${port}`, qr: await QRCode.toDataURL(web, { width: 192, margin: 4 }) };
    }));
  }
  return cachedCards;
}

// The Host is validated before this page is served. It contains no pairing token.
function setupPage(host) {
  const websocket = `ws://${host}`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect to MIDI 2 Bridge</title><style>
body{font:18px/1.6 system-ui,sans-serif;background:#101620;color:#edf2ff;margin:0;padding:32px}main{max-width:680px;margin:auto}h1{line-height:1.2}code{display:block;padding:16px;background:#202b3b;overflow-wrap:anywhere;border-radius:12px}li{margin:16px 0}a{color:#a7caff}small{color:#b7c4d8}
</style><main><h1>Join this MIDI bridge</h1><p>Receive MIDI from one bridge on multiple computers on the same network.</p>
<p>Bridge address</p><code>${websocket}</code>
<ol><li>Install the <a href="https://github.com/designerzen/midi2-web-extension/releases">MIDI 2 Bridge browser extension</a> in Chrome or Edge on each receiving computer. Only the host needs the desktop app.</li>
<li>Open the extension while viewing this page. Under <strong>Bridge connection</strong>, choose <strong>Use this bridge</strong>, then <strong>Save &amp; connect</strong>. You can also paste the address above.</li>
<li>Match the pairing code and click <strong>Allow</strong> on the host computer.</li>
<li>Open your MIDI website over HTTPS, enable MIDI for it in the extension, reload, and select this bridge’s MIDI input.</li></ol>
<p>Repeat on every receiving computer. All subscribers to an input receive its MIDI messages. Use the host’s Test tab to try it with the built-in instrument.</p>
<small>This shares MIDI, not audio. Receiving apps choose how to play or follow it; playback is not guaranteed to stay sample-synchronised. Use a trusted network: connections are unencrypted. If unreachable, check the host firewall, Wi-Fi client isolation and that network sharing is enabled.</small></main></html>`;
}
module.exports = { addresses, connectionCards, setupPage };
