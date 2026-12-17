# MIDI 2 Bridge

Native MIDI 2.0 for websites, in three parts:

| Part | Folder | What it does |
| --- | --- | --- |
| Desktop app | `desktop/`, `host/`, `native/` | Electron tray app. Owns the native MIDI ports (adapted from Harmoneasy) and serves them over a local or opt-in LAN WebSocket. |
| Browser extension | `extension/` | Chrome / Edge Manifest V3 extension. Connects to the app and patches `navigator` on websites you approve. |
| Website library | `lib/` | `midi2-bridge-client`, a dependency-free ES module that turns the extension's events into typed MIDI 2.0 messages. See [lib/README.md](lib/README.md). |

```
MIDI devices <-> desktop app <-- WebSocket --> extension <-> navigator.requestMIDI2Access() <-> midi2-bridge-client <-> your page
                      ^                             |
                      +---- starts it if closed ----+  (Native Messaging launcher)
```

All MIDI travels over the WebSocket. Chrome Native Messaging is used only to start the app, because a WebSocket cannot launch a program.

## Download

Builds for Windows, macOS and Linux, the extension and the library are on the [releases page](https://github.com/designerzen/midi2-web-extension/releases).

To publish a release, set the same `version` in `package.json`, `extension/manifest.json` and `lib/package.json`, commit, then push a matching tag (for example `git tag v0.3.0 && git push origin v0.3.0`). GitHub Actions builds, tests and attaches the files. Pushes and pull requests run the same builds without publishing.

## Updates

The desktop app checks GitHub releases shortly after it starts and every six hours. Turn this off under **Updates** in the app; the button there still checks on demand.

| Installed from | What happens |
| --- | --- |
| Windows installer (`.exe`), Linux AppImage | Downloads in the background, then installs when you quit, or immediately with **Restart to update** |
| macOS, Windows `.zip`, Linux `.tar.gz` | Notifies you and opens the download page |

macOS only lets signed apps replace themselves, and these builds are unsigned. On Windows, `pnpm test:update` installs a real build in a temporary folder and checks that it upgrades itself; it skips machines where the app is already installed. Downloads are checked against the hash in the release's `latest.yml`, but without code signing the update is only as trustworthy as the GitHub account that publishes it. A release needs `latest.yml`, `latest-linux.yml` and the `.blockmap` file attached, which the workflow does. Versions before 0.3.0 have no updater.

## Run the Windows build

1. Run `pnpm package`, then open `release/win-unpacked/MIDI 2 Bridge.exe`.
2. Open `chrome://extensions` or `edge://extensions`, enable Developer mode, choose **Load unpacked**, and select the `extension` directory (a packaged copy is in `release/win-unpacked/resources/extension`).
3. Open the extension popup and click **Connect**. Check that the app shows the same six-digit code, then click **Allow** there. This is needed once per browser profile.
4. Visit an HTTPS or localhost website, open the popup, choose **Enable MIDI on this site**, then **Reload page**. Approve System Exclusive only when required.

Run the app once yourself: it then registers a small launcher for the current user (Chrome, Edge and Chromium), so the extension can start it hidden in the tray when an approved website needs MIDI. If you quit the app from the tray, websites will not reopen it until you use the popup button, start the app, or restart the browser. Untick **Let the browser extension start this app** to remove the registration; do this before deleting the app. The extension has a fixed ID, so no ID needs copying.

The app must be running while websites use MIDI. Minimising or closing its window sends it to the system tray; quit it from the tray icon. Settings cover minimise-to-tray, starting in the tray (or pass `--hidden`), launching at sign-in (packaged app only) and the WebSocket port (default 38620; set the same value in the extension popup).

The app is an unsigned development build.

## Connect multiple computers

On the host computer, open the **Bridge** tab and enable **Share MIDI on this network**. The app shows a QR code, a web setup address and a WebSocket bridge address for each IPv4 network interface. Copy the setup address to another computer or scan the QR code to open the instructions. QR codes contain the setup address only, never a pairing token.

1. Install the browser extension in Chrome or Edge on each receiving computer. Only the host needs the desktop app.
2. Open the setup address, then open the extension popup. Expand **Bridge connection**, choose **Use this bridge**, then **Save & connect**. Alternatively paste the host’s `ws://192.168.x.x:38620` address directly.
3. Check the pairing code and click **Allow** in the host app for each browser.
4. Open your MIDI website over HTTPS, enable MIDI in the extension, reload, and choose the bridge’s MIDI input.

Every subscribed receiver gets the same input messages, including the built-in test instrument and any MIDI clock sent by the source. Up to 128 browser connections and 128 saved browser pairings per extension ID are supported. Receiving applications decide how to follow MIDI clock or transport; this does not distribute audio or guarantee synchronised playback. Paired receivers can also send to the host’s MIDI outputs, subject to their site permissions.

Use the address for the network shared by your computers. If a receiver cannot connect, allow inbound TCP on the bridge port (default **38620**) through the host firewall on your trusted network, check Wi-Fi client isolation, and keep the host running. Addresses may change when the host reconnects to the network. Switching a receiver to another bridge requires pairing again. **Use this computer** returns the extension to the default local bridge. Turning sharing off disconnects receivers and restores local-only access.

## Develop

### Timing and transport experiments

WebSocket remains the normal desktop transport. MIDI output commands are pipelined in order rather than waiting for an acknowledgement after each packet. Large SysEx messages use bounded batches and retain message ordering. Permissions, scheduling, cancellation and note cleanup still apply.

Every receiver of a MIDI input gets the same host capture timestamp. Page clocks are calibrated on connection and refreshed every ten seconds. In the extension’s **Site options**, **Input timing buffer (ms)** adds an optional 0–100 ms receive buffer (default 0). Save and reload the site after changing it. This trades latency for smoother arrival timing; it cannot guarantee synchronised audio or recover events that arrive after their deadline. Closing an input or losing the bridge cancels its buffered messages.

Sites can override that buffer with `navigator.requestMIDI2Access({ receiveBufferMs: 10 })` or `connectMIDI2({ receiveBufferMs: 10 })`. `access.timing` / `midi.timing` report the latest clock round trip, estimated clock offset, received message count, late arrival count (more than 1 ms past the capture time plus buffer), and maximum arrival lateness. These are JavaScript timing estimates, not hardware latency measurements. Raw UMP events and library messages expose `playbackTime` alongside the original `receivedTime` for apps that schedule playback.

To compare transports in development:

```sh
pnpm benchmark:transport       # isolated Chromium fixtures; saves reports/transport-benchmark.json
pnpm transport:lab             # mock host, local-only port 38621
pnpm transport:lab --lan       # explicitly expose the mock lab on your trusted LAN
```

Load the current extension, choose **Bridge connection → Open transport lab**, and connect to the address printed by the lab host. Approve its six-digit code in the host terminal. Measure WebSocket, choose **Try WebRTC**, and measure again. Download the JSON results for each Ethernet/Wi-Fi setup. The lab uses a development-only `werift` peer; it shares the bridge’s pairing, MIDI session and permission checks. MIDI uses a reliable ordered data channel. An additional unordered channel with a 5 ms packet lifetime echoes numbered diagnostic probes only; that lifetime limits retransmission effort, not end-to-end delay. The prototype uses packet lifetime because werift 0.29.3 treats `maxRetransmits: 0` as unset in its send-side abandonment check. Local ICE candidates are used with no external STUN or TURN service. Failed negotiation retains WebSocket; an active transport failure ends the session, so reconnect with WebSocket rather than replaying potentially delivered notes.

The automated benchmark compares serial acknowledgements with pipelining in a Node VM using the real worker source, a real paired WebSocket, stub browser messaging/storage and an injected 15 ms send-reply delay. It then measures local Chromium-to-Node WebSocket and WebRTC round-trip distributions, jitter and missing responses over repeated trials. A separate WebRTC impairment test uses a seeded random generator to drop approximately 10% of outbound encrypted host ICE application datagrams in-process after negotiation; it does not simulate TCP loss. The “late over 10 ms” statistic is an RTT threshold, not a one-way playback deadline. Single-machine results do not establish an Ethernet/Wi-Fi advantage or include native hardware timing. The desktop app does not load or ship the experimental WebRTC dependency.

Use Node.js 22.2 or newer and pnpm. Native compilation requires Visual Studio C++ build tools and Python on Windows, Xcode command-line tools on macOS, or C++ tools and ALSA development headers on Linux.

```sh
pnpm install
pnpm start          # tray app with real devices
pnpm start:mock     # tray app with a software loopback device
pnpm test
pnpm check
pnpm test:desktop   # tray, window and pairing in real Electron
pnpm test:browser   # real extension in Playwright Chromium against a mock bridge
pnpm package
pnpm test:package   # Windows: the packaged app serves real native MIDI
```

`pnpm install` builds the Node-API addon. To rebuild it separately, run `pnpm build:native`. `pnpm icons` regenerates the app and tray icons. `pnpm test:browser` needs Playwright Chromium (`pnpm exec playwright install chromium`); it uses a temporary profile and port. On Windows it also registers a temporary launcher to check that the extension can start the app, removes it afterwards, and skips that step if a launcher is already registered. The fixture pregrants localhost host permission, so Chrome's own optional-permission dialog is not automated.

## Try without hardware

```sh
pnpm start:mock
pnpm demo
```

Open `http://127.0.0.1:8787`, pair and enable it in the extension, reload, and choose **Connect**. The output loops back into the input without sending anything to hardware.

The desktop app also includes a built-in **Mock MIDI 2.0 Instrument** (`AudioBus Composer (MIDI 2.0)`) powered by [audiobus-input-composer](https://github.com/designerzen/audiobus-input-composer). Pick a genre, mood, tempo, and energy (or click **Surprise me**) and press **Play** to stream live 64-bit MIDI 2.0 UMP music (16-bit velocity, Pitch 7.9 microtonal tunings, 32-bit expressive controllers and pressure) into any connected website. **MPE** (Lower Zone MCM + 8 member channels, drums on channel 10) is enabled by default and can be unchecked to switch live to standard MIDI 2.0 per-note expression.

## Use it on a website

```js
import { connectMIDI2 } from 'midi2-bridge-client';

const midi = await connectMIDI2();
midi.on('noteon', event => console.log(event.note, event.velocity16));
await midi.outputs[0]?.noteOn(60, { velocity: 0.8 });
```

The full library API is in [lib/README.md](lib/README.md).

## Security model

- The server listens on `127.0.0.1` by default. Explicitly enabling network sharing binds IPv4 `0.0.0.0`; use only on a trusted network and do not forward the port to the internet.
- The app rejects every WebSocket whose browser-set `Origin` is not a `chrome-extension://` origin, and any `Host` other than localhost or an enabled local IPv4 interface. An unauthenticated HTTP setup page on the same port contains instructions, with no MIDI access or pairing credentials.
- A new extension must be approved in the app. It then receives a random token; the app stores only its hash. Revoke it from the app at any time.
- The extension decides which websites may use MIDI, which devices they see and whether they may use System Exclusive. It takes the website's origin from browser metadata, never from page claims.
- The connection is not encrypted. In network sharing mode MIDI and pairing credentials travel over the LAN; software or network peers able to read that traffic are outside this model. Pairing gates access but does not authenticate or encrypt the network transport.

## Extension API

The library is optional: the patched methods can be used directly.

Existing Web MIDI websites use `navigator.requestMIDIAccess()`. On approved sites the extension returns bridged ports, with implicit input open, input/output maps, state-change events, MIDI byte validation, SysEx7 packetization, output scheduling and queue clearing. It replaces the browser's device list to prevent duplicate devices. `navigator.requestNativeMIDIAccess()` preserves access to the original browser implementation when one exists.

For full-resolution messages:

```js
const midi = await navigator.requestMIDI2Access({ sysex: false });
const input = midi.inputs.values().next().value;
input.onumpmessage = event => {
  console.log(event.data); // Uint32Array in protocol word order
  console.log(event.receivedTime); // approximate page performance timeline
};
const output = midi.outputs.values().next().value;
await output.sendUMP([0x40b04a00, 0x12345678]);
await output.sendUMP([0x40903c00, 0xabcd0000]);
await output.sendUMP([0x40803c00, 0], performance.now() + 250);
await midi.close(); // releases this access's ports and scheduled messages
```

`sendUMP` returns a Promise. The standard-shaped `send(bytes, timestamp)` returns immediately and reports asynchronous transport failures through the access object's `error` event. `clear()` cancels this access's queued sends for that output. Losing the desktop app or changing permissions marks ports disconnected, fires `error` and ends that access object; request a new one (the library does this automatically) or reload. Failures are `NetworkError` when the app is unreachable and `NotAllowedError` when the site or extension is not approved.

## Boundaries and status

- Windows: reuses Harmoneasy's Windows MIDI Services transport and explicit WinMM fallback. It compiles and discovers endpoints on the development machine. The Windows backend still targets Harmoneasy's rc-4 transport COM ABI; it is experimental and must migrate to the current public `Windows.Devices.Midi2` SDK before broad production distribution. There is no bundled Microsoft preview SDK binary.
- macOS: the copied backend uses CoreMIDI UMP APIs (macOS 11+). It is source-complete but untested here.
- Linux: the copied backend uses ALSA MIDI 1.0, not ALSA UMP. Full native MIDI 2.0 on Linux remains future work. Capabilities report this fallback explicitly.
- Web MIDI compatibility represents **group 0** and reduces supported MIDI 2.0 messages to MIDI 1.0. Per-note controllers, SysEx8 and nonzero groups remain available through the raw API, rather than being misrepresented as ordinary MIDI byte messages. Legacy WinMM/ALSA transports do not support the native SysEx7/8 path.
- This is a practical Web MIDI shim, not a complete browser implementation. Native WebIDL brand checks, worker contexts, cross-origin iframes, browser permission-query state, built-in browser pages and trusted/user-activation events are not emulated. It patches top-level HTTPS and localhost documents after extension approval and a reload. Websites with no MIDI integration need their own mappings or adapters.
- Site access can cover all devices or a specific device selection from the popup. Permissions Policy is checked when exposed by the browser. The service worker derives origins from browser sender metadata, never from page claims; System Exclusive is checked again in the desktop app.
- Scheduling uses a bounded desktop-app JavaScript timer queue, not OS hardware scheduling. Three clock round trips calibrate page/app time. Incoming timestamps reflect app callback arrival, not the original hardware capture time; `nativeTimestamp` is diagnostic only. Real-time audio guarantees and measured latency claims are not made.
- Ports are reference-counted across every tab and paired browser. Closing a client cancels its pending output and releases tracked notes and sustain where another client does not own the same state.
- Hot-plug discovery polls every second. Hardware MIDI 2.0 round-trip performance, browser-store distribution and signed installers have not been validated.

Automated tests cover the WebSocket server and pairing, the real service worker against that server, malformed UMP, raw precision, MIDI byte conversion, SysEx permissions, shared ownership, scheduling and cancellation, hot-unplug, note and sustain cleanup, device allowlists, the page API and the library. The Electron smoke covers the tray, window and pairing UI; the Chromium acceptance test covers real extension injection, loopback, reconnection and revocation; the package smoke checks that the packaged app opens the native backend. Hardware MIDI 2.0 loopback remains unverified.

## Device identification

The desktop Bridge tab looks up devices already present at startup and checks for newly connected ports every two seconds. Expand a device row for its matched profile, abilities, setup notes, manuals and native port details. New connections receive a temporary **New** badge and a screen-reader announcement.

Choose **Look up profile** (or **Change profile**) to search the bundled [midi-devices catalogue](https://github.com/designerzen/midi-devices). Lookup runs offline and does not open MIDI inputs or send probe messages. Manual choices are stored in `device-profiles.json` in the app's user-data folder when a unique stable port ID is available; otherwise they last for that connection. **Use automatic match** clears an override. A selected profile supplies reference information; it does not change routing or send configuration to hardware. Generic interfaces and DIN-connected instruments may need manual selection.

This project is licensed under **AGPL-3.0-only** (see `LICENSE`).

The catalogue is pinned to source commit `8158121e3f01b2d6f1fabbc6fa8684c2a9dd4408` as a production dependency, including its matching code and 252 profiles. Its code, data and artwork are also **AGPL-3.0-only**, the same licence as this project. No sibling repository is required at runtime or modified by this integration.

## Native source provenance

`native/midi2-native.cc`, `native/windows-midi-services.h`, and `native/ump-packet.h` were adapted from the user's sibling `harmoneasy/app/harmoneasy/electron/native` directory. `host/composer/` vendors the built ESM library from the sibling `audiobus-input-composer` repository (`https://github.com/designerzen/audiobus-input-composer`). No sibling project was modified. PhotoSYNTH's Windows and CoreMIDI backends informed the investigation; PhotoSYNTH code was not copied. Confirm the native source's redistribution rights before publishing this repository or distributing it independently; no new license is asserted here.

Reference documentation: [WebSockets in extension service workers](https://developer.chrome.com/docs/extensions/how-to/web-platform/websockets), [main-world content scripts](https://developer.chrome.com/docs/extensions/reference/manifest/content-scripts), [Web MIDI](https://webaudio.github.io/web-midi-api/), [Windows MIDI Services](https://microsoft.github.io/MIDI/).
