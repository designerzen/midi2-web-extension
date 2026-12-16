# midi2-bridge-client

Zero-dependency browser ES module for the MIDI 2.0 bridge extension. Serve `midi2.js` with your website and import it directly; no build step is required. The desktop bridge must be running, the extension paired, and your secure site enabled in the extension.

```js
import { connectMIDI2, isMIDI2Available } from './lib/midi2.js';

if (!isMIDI2Available()) throw new Error('Enable the MIDI 2.0 bridge extension');
const midi = await connectMIDI2({ sysex: true });
const unsubscribe = midi.on('noteon', event => {
  console.log(event.input.name, event.group, event.channel,
    event.note, event.velocity16, event.velocityNormalized);
});
midi.on('error', ({ error }) => console.error(error.message));
midi.on('disconnect', () => console.log('Desktop bridge disconnected'));
midi.on('connect', () => console.log('Desktop bridge connected again'));

const output = midi.outputs[0];
if (output) {
  await output.noteOn(60, { velocity: 0.8, channel: 0, group: 0 });
  await output.noteOff(60, { time: performance.now() + 250 });
  await output.controlChange(74, 0, { value32: 0x12345678 });
  await output.programChange(12, { bank: 257 });
  await output.perNoteController(60, 74, 0.75, { registered: false });
  await output.registeredController(1, -2, { relative: true });
  await output.sysex([0x7d, 1, 2, 3]); // payload only, no F0/F7
}

// When your page no longer needs MIDI:
unsubscribe();
await midi.close();
```

## Connection and device lifetime

`connectMIDI2({ sysex=false, reconnect=true, autoOpenInputs=true, navigator,
reconnectDelay=250, maxReconnectDelay=10000, maxSysexBytes=65536 })` returns a client.
`navigator` can be injected for tests. Availability only checks whether the extension's method exists; it does not check pairing, permission, or desktop availability.

`receiveBufferMs` optionally overrides the extension’s per-site input timing buffer (0–100 ms; the site setting defaults to 0). It delays input delivery to the estimated capture time plus that buffer; it adds latency and does not guarantee audio synchronisation. Messages include `playbackTime` as well as `receivedTime`. `midi.timing` exposes the current clock round trip, estimated clock offset and late-arrival statistics. Clocks refresh every ten seconds; closing or disconnecting cancels pending buffered inputs. Late means arrival more than 1 ms after capture time plus buffer, not measured audio latency.

If the **initial** request fails with `NetworkError` and reconnect is enabled, the promise resolves with a disconnected client (`connected === false`, empty device lists) and retries in the background. Listen for `connect` and `error`. Successful initial connection happens before the promise resolves; check `connected` to observe it. Delays double up to the cap and reset on successful connection. There is no retry count limit. With `reconnect:false`, an initial network error rejects. `NotAllowedError` always surfaces and never retries automatically; show its message so the user can enable the site or pair the extension, then call `connectMIDI2` again. Other initial errors reject. Requests use the page API's own RPC timeout.

Errors on a live connection other than `NetworkError` (for example one rejected send) are only reported through `error`. A dropped access is discarded, its listeners removed, and a fresh access requested. Device wrappers belong to one access: re-read `inputs`, `outputs`, `input(idOrName)` or `output(idOrName)` after `connect` or `devicechange`. IDs take precedence over names. Input entries are native bridge ports; output entries are convenience wrappers with a `.port` property. `close()` is idempotent, cancels retries, removes listeners and closes the current access. An already pending navigator request cannot be cancelled; if it resolves after close, its access is immediately closed.

Inputs open automatically by default. With `autoOpenInputs:false`, call `await midi.input(id).open()` to enable receiving on that input; the library attaches when the port reports its open state. The underlying page API also opens inputs when a message listener is attached. Outputs open through the page API on first send.

## Messages and values

`on(type, fn)` returns an unsubscribe function; `off(type, fn)` also removes a listener. Callbacks run synchronously. Event types:

- `ump`: every raw packet, with `data`, `words`, `input`, `receivedTime`.
- `message`: every parsed message (including `unknown`); its `type` is the parsed message type.
- `noteon`, `noteoff`, `polypressure`, `controlchange`, `programchange`, `channelpressure`, `pitchbend`.
- `pernotepitchbend`, `pernotecontroller` (`registered` distinguishes registered/assignable).
- `registeredcontroller`, `assignablecontroller` (`relative`, signed `delta` for relative messages).
- `pernotemanagement` (`detach`, `reset`), `sysex`, `system`, `unknown`.
- `devicechange`, `connect`, `disconnect`, `error`.

