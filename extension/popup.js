'use strict';
const find = id => document.querySelector('#' + id);
let origin, pattern, tabId, saved = null, changed = false, addressChanged = false;
const message = find('message');

async function action(ui, extra = {}) {
  const response = await chrome.runtime.sendMessage({ ui, origin, ...extra });
  if (response.error) throw new Error(response.error);
  return response.result;
}

const attempt = run => async () => {
  try { message.textContent = ''; await run(); }
  catch (error) { message.textContent = error.message; }
};

function showLink(state) {
  const pairing = state.state === 'pairing';
  find('dot').className = `dot ${state.state === 'ready' ? 'good' : state.state === 'disconnected' ? 'bad' : 'wait'}`;
  find('link').textContent = state.state === 'ready' ? 'Connected to desktop app'
    : pairing ? 'Click Allow in the desktop app if it shows this code:'
    : state.state === 'connecting' ? 'Connecting…'
    : state.paired && state.error || 'Not connected to desktop app';
  find('code-wrap').hidden = !pairing;
  find('code').hidden = !pairing;
  find('code').textContent = state.code || '';
  find('pair').hidden = state.state !== 'disconnected';
  if (document.activeElement !== find('port')) find('port').value = state.port;
  if (!addressChanged && document.activeElement !== find('address')) find('address').value = state.address;
  find('connection-address').textContent = `Target: ${state.address}`;
}

// Offers only what can be done now: turn on, save changed options, or turn off.
function showSite() {
  const statusEl = find('status');
  statusEl.textContent = saved ? 'MIDI on' : 'MIDI off';
  statusEl.className = saved ? 'pill live' : 'pill';
  find('enable').hidden = !!saved && !changed;
  find('enable-label').textContent = saved ? 'Save changes' : 'Enable MIDI on this site';
  find('disable').hidden = !saved;
}

async function loadDevices() {
  const ports = await action('devices'), list = find('devices'), selected = saved?.devices || '*';
  list.replaceChildren(...[...ports.inputs, ...ports.outputs].map(port => {
    const label = document.createElement('label'), input = document.createElement('input');
    input.type = 'checkbox';
    input.value = port.id;
    input.checked = selected === '*' || selected.includes(port.id);
    label.append(input, `${port.name} (${port.type})`);
    return label;
  }));
  if (!list.children.length) list.textContent = 'No devices found';
}

async function refresh() {
  const state = await action('status');
  showLink(state);
  saved = state.grants[origin] || null;
  changed = false;
  find('sysex').checked = saved?.sysex === true;
  find('receive-buffer').value = saved?.receiveBufferMs ?? 0;
  const all = (saved?.devices || '*') === '*';
  find('all-devices').checked = all;
  find('devices').hidden = all;
  showSite();
  if (!all) await loadDevices();
}

find('enable').onclick = attempt(async () => {
  if (!await chrome.permissions.request({ origins: [pattern] })) throw new Error('Site permission was declined');
  const devices = find('all-devices').checked ? '*' : [...document.querySelectorAll('#devices input:checked')].map(input => input.value);
  if (devices !== '*' && !devices.length) throw new Error('Choose at least one device');
  await action('enable', { sysex: find('sysex').checked, devices, receiveBufferMs: Number(find('receive-buffer').value) });
  await refresh();
  find('reload').hidden = false;
});

find('disable').onclick = attempt(async () => { await action('disable'); await refresh(); find('reload').hidden = false; });
find('reload').onclick = attempt(async () => { await chrome.tabs.reload(tabId); window.close(); });
find('all-devices').onchange = attempt(async () => {
  const all = find('all-devices').checked;
  find('devices').hidden = all;
  if (!all) await loadDevices();
});
find('site').onchange = () => { changed = true; showSite(); };
find('pair').onclick = attempt(() => action('link', { start: true }));
find('save-port').onclick = attempt(async () => { await action('port', { port: Number(find('port').value) }); await action('link'); });
find('save-connection').onclick = attempt(async () => {
  await action('connection', { address: find('address').value.trim() });
  addressChanged = false;
  await action('link', { start: true });
  showLink(await action('status'));
});
find('local-connection').onclick = attempt(async () => {
  addressChanged = false;
  find('address').value = 'ws://127.0.0.1:38620';
  await action('connection', { address: find('address').value });
  await action('link', { start: true });
});
find('address').oninput = () => { addressChanged = true; };
find('transport-lab').onclick = attempt(() => chrome.tabs.create({ url: chrome.runtime.getURL('transport-lab.html') }));

setInterval(() => action('status').then(showLink).catch(() => {}), 1000);
action('status').then(state => { showLink(state); if (state.paired) return action('link'); }).catch(() => {});

attempt(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = URL.canParse(tab?.url) ? new URL(tab.url) : null;
  if (url?.protocol === 'http:' && url.searchParams.get('midi2bridge') === '1') {
    find('use-page-connection').hidden = false;
    find('use-page-connection').closest('.disclosure-card').open = true;
    find('use-page-connection').onclick = () => { addressChanged = true; find('address').value = `ws://${url.host}`; find('address').focus(); };
  }
  if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) {
    find('unavailable').hidden = false;
    return;
  }
  tabId = tab.id;
  origin = url.origin;
  pattern = `${url.protocol}//${url.hostname}/*`;
  find('origin').textContent = url.host;
  await refresh();
  find('site').hidden = false;
})();
