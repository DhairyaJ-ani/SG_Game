// enactIndexMapping.test.js — zero-dependency regression tripwire for the
// browser-QA-confirmed chancellor-discard index bug (fixed 2026-12-24).
//
// PhasePanels.jsx contains JSX and cannot be imported by plain `node --test`;
// real component-level testing would need new dependencies (jsdom + React
// Testing Library, or a JSX-capable loader) — flagged to the planner, NOT
// added. This test therefore asserts the SOURCE CONTRACT of the two
// index-mapping sites, so a revert to the inverted mapping fails the suite:
//
//   1. chancellor (`enact`): backend `chancellor_discard` cardIndex means
//      "DISCARD this tile" (the OTHER is enacted), while the UI means "click
//      the tile you want ENACTED" — so the clicked index must be converted to
//      its complement (1 - i, exactly 2 tiles) before it is emitted. The
//      conversion may live either inside `enact` or at the onClick site.
//   2. president (`discard`): its UI already says "pick ONE tile to discard"
//      and the backend cardIndex means discard — the clicked index must be
//      forwarded DIRECTLY, with no complement anywhere on that path.
//
// Identifier-agnostic regexes (\w+) so only semantic reverts trip it, not
// renames. Brittle-by-design tripwire, not a behavioral test — stated honestly.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = fs.readFileSync(
  fileURLToPath(new URL('../src/components/PhasePanels.jsx', import.meta.url)),
  'utf8',
);

// Extract an `const <name> = async (<arg>) => { ... }` handler block.
function handlerBlock(name) {
  const m = SRC.match(new RegExp(`const ${name} = async \\((\\w+)\\) => \\{([\\s\\S]*?)\\n  \\};`));
  assert.ok(m, `could not locate the \`${name}\` handler in PhasePanels.jsx`);
  return { arg: m[1], body: m[2] };
}

test('chancellor: clicked (enact) index is complemented before chancellor_discard', () => {
  const { arg, body } = handlerBlock('enact');
  assert.match(body, /chancellor_discard/, 'enact must emit chancellor_discard');

  // The clicked index must flow through a complement (1 - X) somewhere:
  // either inside `enact`, or at the onClick call site (enact(1 - i)).
  const convInBody = body.match(/(\w+)\s*=\s*1\s*-\s*(\w+)/);
  const convAtCallSite = SRC.match(/enact\(\s*1\s*-\s*\w+\s*\)/);
  assert.ok(
    convInBody || convAtCallSite,
    'chancellor path must map clicked index -> discard index via the complement `1 - X`\n' +
      '(backend cardIndex means DISCARD; UI click means ENACT — see the fix comment\n' +
      'in LegislativeChancellorPanel and gameActions.chancellorDiscard)',
  );

  if (convInBody) {
    const [, sentVar, clickedVar] = convInBody;
    assert.equal(
      clickedVar,
      arg,
      `complement must be applied to the handler's CLICKED index argument (${arg}), got ${clickedVar}`,
    );
    const convPos = body.search(/1\s*-\s*\w+/);
    const emitPos = body.search(/chancellor_discard/);
    assert.ok(convPos < emitPos, 'complement conversion must precede the emit');
    // the emit must send the complemented variable (shorthand or explicit)
    const shorthand = new RegExp(`chancellor_discard',\\s*\\{\\s*${sentVar}\\s*\\}`);
    const explicit = new RegExp(`cardIndex\\s*:\\s*${sentVar}\\b`);
    assert.ok(
      shorthand.test(body) || explicit.test(body),
      `chancellor_discard must emit the complemented index (${sentVar}), got: ${body}`,
    );
  }
});

test('president: clicked index is forwarded directly to president_discard (no complement)', () => {
  const { arg, body } = handlerBlock('discard');
  assert.match(body, /president_discard/, 'discard must emit president_discard');
  // NO complement anywhere on the president path: its UI already says
  // "pick ONE tile to discard", which matches the backend cardIndex semantics.
  assert.ok(
    !/1\s*-\s*\w+/.test(body),
    `president_discard must NOT complement the index (clicked = discarded):\n${body}`,
  );
  // the handler argument must be what gets emitted (shorthand or explicit)
  const shorthand = new RegExp(`president_discard',\\s*\\{\\s*${arg}\\s*\\}`);
  const explicit = new RegExp(`cardIndex\\s*:\\s*${arg}\\b`);
  assert.ok(
    shorthand.test(body) || explicit.test(body),
    `president_discard must emit the clicked index (${arg}) directly, got: ${body}`,
  );
  assert.ok(
    /discard\(\s*\w+\s*\)/.test(SRC),
    'the president card buttons must call discard(<clicked index>)',
  );
});