## What to download

| You want | File |
| --- | --- |
| Windows app | `MIDI-2-Bridge-*-win-x64.exe` (installer) or `.zip` |
| macOS app, Apple silicon | `MIDI-2-Bridge-*-mac-arm64.dmg` or `.zip` |
| macOS app, Intel | `MIDI-2-Bridge-*-mac-x64.dmg` or `.zip` |
| Linux app | `MIDI-2-Bridge-*-linux-x86_64.AppImage` or `-x64.tar.gz` |
| Chrome / Edge extension | `MIDI-2-Bridge-extension-*.zip`: unzip, then use **Load unpacked** in developer mode |
| Website library | `midi2-bridge-client-*.tgz` |

From version 0.3.0 the Windows installer and the Linux AppImage update themselves. The macOS app and the `.zip` and `.tar.gz` copies tell you when a new release is out. Versions before 0.3.0 need one manual upgrade.

0.3.0 also simplifies the window and extension popup, and fixes a window that stayed on "Starting" when the app was installed in a folder with characters such as `~` in its path.

These are unsigned development builds. Windows SmartScreen will warn (**More info**, then **Run anyway**). On macOS, allow the app under **System Settings > Privacy & Security**. On Linux, make the AppImage executable first.

The Windows build is the one tested against real devices. macOS has not been tried on real hardware, and Linux supports MIDI 1.0 only.
