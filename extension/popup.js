'use strict';
let origin, pattern, selected = '*';
const message = document.querySelector('#message');
async function action(ui, extra = {}) {
  const response = await chrome.runtime.sendMessage({ ui, origin, ...extra });
  if (response.error) throw new Error(response.error);
  return response.result;
}
function showLink(state) {
  document.querySelector('#link').textContent = state.state === 'ready' ? 'Connected'
    : state.state === 'pairing' ? `Waiting for approval. Check that the desktop app shows code ${state.code}, then click Allow there.`
    : state.state === 'connecting' ? 'Connecting…'
    : state.error || (state.paired ? 'Not connected' : 'Not paired yet');
  document.querySelector('#pair').hidden = state.state !== 'disconnected';
  const port = document.querySelector('#port');
  if (document.activeElement !== port) port.value = state.port;
}
async function refresh() {
  const state = await action('status');
  showLink(state);
  document.querySelector('#sysex').checked = state.grants[origin]?.sysex === true;
  selected = state.grants[origin]?.devices || '*';
  document.querySelector('#all-devices').checked = selected === '*';
  document.querySelector('#status').textContent = state.grants[origin] ? 'Enabled for this origin' : 'MIDI access is disabled';
}
document.querySelector('#enable').onclick = async () => {
  try {
    if (!origin) throw new Error('Open an HTTPS website or localhost first');
    const allowed = await chrome.permissions.request({ origins: [pattern] });
    if (!allowed) throw new Error('Site permission was declined');
    const devices = document.querySelector('#all-devices').checked ? '*' : [...document.querySelectorAll('#devices input:checked')].map(input => input.value);
    if (devices !== '*' && !devices.length) throw new Error('Choose at least one device or allow all devices');
    await action('enable', { sysex: document.querySelector('#sysex').checked, devices }); await refresh();
    message.textContent = 'Enabled. Reload the website to connect.';
  } catch (error) { message.textContent = error.message; }
};
document.querySelector('#all-devices').onchange = event => {
  if (!event.target.checked && !document.querySelector('#devices').children.length) document.querySelector('#load-devices').click();
};
document.querySelector('#load-devices').onclick = async () => {
  try {
    const ports = await action('devices');
    const list = document.querySelector('#devices'); list.replaceChildren();
    for (const port of [...ports.inputs, ...ports.outputs]) {
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'checkbox'; input.value = port.id; input.checked = selected === '*' || selected.includes(port.id);
      label.append(input, document.createTextNode(` ${port.name} (${port.type})`)); list.append(label);
    }
    document.querySelector('#all-devices').checked = false;
    if (!list.children.length) message.textContent = 'No devices detected. Check the desktop app.';
  } catch (error) { message.textContent = error.message; }
};
document.querySelector('#disable').onclick = async () => {
  try { await action('disable'); await refresh(); message.textContent = 'Access revoked. Reload to restore the browser API.'; }
  catch (error) { message.textContent = error.message; }
};
document.querySelector('#pair').onclick = () => action('link', { start: true }).catch(error => { message.textContent = error.message; });
document.querySelector('#save-port').onclick = async () => {
  try { await action('port', { port: Number(document.querySelector('#port').value) }); await action('link'); message.textContent = ''; }
  catch (error) { message.textContent = error.message; }
};
setInterval(() => action('status').then(showLink).catch(() => {}), 1000);
action('status').then(state => { if (state.paired) return action('link'); }).catch(() => {});
(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = new URL(tab.url);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) throw new Error('Open an HTTPS website or localhost first');
  origin = url.origin; pattern = `${url.protocol}//${url.hostname}/*`;
  document.querySelector('#origin').textContent = origin;
  await refresh();
})().catch(error => { message.textContent = error.message; document.querySelector('#enable').disabled = true; document.querySelector('#disable').disabled = true; });
