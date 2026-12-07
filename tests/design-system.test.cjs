'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const tokens = JSON.parse(fs.readFileSync(path.join(root, 'shared/design-system/tokens.json'), 'utf8'));

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  assert.equal(clean.length, 6, `Expected 6-digit hex color, got ${hex}`);
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255
  ];
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map(c => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

for (const mode of ['dark', 'light']) {
  test(`WCAG 2.2 AAA text contrast (>= 7:1) in ${mode} theme`, () => {
    const c = tokens.color[mode];
    const textPairs = [
      ['text.primary on bg.canvas', c.text.primary, c.bg.canvas],
      ['text.primary on bg.surface', c.text.primary, c.bg.surface],
      ['text.primary on bg.surfaceRaised', c.text.primary, c.bg.surfaceRaised],
      ['text.primary on bg.surfaceHover', c.text.primary, c.bg.surfaceHover],
      ['text.primary on bg.input', c.text.primary, c.bg.input],
      ['text.secondary on bg.canvas', c.text.secondary, c.bg.canvas],
      ['text.secondary on bg.surface', c.text.secondary, c.bg.surface],
      ['text.secondary on bg.surfaceRaised', c.text.secondary, c.bg.surfaceRaised],
      ['text.muted on bg.canvas', c.text.muted, c.bg.canvas],
      ['text.muted on bg.surface', c.text.muted, c.bg.surface],
      ['text.muted on bg.surfaceRaised', c.text.muted, c.bg.surfaceRaised],
      ['text.onAccent on accent.default', c.text.onAccent, c.accent.default],
      ['text.onAccent on accent.hover', c.text.onAccent, c.accent.hover],
      ['accent.subtleText on accent.subtleBg', c.accent.subtleText, c.accent.subtleBg],
      ['status.successText on status.successBg', c.status.successText, c.status.successBg],
      ['status.warningText on status.warningBg', c.status.warningText, c.status.warningBg],
      ['status.dangerText on status.dangerBg', c.status.dangerText, c.status.dangerBg],
      ['status.neutralText on status.neutralBg', c.status.neutralText, c.status.neutralBg]
    ];

    for (const [label, fg, bg] of textPairs) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(ratio >= 7.0, `${mode}: ${label} (${fg} on ${bg}) contrast is ${ratio.toFixed(2)}:1, expected >= 7.0:1`);
    }
  });

  test(`WCAG 2.2 non-text UI contrast (>= 3:1) in ${mode} theme`, () => {
    const c = tokens.color[mode];
    const uiPairs = [
      ['border.strong on bg.surface', c.border.strong, c.bg.surface],
      ['focus.ring on bg.canvas', c.focus.ring, c.bg.canvas],
      ['focus.ring on bg.surface', c.focus.ring, c.bg.surface],
      ['accent.default on bg.surface', c.accent.default, c.bg.surface],
      ['status.success on bg.surface', c.status.success, c.bg.surface],
      ['status.warning on bg.surface', c.status.warning, c.bg.surface],
      ['status.danger on bg.surface', c.status.danger, c.bg.surface]
    ];

    for (const [label, fg, bg] of uiPairs) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(ratio >= 3.0, `${mode}: ${label} (${fg} on ${bg}) contrast is ${ratio.toFixed(2)}:1, expected >= 3.0:1`);
    }
  });
}

test('extension design-system stylesheets stay in sync with shared/design-system', () => {
  for (const file of ['tokens.css', 'components.css']) {
    const shared = fs.readFileSync(path.join(root, 'shared/design-system', file), 'utf8');
    const synced = fs.readFileSync(path.join(root, 'extension/design-system', file), 'utf8');
    assert.equal(synced, shared, `extension/design-system/${file} is out of sync; run node scripts/sync-design-system.cjs`);
  }
});

test('all three GUI surfaces wire design system tokens and required accessibility landmarks', () => {
  const desktop = fs.readFileSync(path.join(root, 'desktop/index.html'), 'utf8');
  assert.match(desktop, /lang="en"/);
  assert.match(desktop, /tokens\.css/);
  assert.match(desktop, /components\.css/);
  assert.match(desktop, /class="skip-link"/);
  assert.match(desktop, /role="tablist"/);
  assert.match(desktop, /role="tab"/);
  assert.match(desktop, /role="tabpanel"/);
  assert.match(desktop, /role="status"/);
  assert.match(desktop, /role="alert"/);
  assert.match(desktop, /role="switch"/);

  const popup = fs.readFileSync(path.join(root, 'extension/popup.html'), 'utf8');
  assert.match(popup, /lang="en"/);
  assert.match(popup, /design-system\/tokens\.css/);
  assert.match(popup, /design-system\/components\.css/);
  assert.match(popup, /role="status"/);
  assert.match(popup, /role="alert"/);
  assert.match(popup, /role="switch"/);

  const demo = fs.readFileSync(path.join(root, 'demo/index.html'), 'utf8');
  assert.match(demo, /lang="en"/);
  assert.match(demo, /\/tokens\.css/);
  assert.match(demo, /\/components\.css/);
  assert.match(demo, /class="skip-link"/);
  assert.match(demo, /role="status"/);
  assert.match(demo, /role="log"/);
});
