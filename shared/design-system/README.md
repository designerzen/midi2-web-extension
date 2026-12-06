# MIDI 2 Bridge Design System

A lightweight, zero-dependency design system built for **WCAG 2.2 AAA** accessibility across all MIDI 2 Bridge surfaces:

- **Desktop app** (`desktop/index.html`) — loads `../shared/design-system/tokens.css` and `../shared/design-system/components.css`
- **Browser extension popup** (`extension/popup.html`) — loads synced copies in `extension/design-system/` (Chrome MV3 requires assets inside the extension folder)
- **Test bench** (`demo/index.html`) — serves `/tokens.css` and `/components.css` directly from `shared/design-system/`

## Accessibility Guarantees (WCAG 2.2 AAA)

- **Contrast (SC 1.4.6 AAA)**: Every text/surface pair in both Dark and Light themes achieves **>= 7.0:1** contrast (verified automatically by `tests/design-system.test.cjs`). Non-text UI borders and focus indicators achieve **>= 3.0:1**.
- **Target Size (SC 2.5.5 AAA)**: Interactive controls default to `44px` minimum height (`--target-min`), with `38px` (`--target-compact`) reserved only for dense inline actions.
- **Focus Appearance (SC 2.4.13 AAA)**: Every focusable control displays a `3px` high-contrast focus ring with `2px` offset (`:focus-visible`).
- **Non-Color Status (SC 1.4.1)**: Status dots are always paired with clear text labels and live regions (`role="status"`, `role="alert"`).
- **User Preferences**:
  - Automatic light/dark theme via `prefers-color-scheme`, plus manual theme switching (`data-theme="dark" | "light"`).
  - Enhanced borders and contrast via `prefers-contrast: more`.
  - Motion disabled via `prefers-reduced-motion: reduce`.
  - Windows High Contrast Mode support via `forced-colors: active`.

## Files

- `tokens.json` — Canonical W3C-style design tokens (color, typography, spacing, radii, target sizes, motion).
- `tokens.css` — CSS custom properties implementing light, dark, high-contrast, and reduced-motion modes.
- `components.css` — Accessible UI primitives (`.card`, `.btn`, `.pill`, `.toggle-row`, `role="switch"`, `.chip`, `.disclosure`, `.item-list`, `.banner`, `.skip-link`, `.sr-only`).

## Syncing to the Extension

After editing `tokens.css` or `components.css`, run:

```sh
node scripts/sync-design-system.cjs
```
