// mobileCss.test.js — structural pins for the 2026-12-24 mobile work order
// item (responsive section of web/src/index.css). These parse the CSS text,
// NOT a rendered page: they pin the invariants a real mobile device must not
// regress (tap-target floor, iOS input-zoom floor, gesture opt-out, no
// horizontal scroll). Real-device QA is still required — see the responsive
// section header in index.css. Run: cd web && node --test test/*.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, '..', 'src', 'index.css'), 'utf8');

const markerIdx = css.indexOf('/* --- responsive / mobile');
assert.ok(markerIdx >= 0, 'responsive section marker must exist in index.css');
const mobile = css.slice(markerIdx);

test('responsive section defines 640px and 430px breakpoints', () => {
  assert.match(mobile, /@media \(max-width: 640px\) \{/);
  assert.match(mobile, /@media \(max-width: 430px\) \{/);
});

test('mobile inputs are >= 16px (iOS Safari focus auto-zoom floor)', () => {
  const m = mobile.match(/(^|\n)\s*input \{[^}]*font-size: (\d+)px/);
  assert.ok(m, 'mobile input rule must exist');
  assert.ok(Number(m[2]) >= 16, `input font-size must be >= 16px, got ${m[2]}px`);
});

test('mobile tap targets meet the 44px floor', () => {
  const b = mobile.match(/(^|\n)\s*button \{[^}]*min-height: (\d+)px/);
  assert.ok(b, 'mobile button rule must exist');
  assert.ok(Number(b[2]) >= 44, `button min-height must be >= 44px, got ${b[2]}px`);
  const x = mobile.match(/\.close-x \{[^}]*min-height: (\d+)px/);
  assert.ok(x, 'error-banner close button needs a mobile min-height');
  assert.ok(Number(x[1]) >= 44, `close-x min-height must be >= 44px, got ${x[1]}px`);
});

test('canvas layer opts out of browser gestures; page scroll guard exists', () => {
  assert.match(mobile, /\.scene-layer \{[^}]*touch-action: none/);
  assert.match(mobile, /html, body \{[^}]*overflow-x: hidden/);
});

test('narrow-screen stacks: lobby actions, vote buttons, nomination grid', () => {
  assert.match(mobile, /\.lobby-actions,\n\s*\.vote-buttons \{\n\s*flex-direction: column/);
  assert.match(mobile, /\.button-grid \{\n\s*grid-template-columns: 1fr/);
});