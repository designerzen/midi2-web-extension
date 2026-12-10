'use strict';
const find = id => document.querySelector('#' + id);
const toggles = ['minimizeToTray', 'startInTray', 'launchAtLogin', 'browserLaunch', 'autoUpdate', 'networkSharing', 'readDevices'];
const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const labelize = value => value.split('-').map(part => part ? part[0].toUpperCase() + part.slice(1) : '').join(' ');
const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_PATHS = {
  check: [['polyline', { points: '20 6 9 17 4 12' }]],
  x: [['line', { x1: '18', y1: '6', x2: '6', y2: '18' }], ['line', { x1: '6', y1: '6', x2: '18', y2: '18' }]],
  trash: [['polyline', { points: '3 6 5 6 21 6' }], ['path', { d: 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6' }], ['path', { d: 'M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2' }]],
  play: [['polygon', { points: '6,4 20,12 6,20' }]],
  stop: [['rect', { x: '6', y: '6', width: '12', height: '12', rx: '2' }]],
  download: [['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }], ['polyline', { points: '7 10 12 15 17 10' }], ['line', { x1: '12', y1: '15', x2: '12', y2: '3' }]],
  sun: [['circle', { cx: '12', cy: '12', r: '4' }], ['path', { d: 'M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41' }]],
  moon: [['path', { d: 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z' }]],
  contrast: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 3v18a9 9 0 0 0 0-18z' }]]
};

function makeIcon(name, filled = false) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', filled ? 'icon icon-fill' : 'icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tagName, attrs] of ICON_PATHS[name] || []) {
    const el = document.createElementNS(SVG_NS, tagName);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

/* Accessible Tablist with ArrowLeft / ArrowRight / Home / End keyboard navigation */
function initTabs() {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const activate = (tab, moveFocus = false) => {
    for (const t of tabs) {
      const selected = t === tab;
      t.setAttribute('aria-selected', String(selected));
      t.tabIndex = selected ? 0 : -1;
      const panel = find(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = !selected;
    }
    if (moveFocus) tab.focus();
  };

  for (const tab of tabs) {
    tab.onclick = () => activate(tab);
    tab.onkeydown = event => {
      const idx = tabs.indexOf(tab);
      if (event.key === 'ArrowRight') { event.preventDefault(); activate(tabs[(idx + 1) % tabs.length], true); }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); activate(tabs[(idx - 1 + tabs.length) % tabs.length], true); }
      else if (event.key === 'Home') { event.preventDefault(); activate(tabs[0], true); }
      else if (event.key === 'End') { event.preventDefault(); activate(tabs[tabs.length - 1], true); }
    };
  }
}

/* Theme switcher (persisted locally: system -> light -> dark) */
const THEME_KEY = 'midi2-bridge-theme';
const THEME_MODES = ['system', 'light', 'dark'];
const THEME_LABELS = { system: 'Auto', light: 'Light', dark: 'Dark' };
const THEME_ICONS = { system: 'contrast', light: 'sun', dark: 'moon' };

function applyTheme(mode) {
  const valid = THEME_MODES.includes(mode) ? mode : 'system';
  if (valid === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', valid);
  const btn = find('theme-toggle');
  if (btn) {
    const label = find('theme-label');
    if (label) label.textContent = THEME_LABELS[valid];
    const oldIcon = find('theme-icon');
    const newIcon = makeIcon(THEME_ICONS[valid]);
    newIcon.id = 'theme-icon';
    if (oldIcon) oldIcon.replaceWith(newIcon);
    btn.setAttribute('aria-label', `Theme: ${THEME_LABELS[valid]}. Activate to switch theme.`);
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

  for (const [label, action, kind, iconName] of buttons) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = kind ? `${kind} compact` : 'compact';
    if (iconName) button.append(makeIcon(iconName));
    const span = document.createElement('span');
    span.textContent = label;
    button.append(span);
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
    const { capabilities, inputs, outputs, mock, server, connections, settings, updates, instrument, packaged, extensionFolder, launcherError } = await window.bridge.status();
    renderConnections(connections, server);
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
      request.peer ? [tag(request.peer)] : [],
      ['Allow', () => window.bridge.approve(request.id), 'primary', 'check'],
      ['Deny', () => window.bridge.deny(request.id), '', 'x']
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
      [tag(item.connections ? count(item.connections, 'connection') : 'Not connected', item.connections ? 'pill live' : 'pill')],
      ['Remove', () => window.bridge.revoke(item.origin), '', 'trash']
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

    const updateBtn = find('update');
    updateBtn.hidden = !updates.action;
    if (updates.action) {
      updateBtn.replaceChildren(makeIcon('download'), Object.assign(document.createElement('span'), { textContent: updates.action }));
      updateBtn.className = ['ready', 'available'].includes(updates.state) ? 'primary compact' : 'compact';
    }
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

let selectedNetwork;
function renderConnections(cards, server) {
  find('connection-hint').textContent = !server.listening ? 'Start the bridge to show connection addresses.'
    : !server.networkSharing ? 'Local access only. Enable sharing above to show network addresses and QR codes for other computers.'
    : !cards.length ? 'No network address found. Connect this computer to Wi-Fi or Ethernet.'
    : `${count(server.connected, 'browser')} connected · Scan a QR code or open a setup address on another computer. If unreachable, allow port ${server.port} through the host firewall on your trusted network.`;
  const key = JSON.stringify(cards);
  if (rendered.get('connections') === key) return;
  rendered.set('connections', key);
  if (!cards.some(card => card.host === selectedNetwork)) selectedNetwork = cards[0]?.host;
  const sections = cards.map(card => {
    const section = document.createElement('div'); section.className = 'connection-card';
    section.hidden = card.host !== selectedNetwork;
    const image = document.createElement('img'); image.src = card.qr; image.width = image.height = 160;
    image.alt = `QR code: open setup at ${card.web}`;
    const title = document.createElement('strong'); title.textContent = card.host === '127.0.0.1' ? 'This computer' : card.host;
    const web = document.createElement('code'); web.textContent = card.web;
    const ws = document.createElement('code'); ws.textContent = card.websocket;
    const buttons = [['Copy setup address', card.web], ['Copy bridge address', card.websocket]].map(([label, address]) => {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'compact'; button.textContent = label;
      button.onclick = () => attempt(async () => { await window.bridge.copyConnectionAddress(address); button.textContent = 'Copied'; });
      return button;
    });
    section.append(image, title, web, ws, ...buttons); return section;
  });
  const controls = [];
  if (cards.length > 1) {
    const label = document.createElement('label'); label.className = 'field';
    label.append('Network address');
    const select = document.createElement('select');
    select.append(...cards.map(card => new Option(card.host, card.host)));
    select.value = selectedNetwork;
    select.onchange = () => { selectedNetwork = select.value; sections.forEach((section, index) => { section.hidden = cards[index].host !== selectedNetwork; }); };
    label.append(select); controls.push(label);
  }
  find('connections').replaceChildren(...controls, ...sections);
}

const rendered = new Map();
let wasUnpaired, instrumentPlaying = false, catalogReady = false;

function fillSelect(id, values, format = labelize) {
  const select = find(id);
  select.replaceChildren(...values.map(v => new Option(format(String(v)), String(v))));
}

function renderInstrument(inst) {
  const section = find('instrument');
  const testTab = find('tab-test');
  const liveDot = find('test-live-dot');
  if (!inst) {
    section.hidden = true;
    if (testTab) testTab.hidden = true;
    return;
  }
  section.hidden = false;
  if (testTab) testTab.hidden = false;
  if (liveDot) liveDot.hidden = !inst.playing;
  instrumentPlaying = inst.playing;
  watchOutput(inst.playing);
  find('inst-assist').checked = inst.assistiveText;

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
  const label = find('inst-toggle-label');
  if (label) label.textContent = inst.playing ? 'Stop' : 'Play';
  const oldIcon = find('inst-toggle-icon');
  const newIcon = makeIcon(inst.playing ? 'stop' : 'play', true);
  newIcon.id = 'inst-toggle-icon';
  if (oldIcon) oldIcon.replaceWith(newIcon);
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

// Only voices installed on this computer are used, so nothing is sent online.
function offlineVoice() {
  const voices = speechSynthesis.getVoices().filter(voice => voice.localService);
  const language = navigator.language.split('-')[0];
  return voices.find(voice => voice.default && voice.lang.startsWith(language))
    ?? voices.find(voice => voice.lang.startsWith(language)) ?? voices[0];
}
speechSynthesis.getVoices(); // the list loads in the background

function readAssistiveText({ text }) {
  find('assist-last').textContent = text;
  if (!find('inst-speak').checked) return;
  const voice = offlineVoice();
  if (!voice) { find('problem').textContent = 'No offline voice is installed on this computer'; return; }
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  // The newest text replaces anything still being spoken.
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}
window.bridge.onAssistiveText(readAssistiveText);

// Polls only while the instrument plays and its tab is open.
let monitorTimer = null;
function watchOutput(playing) {
  find('monitor').hidden = !playing;
  if (!playing) { clearInterval(monitorTimer); monitorTimer = null; return; }
  monitorTimer ||= setInterval(drawOutput, 250);
}

async function drawOutput() {
  if (find('panel-test').hidden) return;
  const shot = await window.bridge.instrumentMonitor();
  const number = value => value.toLocaleString();
  find('monitor-rate').textContent = number(shot.perSecond);
  find('monitor-total').textContent = number(shot.total);
  find('monitor-voices').textContent = shot.sounding.length;
  find('monitor-sounding').textContent = shot.sounding.join('  ') || '—';
  for (const name of shot.categories) find(`monitor-${name}`).textContent = number(shot.totals[name]);

  const sums = shot.history.map(bucket => bucket.reduce((a, b) => a + b, 0));
  const peak = Math.max(10, ...sums);
  find('monitor-peak').textContent = `peak ${number(Math.max(...sums))}`;
  const chart = find('monitor-chart');
  const width = 300 / shot.history.length, bars = [];
  shot.history.forEach((bucket, i) => {
    let y = 80;
    bucket.forEach((value, series) => {
      if (!value) return;
      const height = value / peak * 80;
      y -= height;
      const bar = document.createElementNS(SVG_NS, 'rect');
      for (const [key, v] of Object.entries({ x: i * width, y, width: width - 1, height, class: `series-${shot.categories[series]}` })) bar.setAttribute(key, v);
      bars.push(bar);
    });
  });
  chart.replaceChildren(...bars);
  find('monitor-log').textContent = shot.recent.map(n => `${n.name.padEnd(4)} ch ${String(n.channel).padStart(2)}  vel ${String(n.velocity).padStart(5)}  [${n.words}]`).join('\n');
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
find('copy').onclick = () => attempt(async () => {
  await window.bridge.copyExtensionsAddress();
  const label = find('copy').querySelector('span');
  if (label) label.textContent = 'Copied address';
});
find('update').onclick = () => attempt(() => window.bridge.update());
find('inst-toggle').onclick = () => attempt(() => instrumentPlaying ? window.bridge.instrumentStop() : window.bridge.instrumentStart());
find('say-form').onsubmit = event => {
  event.preventDefault();
  find('say-result').textContent = '';
  attempt(async () => {
    const sent = await window.bridge.instrumentSay({ text: find('say-text').value, kind: 'lyric' });
    find('say-result').textContent = sent.receivers ? `Sent “${sent.text}”` : `Sent “${sent.text}”, but no browser has this input open`;
    find('say-text').select();
  });
};
find('assist-form').onsubmit = event => {
  event.preventDefault();
  attempt(async () => {
    await window.bridge.instrumentSay({ text: find('assist-text').value, kind: 'assistive' });
    find('assist-text').select();
  });
};
find('inst-assist').onchange = e => attempt(() => window.bridge.instrumentConfig({ assistiveText: e.target.checked }));
const SPEAK_KEY = 'midi2-bridge-speak';
try { find('inst-speak').checked = localStorage.getItem(SPEAK_KEY) === 'true'; } catch {}
find('inst-speak').onchange = e => {
  if (!e.target.checked) speechSynthesis.cancel();
  try { localStorage.setItem(SPEAK_KEY, String(e.target.checked)); } catch {}
};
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

initTabs();
initTheme();
window.bridge.onChange(refresh);
refresh();
