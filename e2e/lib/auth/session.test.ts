import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertEnvUrl, assertNotPersonalSession } from '../config.ts';
import {
  decideReuse,
  identityMatches,
  LAST_ACTIVITY_KEY,
  MIN_REMAINING_MS,
  sessionCookieRemainingMs,
  withFreshActivity,
  type StorageState,
} from './session.ts';

const NOW = 1_800_000_000_000; // fixed clock (ms)
const HOUR = 3_600_000;

function stateWith(expiresInMs: number | null, extraOrigins: StorageState['origins'] = []): StorageState {
  return {
    cookies:
      expiresInMs === null
        ? [{ name: 'other', value: 'x', domain: 'a', path: '/', expires: -1 }]
        : [
            {
              name: '__Secure-next-auth.session-token',
              value: 'FAKE',
              domain: 'a',
              path: '/',
              expires: (NOW + expiresInMs) / 1000,
            },
          ],
    origins: extraOrigins,
  };
}
const ME = { name: 'Resource User', email: 'resource@example.org' };

test('reuse when the cookie is fresh, the app accepts it, and the user matches', () => {
  const d = decideReuse({ state: stateWith(2 * HOUR), identity: ME, expectedUser: 'resource@example.org', now: NOW });
  assert.deepEqual(d, { reuse: true });
});

test('no reuse: no file', () => {
  const d = decideReuse({ state: undefined, identity: undefined, now: NOW });
  assert.equal(d.reuse, false);
});

test('no reuse: cookie expires within 30 minutes', () => {
  const d = decideReuse({ state: stateWith(MIN_REMAINING_MS - 60_000), identity: ME, now: NOW });
  assert.equal(d.reuse, false);
  assert.match((d as { reason: string }).reason, /30 minutes/);
});

test('no reuse: no session cookie at all', () => {
  const d = decideReuse({ state: stateWith(null), identity: ME, now: NOW });
  assert.equal(d.reuse, false);
});

test('no reuse: the app no longer accepts the cookies', () => {
  const d = decideReuse({ state: stateWith(2 * HOUR), identity: undefined, now: NOW });
  assert.equal(d.reuse, false);
  assert.match((d as { reason: string }).reason, /no longer accepts/);
});

test('no reuse: session belongs to someone else (the identity guard)', () => {
  const d = decideReuse({ state: stateWith(2 * HOUR), identity: ME, expectedUser: 'someone.else@example.org', now: NOW });
  assert.equal(d.reuse, false);
  assert.match((d as { reason: string }).reason, /different user/);
});

test('identity matching is case-insensitive and accepts email, username or name', () => {
  assert.ok(identityMatches({ email: 'Resource@Example.org' }, 'resource@example.org'));
  assert.ok(identityMatches({ username: 'abc-123' }, ' abc-123 '));
  assert.ok(identityMatches({ name: 'Resource User' }, 'resource user'));
  assert.ok(!identityMatches({ email: 'a@b.c' }, 'x@y.z'));
  assert.ok(!identityMatches({}, 'x'));
});

test('cookie lifetime: a browser-session cookie (no expiry) counts as unlimited', () => {
  const s: StorageState = { cookies: [{ name: 'next-auth.session-token', value: 'x', domain: 'a', path: '/', expires: -1 }], origins: [] };
  assert.equal(sessionCookieRemainingMs(s, NOW), Number.POSITIVE_INFINITY);
});

test('withFreshActivity refreshes only the activity key and does not mutate the input', () => {
  const origins = [
    {
      origin: 'https://x',
      localStorage: [
        { name: LAST_ACTIVITY_KEY, value: '1' },
        { name: 'keep', value: 'same' },
      ],
    },
  ];
  const before = stateWith(2 * HOUR, origins);
  const after = withFreshActivity(before, NOW);
  assert.equal(after.origins[0].localStorage[0].value, String(NOW));
  assert.equal(after.origins[0].localStorage[1].value, 'same');
  assert.equal(before.origins[0].localStorage[0].value, '1');
});

test('guards: only the configured URL of the chosen environment is allowed', () => {
  const env = { name: 'dev', url: 'https://dev.example.org' };
  assertEnvUrl('https://dev.example.org/some/path', env);
  assert.throws(() => assertEnvUrl('https://www.example.org', env), /not the configured URL of environment "dev"/);
  assert.throws(() => assertEnvUrl('http://localhost:3000', env), /not the configured URL/);
});

test('guards: the personal session files are refused for automation', () => {
  assert.throws(() => assertNotPersonalSession('/home/me/.amplify-e2e/dev.json'), /Refusing/);
  assert.throws(() => assertNotPersonalSession('/home/me/.amplify-e2e/prod.json'), /Refusing/);
  assertNotPersonalSession('/home/me/.amplify-e2e/dev-resource.json');
});
