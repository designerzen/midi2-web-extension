'use strict';
const find = id => document.querySelector('#' + id);
const toggles = ['minimizeToTray', 'startInTray', 'launchAtLogin', 'browserLaunch', 'autoUpdate'];
const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const labelize = value => value.split('-').map(part => part ? part[0].toUpperCase() + part.slice(1) : '').join(' ');
const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;

/* Theme switcher (persisted locally: system -> light -> dark) */
const THEME_KEY = 'midi2-bridge-theme';
const THEME_MODES = ['system', 'light', 'dark'];
const THEME_LABELS = { system: 'Theme: Auto', light: 'Theme: Light', dark: 'Theme: Dark' };

function applyTheme(mode) {
  const valid = THEME_MODES.includes(mode) ? mode : 'system';
  if (valid === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', valid);
  const btn = find('theme-toggle');
  if (btn) {
    btn.textContent = THEME_LABELS[valid];
    btn.setAttribute('aria-label', `${THEME_LABELS[valid]}. Activate to change theme.`);
  }
  try { localStorage.setItem(THEME_KEY, valid); } catch {}
}

function initTheme() {
  let saved = 'system';
  try { saved = localStorage.getItem(THEME_KEY) || 'system'; } catch {}
  applyTheme(saved);
  const btn = find('theme-toggle');
  if (btn) {
    btn.onclick = () => {
      const current = document.documentElement.getAttribute('data-theme') || 'system';
      const next = THEME_MODES[(THEME_MODES.indexOf(current) + 1) % THEME_MODES.length];
      applyTheme(next);
    };
  }
}

async function attempt(action) {
  try { find('problem').textContent = ''; await action(); }
  catch (error) { find('problem').textContent = error.message; }
  await refresh();
}

function row(title, metaNodes, ...buttons) {
  const item = document.createElement('li');
  const text = document.createElement('span');
  text.className = 'item-title';
  text.textContent = title;
  item.append(text);

  if (metaNodes && metaNodes.length) {
    const meta = document.createElement('span');
    meta.className = 'item-meta';
    meta.append(...metaNodes);
    item.append(meta);
  }

  for (const [label, action, kind] of buttons) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.className = kind ? `${kind} compact` : 'compact';
    button.onclick = () => attempt(action);
    item.append(button);
  }
  return item;
}

function tag(text, cls = 'pill-tag') {
  const el = document.createElement('span');
  el.className = cls;
  el.textContent = text;
  return el;
}

// A device with both directions is one entry.
function devices(inputs, outputs) {
  const found = new Map();
  for (const [direction, list] of [['In', inputs], ['Out', outputs]]) {
    for (const { name } of list) found.set(name, new Set(found.get(name)).add(direction));
  }
  return [...found].map(([name, directions]) => [name, [...directions]]);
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
    const { capabilities, inputs, outputs, mock, server, settings, updates, instrument, packaged, extensionFolder, launcherError } = await window.bridge.status();
    const [tone, text] = headline(server, capabilities);
    find('dot').className = `dot ${tone}`.trim();
    find('server').textContent = text;

    const warnings = [
      capabilities.error,
      !capabilities.error && !capabilities.umpSupport && 'This system supports MIDI 1.0 only.',
      mock && 'Demo mode: no hardware is used.',
      launcherError
    ].filter(Boolean);
    find('warning').hidden = !warnings.length;
    find('warning').textContent = warnings.join('\n');

    find('requests').hidden = !server.pending.length;
    // Rebuild only on change so refreshes do not steal focus from a button being used.
    list('pending', server.pending, request => row(
      request.code,
      [],
      ['Allow', () => window.bridge.approve(request.id), 'primary'],
      ['Deny', () => window.bridge.deny(request.id)]
    ));

    const deviceList = devices(inputs, outputs);
    const countPill = find('devices-count');
    if (countPill) {
      countPill.textContent = count(deviceList.length, 'device');
      countPill.className = deviceList.length ? 'pill live' : 'pill';
    }
    list('devices', deviceList, ([name, dirs]) => row(name, dirs.map(d => tag(d))), 'No MIDI devices found');

    renderInstrument(instrument);

    list('paired', server.paired, item => row(
      server.paired.length > 1 ? `Extension ${item.origin.slice(-6)}` : 'Browser extension',
      [tag(item.connections ? 'Connected' : 'Not connected', item.connections ? 'pill live' : 'pill')],
      ['Remove', () => window.bridge.revoke(item.origin)]
    ), 'No browsers paired yet');

    // Show the steps while they are needed, without overriding a later choice.
    const unpaired = !server.paired.length && !server.pending.length;
    if (unpaired !== wasUnpaired) find('setup').open = wasUnpaired = unpaired;

    for (const key of toggles) find(key).checked = settings[key];
    find('launchAtLogin').closest('.toggle-row').hidden = !packaged;
    find('autoUpdate').closest('.toggle-row').hidden = updates.mode === 'off';
    if (document.activeElement !== find('port')) find('port').value = settings.port;

    find('folder').title = extensionFolder;
    find('version').textContent = [`Version ${updates.version}`, describe(updates)].filter(Boolean).join(' · ');
    find('update').hidden = !updates.action;
    find('update').textContent = updates.action || '';
    find('update').className = ['ready', 'available'].includes(updates.state) ? 'primary compact' : 'compact';
  } catch (error) {
    find('problem').textContent = error.message;
  }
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
let wasUnpaired, instrumentPlaying = false, catalogReady = false;

