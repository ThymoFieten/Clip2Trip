import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeFrom, refreshToken, setEnvLines, tokenFromCode } from '../lib/local/token.js';

test('codeFrom: landing address, bare code, garbage', () => {
  assert.equal(codeFrom('https://example.com/api/privacy?code=AQB-x_1#_'), 'AQB-x_1');
  assert.equal(codeFrom('  AQBcode#_ '), 'AQBcode');
  assert.equal(codeFrom('https://example.com/api/privacy'), null);
  assert.equal(codeFrom('not a code!'), null);
});

test('setEnvLines replaces existing keys and appends new ones', () => {
  const before = '# keep\nIG_APP_ID=1\nIG_ACCESS_TOKEN=\nOTHER=x';
  const after = setEnvLines(before, { IG_ACCESS_TOKEN: 'tok$1', IG_TOKEN_EXPIRES: '2027-01-01' });
  assert.equal(after, '# keep\nIG_APP_ID=1\nIG_ACCESS_TOKEN=tok$1\nOTHER=x\nIG_TOKEN_EXPIRES=2027-01-01\n');
  assert.equal(setEnvLines('', { A: 'b' }), 'A=b\n');
});

test('tokenFromCode: code → short token → 60-day token', async () => {
  const seen: string[] = [];
  const fake = async (url: string, init?: RequestInit) => {
    seen.push(url);
    if (url.startsWith('https://api.instagram.com/oauth/access_token')) {
      assert.equal(new URLSearchParams(String(init?.body)).get('code'), 'C');
      return Response.json({ data: [{ access_token: 'short', user_id: '1' }] });
    }
    const u = new URL(url);
    assert.equal(u.searchParams.get('grant_type'), 'ig_exchange_token');
    assert.equal(u.searchParams.get('access_token'), 'short');
    return Response.json({ access_token: 'long', token_type: 'bearer', expires_in: 5184000 });
  };
  const t = await tokenFromCode({ appId: 'A', secret: 'S', redirectUri: 'https://r', code: 'C' }, fake);
  assert.equal(t.token, 'long');
  assert.ok(t.expiresAt.getTime() - Date.now() > 59 * 24 * 3600 * 1000);
  assert.equal(seen.length, 2);
});

test('refreshToken surfaces API errors without the token', async () => {
  const fake = async () => Response.json({ error: { message: 'Session has expired', code: 190 } }, { status: 400 });
  await assert.rejects(refreshToken('secret-token', fake), (e: Error) => /expired/.test(e.message) && !e.message.includes('secret-token'));
});

test('tokenWarning: only when the token runs out within two weeks', async () => {
  const { tokenWarning, tokenDaysLeft } = await import('../lib/local/bot-token.js');
  const before = process.env.IG_TOKEN_EXPIRES;
  const now = Date.parse('2026-12-09T12:00:00Z');
  try {
    process.env.IG_TOKEN_EXPIRES = '2027-01-30T12:00:00Z';
    assert.equal(tokenWarning(now), null);
    process.env.IG_TOKEN_EXPIRES = '2026-12-14T13:00:00Z';
    assert.equal(tokenDaysLeft(now), 5);
    assert.match(tokenWarning(now)!, /runs out in 5 days.*npm run ig-login/);
    delete process.env.IG_TOKEN_EXPIRES;
    assert.equal(tokenWarning(now), null, 'unknown expiry: no warning');
  } finally {
    if (before === undefined) delete process.env.IG_TOKEN_EXPIRES;
    else process.env.IG_TOKEN_EXPIRES = before;
  }
});
