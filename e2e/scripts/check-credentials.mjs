#!/usr/bin/env node
/**
 * Confirms the test-account credentials of ONE environment (E2E_ENV, or the default environment) can be read from
 * their store, WITHOUT revealing them. Prints only whether values are present. Safe to paste the output anywhere.
 *
 *   npm run check-credentials
 *   E2E_ENV=prod npm run check-credentials
 *
 * Sources (E2E_CRED_SOURCE): keychain (macOS, default), env (E2E_USERNAME + E2E_PASSWORD, any OS), op (1Password CLI).
 * Nothing set up yet? See e2e/config.example.json and the README section "Credentials".
 */
import { resolveEnvironment } from '../lib/config.ts';
import { CredentialError, keychainServiceFor, loadCredentials } from '../lib/credentials.ts';

try {
  const env = resolveEnvironment();
  const source = process.env.E2E_CRED_SOURCE || 'keychain';
  loadCredentials({ environmentName: env.name });
  console.log(`environment     : ${env.name} (kind ${env.kind})`);
  console.log(`source          : ${source}${source === 'keychain' ? ` (item "${keychainServiceFor(env.name)}")` : ''}`);
  console.log('username        : present');
  console.log('password        : present');
  console.log('OK. Values were read into memory and not printed.');
} catch (err) {
  console.error(err instanceof CredentialError ? `FAILED: ${err.message}` : err instanceof Error && err.name === 'ConfigError' ? `FAILED: ${err.message}` : 'FAILED: unexpected error reading credentials');
  process.exit(1);
}
