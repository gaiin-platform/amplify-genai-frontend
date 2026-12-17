import assert from 'node:assert/strict';
import { test } from 'node:test';
import { containsSecret, createRedactor, redactError, withRedaction } from './redact.ts';

// Obviously fake. Never put a real credential in a test.
const PW = 'Sup3r/Secret+pw&"x';

test('removes the secret in plain, URL-encoded, JSON-escaped and base64 forms', () => {
  const redact = createRedactor([PW]);
  const variants = [
    PW,
    encodeURIComponent(PW),
    JSON.stringify(PW).slice(1, -1),
    Buffer.from(PW).toString('base64'),
  ];
  for (const v of variants) {
    const out = redact(`failed: password=${v} end`);
    assert.ok(!out.includes(v), `variant leaked: ${v}`);
    assert.ok(out.includes('[REDACTED]'));
  }
});

test('catches a Playwright-style call log that echoes the filled value', () => {
  const redact = createRedactor([PW]);
  const msg = `locator.fill: Timeout 30000ms exceeded.\nCall log:\n  - fill("${PW}")`;
  assert.ok(!redact(msg).includes(PW));
});

test('redactError scrubs message and stack, keeps name, does not mutate the original', () => {
  const redact = createRedactor([PW]);
  const original = new Error(`boom ${PW}`);
  original.name = 'TimeoutError';
  const clean = redactError(original, redact);
  assert.equal(clean.name, 'TimeoutError');
  assert.ok(!clean.message.includes(PW));
  assert.ok(!(clean.stack ?? '').includes(PW));
  assert.ok(original.message.includes(PW), 'original must be untouched');
});

test('redactError keeps the original error class so instanceof still works', () => {
  class CustomError extends Error {}
  const clean = redactError(new CustomError(`x ${PW}`), createRedactor([PW]));
  assert.ok(clean instanceof CustomError);
  assert.ok(clean instanceof Error);
  assert.ok(!clean.message.includes(PW));
});

test('withRedaction rethrows a clean error', async () => {
  await assert.rejects(
    withRedaction([PW], async () => {
      throw new Error(`nope ${PW}`);
    }),
    (e: Error) => !e.message.includes(PW),
  );
});

test('withRedaction passes values through', async () => {
  assert.equal(await withRedaction([PW], async () => 42), 42);
});

test('generic patterns hide JWTs, bearer tokens, session cookies and AWS key ids without knowing them', () => {
  const redact = createRedactor([]);
  const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl';
  const out = redact(
    [
      `token ${jwt}`,
      'Authorization: Bearer abcdefghijklmnop',
      'cookie: __Secure-next-auth.session-token=ZZZZ1234abcd; Path=/',
      'AKIA' + 'ABCDEFGHIJKLMNOP',
      'amp-v1-abcd1234efgh5678',
    ].join('\n'),
  );
  for (const leaked of [jwt, 'abcdefghijklmnop', 'ZZZZ1234abcd', 'AKIA' + 'ABCDEFGHIJKLMNOP', 'abcd1234efgh5678']) {
    assert.ok(!out.includes(leaked), `leaked: ${leaked}`);
  }
});

test('AWS secret keys / session tokens next to their names, and password= pairs, are hidden without knowing them', () => {
  const redact = createRedactor([]);
  const secret = 'wJalrX' + 'UtnFEMIK7MDENGbPxRfiCYEXAMPLEKEYzz';
  const out = redact(`AWS_SECRET_ACCESS_KEY=${secret}\n{"SessionToken": "${secret}"}\npassword: hunter22hunter`);
  assert.ok(!out.includes(secret));
  assert.ok(!out.includes('hunter22hunter'));
  assert.match(out, /AWS_SECRET_ACCESS_KEY=\[REDACTED\]/);
});

test('longer variants are replaced first, so a substring secret leaves no fragment', () => {
  const redact = createRedactor(['abcdef', 'abc']);
  assert.equal(redact('x abcdef y'), 'x [REDACTED] y');
});

test('ignores empty / undefined secrets instead of wiping the whole message', () => {
  const redact = createRedactor(['', undefined, null]);
  assert.equal(redact('hello'), 'hello');
});

test('containsSecret detects leaks (used by the artifact leak check)', () => {
  assert.equal(containsSecret(`a ${PW} b`, [PW]), true);
  assert.equal(containsSecret('clean text', [PW]), false);
});

test('a whole request Cookie header is masked, including cookies that are not the session token (e.g. the CSRF token)', () => {
  const redact = createRedactor([]);
  const log = '- cookie: __Host-next-auth.csrf-token=0ff6bea4fakefakefake%7Cdeadbeef; __Secure-next-auth.callback-url=https%3A%2F%2Fexample.invalid%2F; X-Amplify-UI=new\n- accept: */*';
  const out = redact(log);
  assert.ok(!out.includes('0ff6bea4fakefakefake'), 'csrf token leaked');
  assert.ok(!out.includes('example.invalid'), 'cookie value leaked');
  assert.ok(out.includes('accept: */*'), 'the next header line must survive');
});

test('a Basic credential, credential headers and token fields are masked without knowing the value', () => {
  const redact = createRedactor([]);
  const basic = redact('Authorization: Basic dXNlcjpGYWtlLVB3LTEyMzQ1Ng==');
  assert.ok(!basic.includes('dXNlcjpGYWtl'), 'a Basic credential leaked');
  assert.equal(redact('Authorization: Bearer abcdefghijklmnop12345'), 'Authorization: [REDACTED]');
  for (const line of [
    'x-amz-security-token: IQoJb3JpZ2luX2VjEJr//////////fakefake',
    'x-api-key: 0123456789abcdef0123456789abcdef',
    '{"access_token":"opaqueOpaqueOpaque0123456789"}',
    'refresh_token=fakefakefake0123456789',
  ]) {
    const out = redact(line);
    assert.ok(out.includes('[REDACTED]') && !/fake|opaque|0123456789abcdef|IQoJ/.test(out), `not masked: ${line}`);
  }
});

test('the known password is also removed in base64url, hex and double-URL-encoded forms', () => {
  const redact = createRedactor([PW]);
  for (const form of [Buffer.from(PW).toString('base64url'), Buffer.from(PW).toString('hex'), encodeURIComponent(encodeURIComponent(PW))]) {
    assert.ok(!redact(`x ${form} y`).includes(form), `leaked as ${form.slice(0, 8)}...`);
  }
});

test('ordinary prose is left alone', () => {
  const redact = createRedactor([]);
  const text = 'Forgot your password? Reset it. Authorization required (403). The api key page lists your keys.';
  assert.equal(redact(text), text);
});
