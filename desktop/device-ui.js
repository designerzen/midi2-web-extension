'use strict';
// Device rows keep their DOM nodes across status updates so expanded details,
// keyboard focus and the profile search survive hot-plug events.
const deviceRows = new Map();
let previousPorts = null, pickerPort = null, searchRevision = 0;

function deviceText(tagName, text, className = '') {
  const node = document.createElement(tagName);
  node.textContent = text;
  node.className = className;
  return node;
}

function deviceButton(label, icon, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'compact';
  button.append(makeIcon(icon), deviceText('span', label));
  button.onclick = action;
  return button;
}

function renderDevices(ports, error) {
  const present = new Map(ports.map(port => [port.key, port]));
  if (previousPorts) {
    const added = ports.filter(port => !previousPorts.has(port.key)).map(port => port.name);
    const removed = [...previousPorts.values()].filter(port => !present.has(port.key)).map(port => port.name);
    if (added.length || removed.length) find('device-announcement').textContent = [added.length && `Connected: ${added.join(', ')}.`, removed.length && `Disconnected: ${removed.join(', ')}.`].filter(Boolean).join(' ');
  }
  previousPorts = present;
  find('devices-count').textContent = count(ports.length, 'device port');
  find('devices-count').className = ports.length ? 'pill live' : 'pill';
  find('device-catalogue-error').hidden = !error;
  find('device-catalogue-error').textContent = error || '';
  for (const [key, row] of deviceRows) {
    if (!present.has(key)) { row.item.remove(); deviceRows.delete(key); }
  }
  find('devices').querySelector('.empty')?.remove();
  for (const port of ports) {
    let row = deviceRows.get(port.key);
    if (!row) {
      const item = document.createElement('li'); item.className = 'device-item';
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      const copy = document.createElement('span'); copy.className = 'device-copy';
      const title = deviceText('span', port.name, 'item-title');
      const caption = deviceText('span', '', 'device-caption');
      copy.append(title, caption);
      const badges = document.createElement('span'); badges.className = 'device-badges';
      summary.append(copy, badges);
      const body = document.createElement('div'); body.className = 'device-body';
      details.append(summary, body); item.append(details);
      row = { item, details, title, caption, badges, body, port, error };
      details.ontoggle = () => { if (details.open && !row.loaded) loadDeviceDetails(row); };
      deviceRows.set(port.key, row);
    }
    const detailsKey = JSON.stringify([port.profile?.id, port.source, port.canRemember, port.endpoints, error]);
    const changed = row.detailsKey !== detailsKey;
    row.detailsKey = detailsKey;
    row.port = port; row.error = error;
    row.caption.textContent = port.profile ? `${port.profile.name} · ${port.source === 'manual' ? 'Selected profile' : 'Auto matched'}` : 'Not identified · Look up a profile';
    row.badges.replaceChildren(...port.directions.map(direction => tag(direction)), ...(port.isNew ? [tag('New', 'pill live')] : []));
    if (changed) { row.loaded = false; if (row.details.open) loadDeviceDetails(row); }
    // Avoid moving a focused row when nothing about its position has changed.
    const index = ports.indexOf(port);
    if (find('devices').children[index] !== row.item) find('devices').insertBefore(row.item, find('devices').children[index] || null);
  }
  if (!ports.length) find('devices').append(deviceText('li', 'No MIDI devices found. Plug in a device to identify it.', 'empty'));
  if (pickerPort && !present.has(pickerPort.key)) find('device-picker-error').textContent = 'This port was disconnected. Reconnect it and reopen lookup.';
}

async function loadDeviceDetails(row) {
  const { port, body } = row;
  const revision = row.detailRevision = (row.detailRevision || 0) + 1;
  row.loaded = true;
  body.replaceChildren(deviceText('p', 'Loading profile…', 'muted'));
  try {
    const profile = port.profile ? await window.bridge.deviceProfile(port.profile.id) : null;
    if (row.detailRevision !== revision || !row.item.isConnected) return;
    body.replaceChildren();
    if (profile) {
      if (profile.description) body.append(deviceText('p', profile.description));
      if (profile.abilities.length) body.append(deviceText('p', profile.abilities.join(' · '), 'muted'));
      if (profile.notice) body.append(deviceText('p', profile.notice));
      for (const doc of profile.documentation) body.append(deviceButton(doc.title || 'Open manual', 'external', () => attempt(() => window.bridge.deviceDocumentation({ id: profile.id, index: doc.index }))));
      body.append(deviceText('p', `midi-devices · ${port.source === 'manual' ? 'Selected by you' : 'Matched by port identity or name'}. Verify the hardware model and mode before using its mappings.`, 'muted'));
    } else {
      body.append(deviceText('p', row.error || 'This port name does not identify a catalogue profile. Search for the manufacturer and model to see setup notes and manuals.', 'muted'));
    }
    const technical = document.createElement('details');
    technical.append(deviceText('summary', 'Port details'));
    for (const endpoint of port.endpoints) technical.append(deviceText('p', `${endpoint.direction} · MIDI ${endpoint.protocol || 'unknown'} · ${endpoint.id || 'No stable ID'} · index ${endpoint.index}`, 'muted'));
    body.append(technical);
    if (port.directions.includes('In') && port.directions.includes('Out') && port.endpoints.every(e => e.protocol === 2)) body.append(probeSection(port));
    if (!row.error) body.append(deviceButton(profile ? 'Change profile' : 'Look up profile', 'search', () => openDevicePicker(row.port)));
    if (port.source === 'manual') body.append(deviceButton('Use automatic match', 'check', () => attempt(() => window.bridge.deviceSelect({ key: port.key, profileId: null }))));
  } catch (error) {
    row.loaded = false;
    body.replaceChildren(deviceText('p', error.message, 'muted'));
  }
}