Parsed messages preserve `words`, `input`, `receivedTime`, `group`, `channel` where applicable, and `protocol` (1 or 2 for channel voice; 1 for System/SysEx7; undefined for unsupported packet families). Groups and channels are **0–15**. Notes, programs and ordinary controller indexes are 0–127. Per-note controller indexes are 0–255. Registered/assignable channel controller indexes combine bank and index as `bank * 128 + controller` (0–16383).

Notes carry the original integer `velocity`, scaled `velocity16`, and `velocityNormalized`. Other value messages carry the original unsigned integer `value`, scaled `value32`, and `valueNormalized`. Relative controllers additionally expose signed `delta`; their normalized value is signed. Pitch normalization is -1 through 0 through +1 with an exact center. Other normalized values use the full unsigned range 0–1. Attributes remain integers. Program messages expose `program` and optional 14-bit `bank`. MIDI 1.0 type-2 zero-velocity note-on becomes `noteoff`; MIDI 2.0 type-4 zero-velocity note-on stays `noteon`. MIDI 1 RPN/NRPN CC sequences remain individual control changes; only MIDI 2 unified controllers produce registered/assignable events.

SysEx7 is assembled independently for each input and group, with a configurable payload byte limit. `sysex.data` excludes F0/F7. Partial packets produce `ump` events; a complete assembly produces one `message` and one `sysex` event. On completion, `words` contains the final packet and `receivedTime` is its time. Malformed or oversized assemblies emit `error`. SysEx8 and other unsupported packet families remain available as raw/unknown events. No MIDI-CI or protocol negotiation is performed.

## Outputs and pure functions

Output methods return the underlying send promise: `noteOn`, `noteOff`, `polyPressure`, `controlChange`, `programChange`, `channelPressure`, `pitchBend`, `perNotePitchBend`, `perNoteController`, `registeredController`, `assignableController`, `perNoteManagement`, `sysex`, `send`. `clear()` delegates to the port. `open()` and `close()` are also available. The convenience methods build MIDI 2.0 channel voice packets, regardless of a port's reported version; use `send()` to send other UMP packets.

Most value methods accept `(value, {value32, channel, group, time})`; `value32` overrides normalized `value` (pass 0 as the placeholder). Pitch values are -1..1. Notes accept `{velocity, velocity16, attributeType, attribute, channel, group, time}`; `velocity16` overrides normalized velocity. Default note-on velocity is 0.5 and note-off is 0. `programChange(program,{bank})` sets the bank-valid flag when a bank is supplied. Relative controller calls accept a signed integer value or `{relative:true,delta}`. All numbers are range checked. Time is an absolute `performance.now()` timestamp in milliseconds, or 0 for immediate delivery; the bridge validates scheduling limits.

Pure exports: `packets` provides the same builder methods, returning a two-word array (or an array of packets for `sysex`); `parseUMP(words,context?)` parses one packet without state (SysEx7 fragments include `part` 0/1/2/3); `validateUMP` validates packet lengths and unsigned words. `scaleValue(value,fromBits,toBits)` implements MIDI min-center-max upscaling and truncating downscaling. `toUint16`, `toUint32`, `normalize`, `toPitch32`, `normalizePitch` convert normalized values. Special registered controllers with zero-extension or enumerated-value semantics should be supplied as exact `value32` values.

Packet layouts and scaling follow [M2-104-UM](https://midi.org/universal-midi-packet-ump-and-midi-2-0-protocol-specification) and [M2-115-U](https://midi.org/midi-2-0-bit-scaling-and-resolution). TypeScript declarations are included in `midi2.d.ts`.

## Discovering devices

Port names are not a reliable way to tell what a device is. Ask the device itself, with the input and output of the same endpoint (ports given as objects, ids or names):

```js
const endpoint = await client.discoverEndpoint('Synth', 'Synth');
// { name, protocols, identity, functionBlocks: [{ block, name, direction, firstGroup, groups, ciVersion }] }
```

`discoverEndpoint` uses UMP Stream messages (`streamPackets`, parsed by `parseUMP` as `endpointinfo`, `functionblockinfo` and so on). Rejects with a timeout error if the device does not answer, which is normal for MIDI 1.0 devices.

MIDI-CI (initiator only) needs `connectMIDI2({ sysex: true })`:

```js
const devices = await client.discoverCI('Synth', 'Synth');       // devices.muid is your own MUID
const { enabled, disabled } = await client.inquireProfiles('Synth', 'Synth', { source: devices.muid, destination: devices[0].source });
await client.setProfile('Synth', 'Synth', { source: devices.muid, destination: devices[0].source, profile: disabled[0] });
```

Discovery announces SysEx ID `0x7C`, which the MIDI Association reserves for free, non-commercial products. Pass `identity` to `discoverCI` to announce your own. `ciMessages` and `parseCI` build and read the raw messages. Property Exchange and acting as a MIDI-CI responder are not implemented.