function fillSelect(id, values, format = labelize) {
  const select = find(id);
  select.replaceChildren(...values.map(v => new Option(format(String(v)), String(v))));
}

function renderInstrument(inst) {
  const section = find('instrument');
  if (!inst) { section.hidden = true; return; }
  section.hidden = false;
  instrumentPlaying = inst.playing;

  if (!catalogReady && inst.catalog) {
    fillSelect('inst-genre', inst.catalog.genres);
    fillSelect('inst-emotion', inst.catalog.emotions);
    fillSelect('inst-tuning', inst.catalog.tunings);
    fillSelect('inst-algorithm', inst.catalog.algorithms);
    fillSelect('inst-mode', inst.catalog.modes);
    fillSelect('inst-root', NOTE_NAMES.map((_, i) => i), i => NOTE_NAMES[Number(i)]);
    catalogReady = true;
  }

  const pill = find('inst-status');
  pill.className = inst.playing ? 'pill live' : 'pill';
  if (inst.playing) {
    const np = inst.nowPlaying;
    const parts = [inst.mpe ? 'MPE' : 'MIDI 2.0', np?.chord, np ? `Bar ${np.bar}/${np.bars}` : 'Playing'].filter(Boolean);
    pill.textContent = parts.join(' · ');
  } else {
    pill.textContent = inst.enabled ? 'Ready' : 'Port off';
  }

  const toggle = find('inst-toggle');
  toggle.textContent = inst.playing ? 'Stop' : 'Play';
  toggle.className = inst.playing ? 'danger' : 'primary';
  toggle.setAttribute('aria-pressed', String(inst.playing));

  const o = inst.options;
  if (document.activeElement !== find('inst-genre')) find('inst-genre').value = o.genre;
  if (document.activeElement !== find('inst-emotion')) find('inst-emotion').value = o.emotion;
  if (document.activeElement !== find('inst-tuning')) find('inst-tuning').value = o.tuning;
  if (document.activeElement !== find('inst-algorithm')) find('inst-algorithm').value = o.algorithm;
  if (document.activeElement !== find('inst-mode')) find('inst-mode').value = o.mode;
  if (document.activeElement !== find('inst-root')) find('inst-root').value = String(o.root);
  if (document.activeElement !== find('inst-tempo')) find('inst-tempo').value = String(o.tempo);
  find('inst-tempo-val').textContent = `${o.tempo} BPM`;
  const energyPct = Math.round(o.energy * 100);
  if (document.activeElement !== find('inst-energy')) find('inst-energy').value = String(energyPct);
  find('inst-energy-val').textContent = `${energyPct}%`;
  find('inst-mpe').checked = inst.mpe;
  find('inst-piano').checked = inst.pianoProfile !== false;
  find('inst-drum').checked = inst.drumProfile !== false;
  find('inst-flex').checked = inst.flexData !== false;
  find('inst-enabled').checked = inst.enabled;
  for (const box of document.querySelectorAll('[data-part]')) {
    box.checked = o.parts.includes(box.dataset.part);
  }
}

