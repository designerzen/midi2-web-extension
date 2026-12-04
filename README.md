# MIDI 2 Bridge

Native MIDI 2.0 for websites, in three parts:

| Part | Folder | What it does |
| --- | --- | --- |
| Desktop app | `desktop/`, `host/`, `native/` | Electron tray app. Owns the native MIDI ports (adapted from Harmoneasy) and serves them over a WebSocket on `127.0.0.1`. |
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

## Develop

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

- The server listens only on `127.0.0.1`.
- Any web page can attempt a loopback WebSocket, so the app rejects every connection whose browser-set `Origin` is not a `chrome-extension://` origin, and any unexpected `Host` header.
- A new extension must be approved in the app. It then receives a random token; the app stores only its hash. Revoke it from the app at any time.
- The extension decides which websites may use MIDI, which devices they see and whether they may use System Exclusive. It takes the website's origin from browser metadata, never from page claims.
- The connection is not encrypted. It never leaves the machine, but software running as you with the ability to read loopback traffic or your browser profile is outside this model.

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

## Native source provenance

`native/midi2-native.cc`, `native/windows-midi-services.h`, and `native/ump-packet.h` were adapted from the user's sibling `harmoneasy/app/harmoneasy/electron/native` directory. `host/composer/` vendors the built ESM library from the sibling `audiobus-input-composer` repository (`https://github.com/designerzen/audiobus-input-composer`). No sibling project was modified. PhotoSYNTH's Windows and CoreMIDI backends informed the investigation; PhotoSYNTH code was not copied. Confirm the native source's redistribution rights before publishing this repository or distributing it independently; no new license is asserted here.

Reference documentation: [WebSockets in extension service workers](https://developer.chrome.com/docs/extensions/how-to/web-platform/websockets), [main-world content scripts](https://developer.chrome.com/docs/extensions/reference/manifest/content-scripts), [Web MIDI](https://webaudio.github.io/web-midi-api/), [Windows MIDI Services](https://microsoft.github.io/MIDI/).
