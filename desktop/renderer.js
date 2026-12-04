'use strict';
const find = id => document.querySelector('#' + id);
const toggles = ['minimizeToTray', 'startInTray', 'launchAtLogin', 'browserLaunch', 'autoUpdate'];
const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;
async function attempt(action) {
  try { find('problem').textContent = ''; await action(); }
  catch (error) { find('problem').textContent = error.message; }
  await refresh();
}
function row(title, detail, ...buttons) {
  const item = document.createElement('li'), text = document.createElement('span'), small = document.createElement('small');
  text.textContent = title; small.textContent = detail; item.append(text, small);
  for (const [label, action, kind] of buttons) {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = label; button.className = kind || '';
    button.onclick = () => attempt(action); item.append(button);
  }
  return item;
}
// A device with both directions is one entry.
function devices(inputs, outputs) {
  const found = new Map();
  for (const [direction, list] of [['In', inputs], ['Out', outputs]]) {
    for (const { name } of list) found.set(name, new Set(found.get(name)).add(direction));
  }
  return [...found].map(([name, directions]) => [name, [...directions].join(' · ')]);
}
function headline(server, capabilities) {
  if (!server.listening) return [server.error ? 'bad' : '', server.error || 'Starting…'];
  if (capabilities.error) return ['bad', 'MIDI is unavailable'];
  if (server.pending.length) return ['wait', 'Waiting for your approval'];
  const connected = server.paired.reduce((total, item) => total + item.connections, 0);
  return connected ? ['good', `${count(connected, 'browser')} connected`] : ['', 'Ready · no browser connected'];
}
async function refresh() {
  try {
    const { capabilities, inputs, outputs, mock, server, settings, updates, packaged, extensionFolder, launcherError } = await window.bridge.status();
    const [tone, text] = headline(server, capabilities);
    find('dot').className = `dot ${tone}`; find('server').textContent = text;
    const warnings = [capabilities.error, !capabilities.error && !capabilities.umpSupport && 'This system supports MIDI 1.0 only.',
      mock && 'Demo mode: no hardware is used.', launcherError].filter(Boolean);
    find('warning').hidden = !warnings.length; find('warning').textContent = warnings.join('\n');
    find('requests').hidden = !server.pending.length;
    // Rebuild only on change so refreshes do not steal focus from a button being used.
    list('pending', server.pending, request => row(request.code, '',
      ['Allow', () => window.bridge.approve(request.id), 'primary'], ['Deny', () => window.bridge.deny(request.id)]));
    list('devices', devices(inputs, outputs), ([name, directions]) => row(name, directions), 'No MIDI devices found');
    list('paired', server.paired, item => row(server.paired.length > 1 ? `Extension ${item.origin.slice(-6)}` : 'Browser extension',
      item.connections ? 'Connected' : 'Not connected', ['Remove', () => window.bridge.revoke(item.origin)]), 'None yet');
    // Show the steps while they are needed, without overriding a later choice.
    const unpaired = !server.paired.length && !server.pending.length;
    if (unpaired !== wasUnpaired) find('setup').open = wasUnpaired = unpaired;
    for (const key of toggles) find(key).checked = settings[key];
    find('launchAtLogin').parentElement.hidden = !packaged;
    find('autoUpdate').parentElement.hidden = updates.mode === 'off';
    if (document.activeElement !== find('port')) find('port').value = settings.port;
    find('folder').title = extensionFolder;
    find('version').textContent = [`Version ${updates.version}`, describe(updates)].filter(Boolean).join(' · ');
    find('update').hidden = !updates.action; find('update').textContent = updates.action || '';
    find('update').className = ['ready', 'available'].includes(updates.state) ? 'primary' : '';
  } catch (error) { find('problem').textContent = error.message; }
}
function describe({ state, next, percent, error }) {
  if (state === 'checking') return 'Checking…';
  if (state === 'current') return 'Up to date';
  if (state === 'downloading') return `Downloading ${next}: ${percent}%`;
  if (state === 'ready') return `${next} installs when you quit`;
  if (state === 'available' && error) return `${next} could not be installed: ${error}`;
  if (state === 'available') return `${next} is available`;
  if (state === 'error') return `Update failed: ${error}`;
  return '';
}
const rendered = new Map();
let wasUnpaired;
function list(id, values, build, empty) {
  const key = JSON.stringify(values);
  if (rendered.get(id) === key) return;
  rendered.set(id, key);
  const items = values.map(build);
  if (!items.length && empty) { const item = document.createElement('li'); item.className = 'empty'; item.textContent = empty; items.push(item); }
  find(id).replaceChildren(...items);
}
for (const key of toggles) find(key).onchange = event => attempt(() => window.bridge.settings({ [key]: event.target.checked }));
find('port-form').onsubmit = event => { event.preventDefault(); attempt(() => window.bridge.settings({ port: Number(find('port').value) })); };
find('folder').onclick = () => attempt(() => window.bridge.openExtensionFolder());
// Browsers refuse to open their own pages for another program, so hand over the address.
find('copy').onclick = () => attempt(async () => { await window.bridge.copyExtensionsAddress(); find('copy').textContent = 'Copied: paste into the address bar'; });
find('update').onclick = () => attempt(() => window.bridge.update());
window.bridge.onChange(refresh);
refresh();