// Sends messages to the hardware, so it only runs on request.
function probeSection(port) {
  const box = document.createElement('div'); box.className = 'device-probe';
  const result = deviceText('p', '', 'muted'); result.setAttribute('role', 'status');
  const ask = deviceButton('Ask the device', 'search', async () => {
    ask.disabled = true; result.textContent = 'Asking…';
    try { result.replaceChildren(...describeEndpoint(await window.bridge.deviceProbe(port.key))); }
    catch (error) { result.textContent = error.message; }
    finally { ask.disabled = false; }
  });
  box.append(deviceText('p', 'Ask the device to describe itself over MIDI 2.0. This sends a few messages to the hardware.', 'muted'), ask, result);
  return box;
}
function describeEndpoint(info) {
  const lines = [info.name ? `Reports itself as ${info.name}` : 'Reports no name'];
  if (info.identity) lines.push(`Manufacturer ID ${info.identity.manufacturer.map(b => b.toString(16).padStart(2, '0')).join(' ')}, family ${info.identity.family}, model ${info.identity.model}`);
  for (const block of info.functionBlocks) lines.push(`Block ${block.block + 1}${block.name ? ` “${block.name}”` : ''}: ${block.direction || 'unknown direction'}, groups ${block.firstGroup + 1}–${block.firstGroup + block.groups}${block.active ? '' : ' (inactive)'}`);
  lines.push(info.ci.length ? `MIDI-CI: ${info.ci.length} device${info.ci.length === 1 ? '' : 's'} answered${info.ci.some(d => d.categories.profiles) ? ', profiles supported' : ''}` : 'MIDI-CI: no reply');
  return lines.map(line => { const el = document.createElement('span'); el.textContent = line; el.style.display = 'block'; return el; });
}

function openDevicePicker(port) {
  pickerPort = port;
  find('device-picker-port').textContent = `${port.name}. ${port.canRemember ? 'Your selection is remembered for this port.' : 'No unique stable ID: your selection lasts for this connection.'}`;
  find('device-picker-error').textContent = '';
  find('device-query').value = port.profile?.name || '';
  find('device-picker').showModal();
  find('device-query').focus();
  find('device-query').select();
  searchDeviceProfiles();
}

async function searchDeviceProfiles() {
  const revision = ++searchRevision;
  const query = find('device-query').value;
  try {
    const results = await window.bridge.deviceSearch(query);
    if (revision !== searchRevision || !pickerPort) return;
    find('device-search-status').textContent = results.total ? `${results.total} profiles${results.total > results.items.length ? ` · showing the first ${results.items.length}; refine your search` : ''}` : 'No profiles found. Try the manufacturer or a shorter model name.';
    find('device-search-results').replaceChildren(...results.items.map(profile => {
      const item = document.createElement('li'); item.className = 'device-search-item';
      const text = document.createElement('div');
      text.append(deviceText('strong', profile.name));
      if (profile.description) text.append(deviceText('p', profile.description, 'muted'));
      const select = deviceButton('Use profile', 'check', async () => {
        select.disabled = true;
        try {
          await window.bridge.deviceSelect({ key: pickerPort.key, profileId: profile.id });
          find('device-picker').close();
          await refresh();
        } catch (error) { find('device-picker-error').textContent = error.message; }
        finally { select.disabled = false; }
      });
      select.setAttribute('aria-label', `Use profile: ${profile.name}`);
      item.append(text, select);
      return item;
    }));
  } catch (error) {
    if (revision === searchRevision) find('device-picker-error').textContent = error.message;
  }
}

function initDevicePicker() {
  find('device-query').oninput = searchDeviceProfiles;
  find('device-picker-close').onclick = () => find('device-picker').close();
  find('device-picker').onclose = () => { pickerPort = null; searchRevision++; };
}
