'use strict';
const fs = require('node:fs');
const path = require('node:path');
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function reportHTML(results) {
  const bar = (label, value, maximum, colour = '--chart-1') => `<div class="row"><div class="label"><span>${escape(label)}</span><strong>${value.toFixed(2)} ms</strong></div><div class="track"><div class="fill" style="width:${Math.max(1, value / maximum * 100)}%;background:var(${colour},royalblue)"></div></div></div>`;
  const maximum = Math.max(...results.pipeline.map(item => item.medianBurstMs));
  const pipeline = results.pipeline.map((item, index) => bar(item.mode, item.medianBurstMs, maximum, index ? '--chart-2' : '--chart-1')).join('');
  const local = results.transports.filter(item => item.scenario === 'Local, no injected loss');
  const names = [...new Set(local.map(item => item.transport))];
  const groups = names.map(name => {
    const samples = local.filter(item => item.transport === name);
    const mean = field => samples.reduce((total, item) => total + item[field], 0) / samples.length;
    return { name, median: mean('medianMs'), p95: mean('p95Ms') };
  });
  const peak = Math.max(...groups.map(item => item.p95));
  const transports = groups.map(item => `<h3>${escape(item.name)}</h3>${bar('Mean trial median', item.median, peak, '--chart-2')}${bar('Mean trial p95', item.p95, peak)}`).join('');
  const loss = results.transports.filter(item => item.loss);
  const lossPeak = Math.max(...loss.map(item => item.p95Ms));
  const lossRows = loss.map(item => `${bar(`${item.transport} · p95`, item.p95Ms, lossPeak)}<p class="caption">${item.received}/${item.sent} probes returned within the timeout; ${item.lost} missing, ${item.reordered} out of order. ${item.loss.dropped}/${item.loss.datagrams} outbound host datagrams deliberately dropped.</p>`).join('');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MIDI transport measurements</title><style>
body{margin:0;font:14px/1.5 var(--font-sans,system-ui);color:var(--foreground,CanvasText)}.panel{padding:16px;margin:0 0 16px;background:var(--card,Canvas);border-radius:var(--radius,12px)}h2{font-size:19px;line-height:1.3;margin:0 0 8px}h3{font-size:14px;margin:18px 0 8px}p{margin:8px 0}.caption{font-size:12px;color:var(--muted-foreground,GrayText)}.row{margin:12px 0}.label{display:flex;justify-content:space-between;gap:12px;margin-bottom:5px}.label strong{white-space:nowrap}.track{height:12px;background:var(--secondary,ButtonFace);border-radius:4px}.fill{height:12px;border-radius:4px}ul{padding-left:20px}.metadata{font-size:12px;color:var(--muted-foreground,GrayText)}
</style><section class="panel"><h2>32-message output burst</h2><p>Injected 15 ms send-reply delay. Median of three trials; lower is faster.</p>${pipeline}<p class="caption">Real service worker source in a Node VM, paired WebSocket and mock backend. Browser messaging/storage are stubs. This measures command queuing, not hardware latency.</p></section>
<section class="panel"><h2>Local round-trip timing</h2><p>Three trials of 150 probes per transport, Chromium to Node.js. Each transport was warmed up first.</p>${transports}<p class="caption">Bars show means of trial medians and p95s, not pooled percentiles. WebRTC uses the werift prototype. These are single-computer measurements.</p></section>
<section class="panel"><h2>Seeded loss injection</h2><p>Approximately 10% of outbound host ICE application datagrams dropped after WebRTC negotiation. One trial per policy.</p>${lossRows}<p class="caption">Reliable and short-lifetime channels make different delivery guarantees. The 5 ms lifetime limits retransmission effort, not end-to-end delay. This test does not simulate TCP loss.</p></section>
<section class="panel"><h2>Measurement limits</h2><ul>${results.limitations.map(item => `<li>${escape(item)}</li>`).join('')}</ul><p class="metadata">${escape(results.created)} · ${escape(results.environment.platform)} · Node ${escape(results.environment.node)} · Chromium ${escape(results.environment.chromium)}</p></section></html>`;
}
if (require.main === module) {
  const directory = path.join(__dirname, '../reports');
  const results = JSON.parse(fs.readFileSync(path.join(directory, 'transport-benchmark.json'), 'utf8'));
  fs.writeFileSync(path.join(directory, 'transport-benchmark.html'), reportHTML(results));
}
module.exports = { reportHTML };
