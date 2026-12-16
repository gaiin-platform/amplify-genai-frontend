/**
 * Test-account credential loading. Memory only: nothing here writes a secret anywhere, and no secret has a default.
 *
 * Sources (pick with E2E_CRED_SOURCE, default "keychain"):
 *   keychain : macOS Keychain item stored by scripts/store-credentials.sh   (macOS only; one item per environment)
 *   env      : E2E_USERNAME / E2E_PASSWORD already in the environment       (any OS; applies to the one environment this process targets)
 *   op       : 1Password CLI, refs in E2E_OP_USERNAME_REF / E2E_OP_PASSWORD_REF
 *
 * The Keychain item is named amplify-e2e-<environment>-resource (override with E2E_KEYCHAIN_SERVICE).
 *
 * The password is returned to the caller and must only be passed straight to the login form. Errors
 * thrown from here never contain it.
 */
import { execFileSync } from 'node:child_process';

export interface Credentials {
  username: string;
  password: string;
}

export type CredentialSource = 'keychain' | 'env' | 'op';

/** Injectable for tests. Returns stdout. Must throw on a non-zero exit. */
export type Exec = (file: string, args: string[]) => string;

const defaultExec: Exec = (file, args) =>
  execFileSync(file, args, {
    encoding: 'utf8',
    // Capture stderr instead of inheriting it, so tool output can never reach our terminal/logs.
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  });

/** Keychain item name for an environment. E2E_KEYCHAIN_SERVICE overrides it. */
export const keychainServiceFor = (environmentName: string, env: NodeJS.ProcessEnv = process.env): string =>
  env.E2E_KEYCHAIN_SERVICE || `amplify-e2e-${environmentName}-resource`;

export class CredentialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialError';
  }
}

const stripTrailingNewline = (s: string) => s.replace(/\r?\n$/, '');

/** Pull the account (username) out of `security find-generic-password` attribute output. */
export function parseKeychainAccount(attributes: string): string | undefined {
  const m = attributes.match(/"acct"<blob>="((?:[^"\\]|\\.)*)"/);
  if (!m) return undefined;
  return m[1].replace(/\\(.)/g, '$1');
}

function fromKeychain(exec: Exec, service: string, platform: NodeJS.Platform, environmentName: string): Credentials {
  if (platform !== 'darwin') {
    throw new CredentialError('The Keychain source works on macOS only. On this system set E2E_CRED_SOURCE=env (with E2E_USERNAME and E2E_PASSWORD) or E2E_CRED_SOURCE=op.');
  }
  const hint = `Run once in your own terminal:  cd e2e && ./scripts/store-credentials.sh ${environmentName}`;
  let attrs: string;
  try {
    attrs = exec('security', ['find-generic-password', '-s', service]);
  } catch {
    throw new CredentialError(`No Keychain item "${service}" (or access was denied). ${hint}`);
  }
  const username = parseKeychainAccount(attrs);
  if (!username) {
    throw new CredentialError(`Keychain item "${service}" has no account (username). ${hint}`);
  }
  let password: string;
  try {
    // -w prints only the password. It goes into this variable and nowhere else.
    password = stripTrailingNewline(exec('security', ['find-generic-password', '-s', service, '-w']));
  } catch {
    throw new CredentialError(
      `Could not read the password from Keychain item "${service}" (denied or cancelled at the macOS prompt).`,
    );
  }
  if (!password) throw new CredentialError(`Keychain item "${service}" has an empty password. Re-run the store script.`);
  return { username, password };
}

function fromEnv(env: NodeJS.ProcessEnv): Credentials {
  const username = env.E2E_USERNAME;
  const password = env.E2E_PASSWORD;
  if (!username || !password) {
    throw new CredentialError('E2E_CRED_SOURCE=env needs both E2E_USERNAME and E2E_PASSWORD to be set.');
  }
  return { username, password };
}

function fromOnePassword(exec: Exec, env: NodeJS.ProcessEnv): Credentials {
  const userRef = env.E2E_OP_USERNAME_REF;
  const passRef = env.E2E_OP_PASSWORD_REF;
  if (!userRef || !passRef) {
    throw new CredentialError('E2E_CRED_SOURCE=op needs E2E_OP_USERNAME_REF and E2E_OP_PASSWORD_REF (op:// references).');
  }
  try {
    return {
      username: stripTrailingNewline(exec('op', ['read', userRef])),
      password: stripTrailingNewline(exec('op', ['read', passRef])),
    };
  } catch {
    throw new CredentialError('1Password CLI could not read the configured references (locked, or wrong reference).');
  }
}

export function loadCredentials(
  opts: { environmentName: string; env?: NodeJS.ProcessEnv; exec?: Exec; source?: CredentialSource; platform?: NodeJS.Platform },
): Credentials {
  const env = opts.env ?? process.env;
  const exec = opts.exec ?? defaultExec;
  const source = (opts.source ?? env.E2E_CRED_SOURCE ?? 'keychain') as CredentialSource;
  switch (source) {
    case 'keychain':
      return fromKeychain(exec, keychainServiceFor(opts.environmentName, env), opts.platform ?? process.platform, opts.environmentName);
    case 'env':
      return fromEnv(env);
    case 'op':
      return fromOnePassword(exec, env);
    default:
      throw new CredentialError(`Unknown E2E_CRED_SOURCE "${source}". Use keychain, env, or op.`);
  }
}