function list(id, values, build, empty) {
  const key = JSON.stringify(values);
  if (rendered.get(id) === key) return;
  rendered.set(id, key);
  const items = values.map(build);
  if (!items.length && empty) {
    const item = document.createElement('li');
    item.className = 'empty';
    item.textContent = empty;
    items.push(item);
  }
  find(id).replaceChildren(...items);
}

for (const key of toggles) find(key).onchange = event => attempt(() => window.bridge.settings({ [key]: event.target.checked }));
find('port-form').onsubmit = event => { event.preventDefault(); attempt(() => window.bridge.settings({ port: Number(find('port').value) })); };
find('folder').onclick = () => attempt(() => window.bridge.openExtensionFolder());
// Browsers refuse to open their own pages for another program, so hand over the address.
find('copy').onclick = () => attempt(async () => { await window.bridge.copyExtensionsAddress(); find('copy').textContent = 'Copied: paste into address bar'; });
find('update').onclick = () => attempt(() => window.bridge.update());
find('inst-toggle').onclick = () => attempt(() => instrumentPlaying ? window.bridge.instrumentStop() : window.bridge.instrumentStart());
find('inst-shuffle').onclick = () => attempt(() => window.bridge.instrumentRandomize());
find('inst-genre').onchange = e => attempt(() => window.bridge.instrumentConfig({ genre: e.target.value }));
find('inst-emotion').onchange = e => attempt(() => window.bridge.instrumentConfig({ emotion: e.target.value }));
find('inst-tuning').onchange = e => attempt(() => window.bridge.instrumentConfig({ tuning: e.target.value }));
find('inst-algorithm').onchange = e => attempt(() => window.bridge.instrumentConfig({ algorithm: e.target.value }));
find('inst-mode').onchange = e => attempt(() => window.bridge.instrumentConfig({ mode: e.target.value }));
find('inst-root').onchange = e => attempt(() => window.bridge.instrumentConfig({ root: Number(e.target.value) }));
find('inst-tempo').oninput = e => { find('inst-tempo-val').textContent = `${e.target.value} BPM`; };
find('inst-tempo').onchange = e => attempt(() => window.bridge.instrumentConfig({ tempo: Number(e.target.value) }));
find('inst-energy').oninput = e => { find('inst-energy-val').textContent = `${e.target.value}%`; };
find('inst-energy').onchange = e => attempt(() => window.bridge.instrumentConfig({ energy: Number(e.target.value) / 100 }));
find('inst-mpe').onchange = e => attempt(() => window.bridge.instrumentConfig({ mpe: e.target.checked }));
find('inst-piano').onchange = e => attempt(() => window.bridge.instrumentConfig({ pianoProfile: e.target.checked }));
find('inst-drum').onchange = e => attempt(() => window.bridge.instrumentConfig({ drumProfile: e.target.checked }));
find('inst-flex').onchange = e => attempt(() => window.bridge.instrumentConfig({ flexData: e.target.checked }));
find('inst-enabled').onchange = e => attempt(() => window.bridge.instrumentConfig({ enabled: e.target.checked }));
for (const box of document.querySelectorAll('[data-part]')) {
  box.onchange = () => {
    const selected = [...document.querySelectorAll('[data-part]:checked')].map(el => el.dataset.part);
    if (!selected.length) { box.checked = true; return; }
    attempt(() => window.bridge.instrumentConfig({ parts: selected }));
  };
}

initTheme();
window.bridge.onChange(refresh);
refresh();
