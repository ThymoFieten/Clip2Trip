import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LogRing, redact, tokenDaysLeft } from '../lib/local/diag.js';

test('redact takes tokens and secrets out of log lines', () => {
  const ig = 'IGAA' + 'x'.repeat(40);
  const fb = 'EAA' + 'Bc1'.repeat(10);
  const lines = [
    `[token] refresh failed for ${ig}`,
    `GET https://graph.instagram.com/me?fields=id&access_token=${ig}&x=1`,
    `exchange fb_exchange_token=${fb}`,
    'IG_APP_SECRET=abc123def',
    '{"access_token":"zzz","token_type":"bearer","expires_in":5}',
    `groq gsk_${'a'.repeat(30)} said no`,
    `Authorization: Bearer ${'q'.repeat(30)}`,
  ].map(redact);
  const all = lines.join('\n');
  for (const secret of [ig.slice(4), fb.slice(3), 'abc123def', 'zzz', 'a'.repeat(30), 'q'.repeat(30)]) assert.ok(!all.includes(secret), secret);
  assert.match(lines[0], /IGAA…\[token\]/);
  assert.match(lines[1], /access_token=\[hidden\]&x=1/);
  assert.equal(redact('[map] 2 of 40 pieces failed, e.g. planet/14/1/2.pbf: timeout'), '[map] 2 of 40 pieces failed, e.g. planet/14/1/2.pbf: timeout');
});

test('LogRing keeps the newest lines with their time, joins split writes, cuts long lines', () => {
  const r = new LogRing(3, () => new Date('2026-12-15T10:00:00Z'));
  r.add('one\ntw');
  r.add('o\n\nthree\n');
  assert.deepEqual(r.recent(), ['2026-12-15 10:00:00 one', '2026-12-15 10:00:00 two', '2026-12-15 10:00:00 three']);
  r.add('four\n');
  assert.deepEqual(r.recent(10).map((l) => l.slice(20)), ['two', 'three', 'four']);
  assert.deepEqual(r.recent(1).map((l) => l.slice(20)), ['four']);
  r.add('y'.repeat(900) + '\n');
  assert.ok(r.recent(1)[0].length < 530);
  r.add(`token IGAA${'k'.repeat(30)}\n`);
  assert.ok(!r.recent(1)[0].includes('k'.repeat(30)));
});

test('tokenDaysLeft counts whole days and never needs the token', () => {
  const now = Date.parse('2026-12-15T00:00:00Z');
  assert.equal(tokenDaysLeft('2026-12-25T12:00:00Z', now), 10);
  assert.equal(tokenDaysLeft('2026-12-14T00:00:00Z', now), -1);
  assert.equal(tokenDaysLeft(undefined, now), null);
  assert.equal(tokenDaysLeft('soon', now), null);
});
