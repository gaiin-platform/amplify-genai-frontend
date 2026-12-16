import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CredentialError, keychainServiceFor, loadCredentials, parseKeychainAccount, type Exec } from './credentials.ts';

// Obviously fake values only.
const FAKE_PW = 'fake-Password-123';
const ATTRS = [
  'keychain: "/Users/someone/Library/Keychains/login.keychain-db"',
  'class: "genp"',
  'attributes:',
  '    "acct"<blob>="resource-user"',
  '    "svce"<blob>="amplify-e2e-dev-resource"',
].join('\n');

/** Fake `security`: records every call so we can check what was (not) put in argv. */
function fakeSecurity(opts: { attrs?: string; pw?: string; failPw?: boolean; missing?: boolean } = {}) {
  const calls: string[][] = [];
  const exec: Exec = (file, args) => {
    calls.push([file, ...args]);
    if (opts.missing) throw new Error('The specified item could not be found in the keychain.');
    if (args.includes('-w')) {
      if (opts.failPw) throw new Error('User canceled the operation.');
      return `${opts.pw ?? FAKE_PW}\n`;
    }
    return opts.attrs ?? ATTRS;
  };
  return { exec, calls };
}

test('parseKeychainAccount extracts the username', () => {
  assert.equal(parseKeychainAccount(ATTRS), 'resource-user');
  assert.equal(parseKeychainAccount('nothing here'), undefined);
});

test('keychain: returns username + password and strips only the trailing newline', () => {
  const { exec } = fakeSecurity();
  assert.deepEqual(loadCredentials({ environmentName: 'dev', platform: 'darwin', exec, env: {} }), { username: 'resource-user', password: FAKE_PW });
});

test('keychain: the password is never passed in argv or env to any subprocess', () => {
  const { exec, calls } = fakeSecurity();
  loadCredentials({ environmentName: 'dev', platform: 'darwin', exec, env: {} });
  for (const c of calls) assert.ok(!c.join(' ').includes(FAKE_PW), 'password appeared in argv');
});

test('keychain: a missing item gives an actionable error', () => {
  const { exec } = fakeSecurity({ missing: true });
  assert.throws(
    () => loadCredentials({ environmentName: 'dev', platform: 'darwin', exec, env: {} }),
    (e: Error) => e instanceof CredentialError && /store-credentials\.sh/.test(e.message),
  );
});

test('keychain: a cancelled prompt gives a clean error that does not echo tool output', () => {
  const { exec } = fakeSecurity({ failPw: true });
  assert.throws(
    () => loadCredentials({ environmentName: 'dev', platform: 'darwin', exec, env: {} }),
    (e: Error) => e instanceof CredentialError && !e.message.includes('canceled the operation'),
  );
});

test('keychain: custom service name is honoured', () => {
  const { exec, calls } = fakeSecurity();
  loadCredentials({ environmentName: 'dev', platform: 'darwin', exec, env: { E2E_KEYCHAIN_SERVICE: 'other-item' } });
  assert.ok(calls.every((c) => c.includes('other-item')));
});

test('env source works and requires both variables', () => {
  assert.deepEqual(loadCredentials({ environmentName: 'dev', source: 'env', env: { E2E_USERNAME: 'u', E2E_PASSWORD: 'p' } }), {
    username: 'u',
    password: 'p',
  });
  assert.throws(() => loadCredentials({ environmentName: 'dev', source: 'env', env: { E2E_USERNAME: 'u' } }), CredentialError);
});

test('op source needs references and reads through the op CLI', () => {
  assert.throws(() => loadCredentials({ environmentName: 'dev', source: 'op', env: {} }), CredentialError);
  const exec: Exec = (_f, args) => (args[1] === 'op://v/i/user' ? 'u\n' : 'p\n');
  assert.deepEqual(
    loadCredentials({
      environmentName: 'dev',
      source: 'op',
      env: { E2E_OP_USERNAME_REF: 'op://v/i/user', E2E_OP_PASSWORD_REF: 'op://v/i/pass' },
      exec,
    }),
    { username: 'u', password: 'p' },
  );
});

test('unknown source is rejected', () => {
  assert.throws(() => loadCredentials({ environmentName: 'dev', env: { E2E_CRED_SOURCE: 'plaintext-file' } }), CredentialError);
});

test('keychain: each environment has its own item, and the current dev item name is unchanged', () => {
  assert.equal(keychainServiceFor('dev', {}), 'amplify-e2e-dev-resource');
  assert.equal(keychainServiceFor('prod', {}), 'amplify-e2e-prod-resource');
  assert.equal(keychainServiceFor('prod', { E2E_KEYCHAIN_SERVICE: 'custom' }), 'custom');
  const { exec, calls } = fakeSecurity();
  loadCredentials({ environmentName: 'prod', platform: 'darwin', exec, env: {} });
  assert.ok(calls.every((c) => c.includes('amplify-e2e-prod-resource')));
});

test('keychain: off macOS the message points to the env and op sources and never runs a command', () => {
  const { exec, calls } = fakeSecurity();
  assert.throws(
    () => loadCredentials({ environmentName: 'dev', platform: 'linux', exec, env: {} }),
    (e: Error) => e instanceof CredentialError && /E2E_CRED_SOURCE=env/.test(e.message),
  );
  assert.equal(calls.length, 0);
});

test('env source: a missing variable is reported by NAME, and a present secret is never in the message', () => {
  let msg = '';
  try {
    loadCredentials({ environmentName: 'dev', source: 'env', env: { E2E_PASSWORD: 'top-secret-value-1' } });
  } catch (e) {
    msg = (e as Error).message;
  }
  assert.match(msg, /E2E_USERNAME/);
  assert.ok(!msg.includes('top-secret-value-1'));
});
