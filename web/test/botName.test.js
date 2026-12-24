// botName.test.js — node tests for the lobby "Add Bot" name generator
// (web/src/botName.js). Run: cd web && node --test test/*.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextBotName } from '../src/botName.js';

test('nextBotName returns the first free BotN', () => {
  assert.equal(nextBotName([]), 'Bot1');
  assert.equal(nextBotName(undefined), 'Bot1', 'missing list behaves as empty');
  assert.equal(nextBotName(['alice', 'bob']), 'Bot1');
  assert.equal(nextBotName(['Bot1']), 'Bot2');
  assert.equal(nextBotName(['alice', 'Bot1', 'Bot3']), 'Bot2', 'gaps are backfilled');
  assert.equal(nextBotName(['Bot1', 'Bot2', 'Bot3']), 'Bot4');
});

test('nextBotName collisions are case-insensitive and trimmed', () => {
  // backend matches EXACT usernames, but we avoid case-only near-duplicates
  assert.equal(nextBotName(['bot1']), 'Bot2');
  assert.equal(nextBotName([' BOT1 ']), 'Bot2', 'trim + case folded');
  assert.equal(nextBotName(['Alice', 'bot2']), 'Bot1');
});

test('nextBotName does not mutate its input', () => {
  const input = Object.freeze(['Bot1']);
  assert.equal(nextBotName(input), 'Bot2');
});

test('nextBotName throws (defensive) only when 1..99 are all taken', () => {
  const all = [];
  for (let i = 1; i <= 99; i += 1) all.push(`Bot${i}`);
  assert.throws(() => nextBotName(all), /no free BotN/);
  // 98 taken still yields the last free one
  assert.equal(nextBotName(all.slice(0, 98)), 'Bot99');
});