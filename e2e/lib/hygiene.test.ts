/**
 * Repo hygiene for a shared, public suite: every spec goes through the environment guard, and no committed file holds a
 * secret, a personal path, an email address outside example domains, or an organisation's own names.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { bareAccountIds, bareInstitutionHosts, bareTestImport, cognitoPoolIds, disallowedHosts, realLookingAccountIds, retargetsTheSite, splitUrl } from './hygieneRules.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const SKIP_DIRS = new Set(['node_modules', 'scratch', 'playwright-report', 'test-results', '__pycache__', '.git']);
// Only the files that hold the rules themselves (their examples are the point). Everything else is scanned, including
// package-lock.json and services/manifest.json: a file type or a name is no reason to trust a file.
const SKIP_FILES = new Set(['hygiene.test.ts', 'hygieneRules.ts']);

/** Text files only: a file with a NUL byte is binary and is skipped (nothing here should be binary). */
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (!SKIP_FILES.has(name) && !readFileSync(full).includes(0)) out.push(full);
  }
  return out;
}
const files = walk(ROOT);
const isCode = (f: string) => /\.(ts|mjs|cjs|js)$/.test(f);

test('every spec uses the guarded `test` from fixtures/test.ts, and no code file reaches the bare Playwright one', () => {
  const specs = files.filter((f) => f.endsWith('.spec.ts'));
  assert.ok(specs.length > 10, 'found the specs');
  for (const f of specs) {
    const src = readFileSync(f, 'utf8');
    assert.match(src, /from ['"](\.\.\/)+fixtures\/test\.ts['"]/, `${relative(ROOT, f)} must import test from fixtures/test.ts (it carries the production guard)`);
    assert.equal(retargetsTheSite(src), undefined, `${relative(ROOT, f)} opens another site than the guard judged: ${retargetsTheSite(src)}`);
  }
  // Every code file, not only specs: a spec can get the bare `test` from a helper that re-exports it.
  for (const f of files.filter(isCode)) {
    const rel = relative(ROOT, f);
    if (rel === 'fixtures/test.ts') continue; // the one place that extends Playwright's test
    assert.equal(bareTestImport(readFileSync(f, 'utf8')), undefined, `${rel} reaches Playwright's bare test (${bareTestImport(readFileSync(f, 'utf8'))}); use fixtures/test.ts`);
  }
  // Only *.spec.ts files are run (playwright.config.ts testMatch), so none of them can be missed above.
  assert.match(readFileSync(join(ROOT, 'playwright.config.ts'), 'utf8'), /testMatch:\s*\/\.\*\\\.spec\\\.ts\$\//, 'playwright.config.ts must only run *.spec.ts files');
});

test('the bare-test rule catches every import style, and lets harmless imports through', () => {
  const bad = [
    `import { test } from '@playwright/test'`,
    `import { test } from "@playwright/test"`,
    `import { expect, test as t } from '@playwright/test'`,
    `import {\n  expect,\n  test,\n} from '@playwright/test'`,
    `import * as pw from '@playwright/test'`,
    `import pw from '@playwright/test'`,
    `import { default as t } from '@playwright/test'`,
    `import { test } from 'playwright/test'`,
    `const { test } = require('@playwright/test')`,
    `const pw = await import('@playwright/test')`,
    // the forms an earlier version of this rule missed
    `export { test } from '@playwright/test'`,
    `export { test as t, expect } from "@playwright/test";`,
    `export * from '@playwright/test'`,
    'const pw = await import(`@playwright/test`)',
    `import { test } from '../../node_modules/@playwright/test/index.js'`,
    `import pw = require('@playwright/test')`,
    `export {\n  test\n} from 'playwright/test'`,
  ];
  for (const src of bad) assert.ok(bareTestImport(src), `not caught: ${src}`);
  const good = [
    `import { expect, type Page } from '@playwright/test'`,
    `import { request as playwrightRequest } from '@playwright/test'`,
    `import type { Page } from '@playwright/test'`,
    `import { test } from '../fixtures/test.ts'`,
    `async function f(page: import('@playwright/test').Page) {}`,
    `export const x = 1\nimport { expect } from '@playwright/test'`,
    `export type { Page } from '@playwright/test'`,
    `export { expect } from '@playwright/test'`,
  ];
  for (const src of good) assert.equal(bareTestImport(src), undefined, `false alarm: ${src}`);
});

test('the host and account-id rules flag real-looking values and accept documentation ones', () => {
  assert.deepEqual(disallowedHosts('see https://dev.example.org/x, http://127.0.0.1:9, https://app.test/a, https://github.com/o/r, https://x.example.invalid'), []);
  assert.deepEqual(disallowedHosts('open https://app.some-university.example-site.io/login'), ['app.some-university.example-site.io']);
  assert.deepEqual(realLookingAccountIds('arn:aws:sts::111111111111:role/x arn:aws:iam::000000000042:user/y'), []);
  assert.deepEqual(realLookingAccountIds('arn:aws:sts::123456789012:role/x'), ['123456789012']);
});

test('a spec cannot open another site than the guard judged, and hosts cannot be hidden', () => {
  for (const src of ["test.use({ baseURL: 'https://x.example.org' })", "test.use({\n  viewport: {},\n  baseURL: process.env.X,\n})", "browser.newContext({ baseURL: 'https://x' })", "await page.goto('https://x.example.org/a')", 'await page.goto(`http://x`)']) {
    assert.ok(retargetsTheSite(src), `not caught: ${src}`);
  }
  for (const src of ["await page.goto('/')", "await page.goto(path)", "test.use({ viewport: { width: 1 } })"]) assert.equal(retargetsTheSite(src), undefined, src);
  assert.ok(splitUrl(`const u = 'https://' + host + '.edu'`));
  assert.ok(splitUrl("const u = `https://` + h"));
  assert.ok(!splitUrl("const u = 'https://example.org/' + path"));
  assert.deepEqual(bareInstitutionHosts('login at login.someuni.edu and mail me@dept.ac.uk, not example.org'), ['login.someuni.edu', 'dept.ac.uk']);
  assert.deepEqual(cognitoPoolIds('pool us-east-2_AbCdEfGhI and us-east-1_xyz'), ['us-east-2_AbCdEfGhI']);
  assert.deepEqual(bareAccountIds('id 210987654321, fake 111111111111 000000000042 123456789012, long 1234567890123456, v 1.2.3'), ['210987654321']);
});

const SECRET_SHAPES: Array<[string, RegExp]> = [
  ['AWS access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['token prefix', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,})\b/],
  ['home directory of a person', /\/Users\/(?!someone\b)[A-Za-z0-9._-]+\//],
  ['home directory of a person (Linux)', /\/home\/(?!me\b)[A-Za-z0-9._-]+\//],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['bearer token', /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/],
];
// Fixtures for the redaction tests are fake on purpose; they are the one place secret SHAPES are allowed.
const SHAPE_FIXTURES = new Set(['lib/redact.test.ts', 'lib/verify/plan.test.ts', 'services/tests/test_artifacts.py', 'services/tests/test_services_lib.py', 'services/tests/test_checks.py', 'services/tests/test_open_items.py']);
const isFixtureFor = (label: string, rel: string) => SHAPE_FIXTURES.has(rel) && ['AWS access key id', 'JWT', 'bearer token'].includes(label);
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const EXAMPLE_DOMAIN = /(^|\.)(example\.(org|com|net)|invalid)$/i;

/** Terms specific to YOUR organisation or username, kept OUTSIDE the repo (never commit them). Optional. */
function localTerms(): RegExp[] {
  const file = join(process.env.E2E_SESSION_DIR || join(homedir(), '.amplify-e2e'), 'hygiene-terms.json');
  if (!existsSync(file)) return [];
  const list = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(Array.isArray(list) && list.every((t) => typeof t === 'string' && t), `${file} must be a JSON list of strings`);
  return (list as string[]).map((t) => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
}

test('no committed file holds a secret shape (outside the fake test fixtures), a personal path, a real-looking host or account id, or a real email', () => {
  const problems: string[] = [];
  const terms = localTerms();
  for (const f of files) {
    const rel = relative(ROOT, f);
    const src = readFileSync(f, 'utf8');
    for (const rx of terms) if (rx.test(src)) problems.push(`${rel}: contains one of your local hygiene terms (${terms.indexOf(rx) + 1} in hygiene-terms.json)`);
    for (const [label, rx] of SECRET_SHAPES) {
      if (isFixtureFor(label, rel)) continue;
      if (rx.test(src)) problems.push(`${rel}: ${label}`);
    }
    for (const m of src.matchAll(EMAIL)) {
      if (!EXAMPLE_DOMAIN.test(m[1]) && !/^\w+@\w+$/.test(m[0])) problems.push(`${rel}: email address on a non-example domain (${m[1]})`);
    }
    for (const h of disallowedHosts(src)) problems.push(`${rel}: host that is not a documentation or reserved one (${h})`);
    for (const h of bareInstitutionHosts(src)) problems.push(`${rel}: host name of an institution (${h})`);
    for (const id of cognitoPoolIds(src)) problems.push(`${rel}: Cognito user pool id (${id})`);
    for (const id of bareAccountIds(src)) problems.push(`${rel}: 12-digit number that looks like an AWS account id (${id})`);
    if (splitUrl(src)) problems.push(`${rel}: a URL assembled from pieces (it would hide a host from the other rules)`);
    for (const id of realLookingAccountIds(src)) problems.push(`${rel}: AWS account id in an ARN that does not look fake (${id})`);
  }
  assert.deepEqual(problems, []);
});
