// roleTag.test.js — regression cover for the teammate/Hitler role-reveal
// display fix (2026-12-24). The backend already includes `role` on a player
// entry ONLY when the rules reveal it to the recipient (own role always;
// fascist teammates + Hitler at all counts; the other fascist for Hitler in
// 5-6p games) and OMITS the key otherwise (gameLogic.serializeGameStateFor /
// roleKnownToRecipient) — the UI must render exactly what is present and
// NOTHING when the field is absent.
//
// Two layers, both zero-dependency (plain `node --test`):
//   1. BEHAVIORAL: rules.roleTag is plain ESM, imported and exercised
//      directly — including the defensive "role absent/null/unknown => null"
//      contract that keeps badges from rendering for unrevealed players.
//   2. SOURCE CONTRACT: the JSX components cannot be imported by plain node
//      (component testing would need new deps — same stance as
//      enactIndexMapping.test.js), so we pin that PhasePanels.jsx and
//      Lobby.jsx render players through RoleTag and that RoleTag itself
//      null-guards, so a revert to "no badge" or "badge without guard"
//      fails the suite. Brittle-by-design tripwire, stated honestly.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { roleTag } from '../src/rules.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, '..', rel), 'utf8');
const panels = read('src/components/PhasePanels.jsx');
const lobby = read('src/components/Lobby.jsx');
const css = read('src/index.css');

// ------------------------------------------------------- behavioral: roleTag

test('roleTag: no player / no role field => null (nothing renders)', () => {
  assert.equal(roleTag(null), null);
  assert.equal(roleTag(undefined), null);
  assert.equal(roleTag({}), null); // the common case: server OMITTED `role`
  assert.equal(roleTag({ role: null }), null); // defensive: never sent, but safe
  assert.equal(roleTag({ role: undefined }), null);
  assert.equal(roleTag({ role: '' }), null);
});

test('roleTag: revealed roles map to tag text + existing CSS classes', () => {
  assert.deepEqual(roleTag({ role: 'fascist' }), { text: '(fascist)', className: 'role-fascist' });
  assert.deepEqual(roleTag({ role: 'liberal' }), { text: '(liberal)', className: 'role-liberal' });
  // Hitler is styled with the fascist class — same mapping GameOver.jsx uses.
  assert.deepEqual(roleTag({ role: 'hitler' }), { text: '(hitler)', className: 'role-fascist' });
});

test('roleTag: unknown role value renders nothing (defensive)', () => {
  assert.equal(roleTag({ role: 'wizard' }), null);
  assert.equal(roleTag({ role: 'FASCIST' }), null); // case-sensitive: server enum is lowercase
});

// --------------------------------------------------- source contract (JSX)

test('PhasePanels: RoleTag is defined with a null-guard and used in all 3 player lists', () => {
  assert.match(panels, /export function RoleTag\(\{\s*player\s*\}\)/);
  // the guard: no tag => render null (never an empty/undefined badge)
  assert.match(panels, /const tag = roleTag\(player\);\s*if \(!tag\) return null;/);
  // nomination candidate grid, voting player list, executive-action target grid
  const uses = panels.match(/<RoleTag player=\{p\} \/>/g) || [];
  assert.ok(uses.length >= 3, `expected >=3 RoleTag uses in PhasePanels.jsx, found ${uses.length}`);
  // and the pure helper comes from rules.js (single source of truth)
  assert.match(panels, /import \{[^}]*\broleTag\b[^}]*\} from '\.\.\/rules';/s);
});

test('Lobby: player list renders through the same shared RoleTag', () => {
  assert.match(lobby, /import \{ RoleTag \} from '\.\/PhasePanels';/);
  assert.match(lobby, /<RoleTag player=\{p\} \/>/);
});

test('index.css: .role-tag badge styling exists alongside the role color classes', () => {
  assert.match(css, /\.role-liberal\s*\{/);
  assert.match(css, /\.role-fascist\s*\{/);
  assert.match(css, /\.role-tag\s*\{[^}]*font-size/s);
});