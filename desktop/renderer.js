'use strict';
const find = id => document.querySelector('#' + id);
const toggles = ['minimizeToTray', 'startInTray', 'launchAtLogin', 'browserLaunch'];
const shortName = origin => origin.replace('chrome-extension://', '');
async function attempt(action) {
  try { find('problem').textContent = ''; await action(); }
  catch (error) { find('problem').textContent = error.message; }
  await refresh();
}
function row(title, detail, ...buttons) {
  const item = document.createElement('li'), text = document.createElement('span'), small = document.createElement('small');
  text.textContent = title; small.textContent = detail; item.append(text, small);
  for (const [label, action] of buttons) {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
    button.onclick = () => attempt(action); item.append(button);
  }
  return item;
}
async function refresh() {
  try {
    const { capabilities, inputs, outputs, mock, server, settings, packaged, extensionFolder, launcherError } = await window.bridge.status();
    find('launcher-error').textContent = launcherError || '';
    find('server').textContent = server.listening ? `Listening on ws://127.0.0.1:${server.port} · ${server.sessions} open MIDI session${server.sessions === 1 ? '' : 's'}` : server.error || 'Not listening';
    find('requests').hidden = !server.pending.length;
    // Rebuild only on change so refreshes do not steal focus from a button being used.
    list('pending', server.pending, request => row(`Code ${request.code}`, shortName(request.origin),
      ['Allow', () => window.bridge.approve(request.id)], ['Deny', () => window.bridge.deny(request.id)]));
    list('paired', server.paired, item => row(shortName(item.origin), item.connections ? 'Connected' : 'Paired, not connected',
      ['Revoke', () => window.bridge.revoke(item.origin)]), 'No browser extension is paired yet.');
    find('backend').textContent = capabilities.backend;
    find('detail').textContent = capabilities.error || (mock ? 'Demo mode: messages return through a software loopback. No hardware is used.' : capabilities.umpSupport ? 'Native UMP transport available. Device capabilities may vary.' : 'MIDI 1.0 compatibility transport. Full MIDI 2.0 is unavailable on this backend.');
    list('devices', [...inputs.map(device => ['Input', device]), ...outputs.map(device => ['Output', device])],
      ([direction, device]) => row(device.name, direction), 'No MIDI devices detected.');
    for (const key of toggles) find(key).checked = settings[key];
    find('launchAtLogin').disabled = !packaged; find('login-note').textContent = packaged ? '' : '(packaged app only)';
    if (document.activeElement !== find('port')) find('port').value = settings.port;
    find('folder-path').textContent = extensionFolder;
  } catch (error) { find('problem').textContent = error.message; }
}
const rendered = new Map();
function list(id, values, build, empty) {
  const key = JSON.stringify(values);
  if (rendered.get(id) === key) return;
  rendered.set(id, key);
  const items = values.map(build);
  if (!items.length && empty) { const item = document.createElement('li'); item.textContent = empty; items.push(item); }
  find(id).replaceChildren(...items);
}
for (const key of toggles) find(key).onchange = event => attempt(() => window.bridge.settings({ [key]: event.target.checked }));
find('port-form').onsubmit = event => { event.preventDefault(); attempt(() => window.bridge.settings({ port: Number(find('port').value) })); };
find('folder').onclick = () => attempt(() => window.bridge.openExtensionFolder());
find('hide').onclick = () => window.bridge.hide();
window.bridge.onChange(refresh);
refresh();
