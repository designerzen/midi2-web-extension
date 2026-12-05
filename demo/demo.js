import { connectMIDI2, isMIDI2Available } from '/midi2.js';
const find = id => document.querySelector('#' + id);
let midi = null;
function append(text) { find('log').textContent = (text + '\n' + find('log').textContent).split('\n').slice(0, 120).join('\n'); }
function describe(event) {
  const details = ['group', 'channel', 'note', 'index', 'program', 'velocity16', 'value32', 'flexKind', 'bpm', 'chord', 'text'].filter(key => event[key] !== undefined).map(key => `${key} ${event[key]}`);
  return `${event.type.padEnd(18)} ${details.join(', ')}  [${event.words.map(word => word.toString(16).padStart(8, '0')).join(' ')}]`;
}
function render() {
  const select = find('output'), previous = select.value, outputs = midi?.outputs ?? [];
  select.replaceChildren(...outputs.map(port => new Option(port.name, port.id)));
  if (outputs.some(port => port.id === previous)) select.value = previous;
  for (const id of ['note', 'cc', 'bend']) find(id).disabled = !outputs.length;
  find('disconnect').disabled = !midi; find('connect').disabled = !!midi;
  if (midi) find('status').textContent = midi.connected ? `Connected · ${midi.capabilities?.backend ?? 'MIDI bridge'}` : 'Waiting for the desktop app…';
}
find('connect').onclick = async () => {
  find('connect').disabled = true;
  try {
    if (!isMIDI2Available()) throw new Error('Enable this site in the extension popup, then reload.');
    midi = await connectMIDI2();
    midi.on('message', event => append(describe(event)));
    for (const type of ['connect', 'disconnect', 'devicechange']) midi.on(type, render);
    midi.on('error', ({ error }) => { append('ERROR: ' + error.message); if (!midi.connected) find('status').textContent = error.message; });
    render();
  } catch (error) { midi = null; render(); find('status').textContent = error.message; }
};
find('disconnect').onclick = async () => {
  const closing = midi; midi = null; render(); find('status').textContent = 'Disconnected';
  await closing?.close().catch(error => append(error.message));
};
async function play(action) {
  const output = midi?.output(find('output').value);
  if (output) await action(output).catch(error => append('ERROR: ' + error.message));
}
find('note').onclick = () => play(async output => { await output.noteOn(60, { velocity16: 0xabcd }); await output.noteOff(60, { time: performance.now() + 250 }); });
find('cc').onclick = () => play(output => output.controlChange(74, 0, { value32: 0x12345678 }));
find('bend').onclick = () => play(output => output.perNotePitchBend(60, 0.25));
find('clear').onclick = () => { find('log').textContent = ''; };
render();
