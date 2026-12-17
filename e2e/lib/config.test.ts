import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ConfigError,
  assertEnvUrl,
  assertIdentityGuard,
  assertNotPersonalSession,
  assertWritesAllowed,
  automationSessionFile,
  BANNER_MARKER_MAX_AGE_MS,
  bannerAlreadyPrinted,
  bannerMarker,
  describeEnvironment,
  effectiveEnvironment,
  siteOf,
  nameKindWarning,
  resolveSessionFile,
  maskIdentity,
  parseConfig,
  personalSessionFile,
  printBannerOnce,
  refusalFor,
  resolveEnvironment,
  RETIRED_TOP_LEVEL_KEYS,
  writesAllowed,
  type Environment,
} from './config.ts';

const FILE = '/fake/config.json';
const two = () =>
  parseConfig(
    {
      environments: {
        dev: { url: 'https://dev.example.org/', expectedUser: 'tester@example.org' },
        prod: { url: 'https://app.example.org', kind: 'prod', expectedUser: 'tester@example.org' },
        'uni-b-live': { url: 'https://b.example.org', kind: 'prod' },
      },
    },
    FILE,
  );

test('environments are defined by name; kind is implied only by dev/staging/prod/local names', () => {
  const c = two();
  assert.equal(c.environments.dev.url, 'https://dev.example.org');
  assert.equal(c.environments.dev.kind, 'dev');
  assert.equal(c.environments.prod.kind, 'prod');
  assert.equal(c.environments['uni-b-live'].kind, 'prod');
  // An unrecognised name that does not say what it is must be refused, never guessed.
  assert.throws(() => parseConfig({ environments: { live: { url: 'https://x.example.org' } } }, FILE), (e: Error) => e instanceof ConfigError && /"kind"/.test(e.message));
  assert.throws(() => parseConfig({ environments: { live: { url: 'https://x.example.org', kind: 'production' } } }, FILE), ConfigError);
  assert.throws(() => parseConfig({ environments: { 'Bad Name': { url: 'https://x.example.org', kind: 'dev' } } }, FILE), ConfigError);
  assert.throws(() => parseConfig({ environments: { local: { url: 'https://x.example.org', kind: 'dev' } } }, FILE), /built in/);
  assert.throws(() => parseConfig({ environments: { dev: { url: 'ftp://x' } } }, FILE), ConfigError);
});

test('the retired top-level keys are refused with a message that says how to move them; nothing is guessed', () => {
  // each retired key alone is enough, and the message names the keys that were found (never their values)
  for (const key of RETIRED_TOP_LEVEL_KEYS) {
    const raw = { [key]: key === 'services' ? { region: 'secret-looking-value' } : 'secret-looking-value' };
    assert.throws(
      () => parseConfig(raw, FILE),
      (e: Error) => e instanceof ConfigError && e.message.includes(`"${key}"`) && /"environments"/.test(e.message) && /config\.example\.json/.test(e.message) && !e.message.includes('secret-looking-value'),
      key,
    );
  }
  // all of them together are listed in one message
  assert.throws(
    () => parseConfig({ devUrl: 'https://dev.example.org', prodUrl: 'https://app.example.org', expectedUser: 'tester@example.org', role: 'user', services: {} }, FILE),
    (e: Error) => RETIRED_TOP_LEVEL_KEYS.every((k) => e.message.includes(`"${k}"`)),
  );
  // having an `environments` block as well does not make them acceptable: the file is ambiguous, so it is refused
  assert.throws(() => parseConfig({ devUrl: 'https://old.example.org', environments: { dev: { url: 'https://new.example.org' } } }, FILE), ConfigError);
  // the same settings under `environments` are fine
  const c = parseConfig({ defaultEnvironment: 'dev', environments: { dev: { url: 'https://dev.example.org', expectedUser: 'tester@example.org', role: 'admin' } } }, FILE);
  assert.deepEqual([c.environments.dev.kind, c.environments.dev.expectedUser, c.environments.dev.role], ['dev', 'tester@example.org', 'admin']);
});

test('resolveEnvironment: E2E_ENV, then defaultEnvironment, then the only one; never guesses between several', () => {
  const c = two();
  assert.equal(resolveEnvironment('prod', c, {}).name, 'prod');
  assert.equal(resolveEnvironment(undefined, c, { E2E_ENV: 'dev' }).name, 'dev');
  assert.equal(resolveEnvironment(undefined, { ...c, defaultEnvironment: 'dev' }, {}).name, 'dev');
  assert.throws(() => resolveEnvironment(undefined, c, {}), /none was chosen/);
  assert.throws(() => resolveEnvironment('nope', c, {}), /Unknown environment "nope"/);
  const one = parseConfig({ environments: { staging: { url: 'https://s.example.org' } } }, FILE);
  assert.equal(resolveEnvironment(undefined, one, {}).name, 'staging');
  assert.equal(resolveEnvironment(undefined, { environments: {} }, {}).name, 'local');
  assert.equal(resolveEnvironment('local', c, {}).kind, 'local');
  assert.throws(() => parseConfig({ defaultEnvironment: 'x', environments: {} }, FILE), /not defined/);
});

test('sessions: one file per environment; automation may only use the -resource file', () => {
  const dev = two().environments.dev;
  assert.equal(automationSessionFile(dev, '/h/.amplify-e2e'), '/h/.amplify-e2e/dev-resource.json');
  assert.equal(personalSessionFile(dev, '/h/.amplify-e2e'), '/h/.amplify-e2e/dev.json');
  assertNotPersonalSession(automationSessionFile(dev, '/h'));
  for (const f of ['/h/dev.json', '/h/prod.json', '/h/local.json', '/h/uni-b-live.json', '/h/config.json']) {
    assert.throws(() => assertNotPersonalSession(f), /Refusing/, f);
  }
});

test('assertEnvUrl: only the chosen environment URL (same origin) is allowed', () => {
  const { dev, prod } = two().environments;
  assertEnvUrl('https://dev.example.org/some/path', dev);
  assert.throws(() => assertEnvUrl(prod.url, dev), /not the configured URL of environment "dev"/);
  assert.throws(() => assertEnvUrl('http://localhost:3000', dev), /Refusing/);
});

const prod = (): Environment => two().environments.prod;
const dev = (): Environment => two().environments.dev;

test('prod policy: read-only by default; only the exact environment name unlocks writes', () => {
  assert.equal(writesAllowed(prod(), {}), false);
  for (const v of ['1', 'true', 'yes', 'dev', 'PROD', 'prod ']) assert.equal(writesAllowed(prod(), { E2E_ALLOW_PROD_WRITES: v }), false, v);
  assert.equal(writesAllowed(prod(), { E2E_ALLOW_PROD_WRITES: 'prod' }), true);
  // The override is per environment: naming another environment does not unlock this one.
  const other = two().environments['uni-b-live'];
  assert.equal(writesAllowed(other, { E2E_ALLOW_PROD_WRITES: 'prod' }), false);
  assert.equal(writesAllowed(other, { E2E_ALLOW_PROD_WRITES: 'uni-b-live' }), true);
  // Non-prod kinds are not restricted.
  assert.equal(writesAllowed(dev(), {}), true);
  assert.equal(writesAllowed({ name: 'local', kind: 'local' }, {}), true);
});

test('prod policy: a test needs @readonly, and any write tag refuses it, unless writes are unlocked', () => {
  assert.equal(refusalFor(prod(), ['@smoke', '@readonly'], {}), undefined);
  assert.match(refusalFor(prod(), ['@smoke', '@costly', '@side-effect'], {})!, /@costly, @side-effect/);
  assert.match(refusalFor(prod(), ['@expensive', '@readonly'], {})!, /@expensive/); // a write tag wins over @readonly
  assert.match(refusalFor(prod(), [], {})!, /not tagged @readonly/); // untagged: fail closed
  assert.match(refusalFor(prod(), ['@chat'], {})!, /not tagged @readonly/);
  assert.equal(refusalFor(prod(), ['@side-effect'], { E2E_ALLOW_PROD_WRITES: 'prod' }), undefined);
  assert.equal(refusalFor(dev(), ['@side-effect', '@costly'], {}), undefined);
  assert.equal(refusalFor(dev(), [], {}), undefined);
});

test('prod policy: the janitor-style guard names the override, and says when it is set to something else', () => {
  assert.throws(() => assertWritesAllowed(prod(), 'delete leftovers (janitor --apply)', {}), /E2E_ALLOW_PROD_WRITES=prod/);
  assert.throws(() => assertWritesAllowed(prod(), 'x', { E2E_ALLOW_PROD_WRITES: '1' }), /is set, but not to "prod"/);
  assertWritesAllowed(prod(), 'x', { E2E_ALLOW_PROD_WRITES: 'prod' });
  assertWritesAllowed(dev(), 'x', {});
});

test('prod needs an expected user (the identity check); dev only warns elsewhere', () => {
  assert.throws(() => assertIdentityGuard(two().environments['uni-b-live']), /no "expectedUser"/);
  assertIdentityGuard(prod());
  assertIdentityGuard({ ...dev(), expectedUser: undefined });
});

test('maskIdentity hides most of an identifier and the banner never prints the full account', () => {
  assert.equal(maskIdentity('tester@example.org'), 'te***@example.org');
  assert.equal(maskIdentity('a@example.org'), 'a***@example.org');
  assert.equal(maskIdentity(undefined), '(none)');
  const lines = describeEnvironment(prod(), {}).join('\n');
  assert.ok(!lines.includes('tester@example.org'));
  assert.match(lines, /environment "prod" \(kind prod\), site app\.example\.org/);
  assert.match(lines, /READ-ONLY/);
  assert.match(describeEnvironment(prod(), { E2E_ALLOW_PROD_WRITES: 'prod' }).join('\n'), /WRITES ENABLED on production/);
  assert.match(describeEnvironment(dev(), {}).join('\n'), /not production/);
});

test('the banner prints once per process tree', () => {
  const vars: NodeJS.ProcessEnv = {};
  const out: string[] = [];
  printBannerOnce(prod(), vars, (l) => out.push(l));
  printBannerOnce(prod(), vars, (l) => out.push(l));
  assert.equal(out.length, 3);
  assert.ok(out.every((l) => l.startsWith('[e2e] ')));
});

test('an old, foreign or hand-made banner marker does not hide the banner', () => {
  const env = { name: 'prod', kind: 'prod' as const };
  const now = Date.now();
  const good = bannerMarker(env, false, now);
  assert.equal(bannerAlreadyPrinted(env, false, good, now + 1000), true);
  assert.equal(bannerAlreadyPrinted(env, false, undefined, now), false);
  assert.equal(bannerAlreadyPrinted(env, false, '1', now), false, 'the old value "1" no longer counts');
  assert.equal(bannerAlreadyPrinted(env, false, 'true', now), false);
  assert.equal(bannerAlreadyPrinted(env, true, good, now), false, 'the write mode changed since it was printed');
  assert.equal(bannerAlreadyPrinted({ name: 'dev', kind: 'dev' }, false, good, now), false, 'another environment');
  assert.equal(bannerAlreadyPrinted({ name: 'prod', kind: 'staging' }, false, good, now), false, 'another kind');
  assert.equal(bannerAlreadyPrinted(env, false, bannerMarker(env, false, now - BANNER_MARKER_MAX_AGE_MS - 1), now), false, 'too old');
  assert.equal(bannerAlreadyPrinted(env, false, bannerMarker(env, false, now + 3_600_000), now), false, 'from the future');
  assert.equal(bannerAlreadyPrinted(env, false, 'v1:prod:prod:r:notanumber', now), false);
});

test('a stale E2E_BANNER_PRINTED=1 from a shell profile does not suppress the banner', () => {
  const vars: NodeJS.ProcessEnv = { E2E_BANNER_PRINTED: '1' };
  const out: string[] = [];
  printBannerOnce(prod(), vars, (l) => out.push(l));
  assert.ok(out.length >= 3);
  assert.match(vars.E2E_BANNER_PRINTED ?? '', /^v1:prod:prod:r:\d+$/);
});

test('the committed example config parses, holds only placeholders and example hosts, and is safe by default', async () => {
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(new URL('../config.example.json', import.meta.url), 'utf8');
  const c = parseConfig(JSON.parse(text), 'config.example.json');
  assert.deepEqual(Object.keys(c.environments), ['dev', 'prod']);
  assert.equal(c.environments.prod.kind, 'prod');
  assert.equal(writesAllowed(c.environments.prod, {}), false);
  for (const url of text.match(/https?:\/\/[^"]+/g) ?? []) assert.match(new URL(url).hostname, /(^|\.)example\.org$/, url);
  assert.ok(!/\b\d{12}\b/.test(text), 'no account ids in the example');
  assert.ok(!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text), 'no email addresses in the example');
});

test('every committed config*.example.json parses in the one layout, holds only placeholders, and treats production as read-only', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('..', import.meta.url);
  const files = readdirSync(dir).filter((f) => /^config(\..+)?\.example\.json$/.test(f)).sort();
  assert.deepEqual(files, ['config.example.json', 'config.minimal.example.json', 'config.multi-environment.example.json']);
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), 'utf8');
    const c = parseConfig(JSON.parse(text), f);
    assert.ok(Object.keys(c.environments).length >= 1, f);
    for (const e of Object.values(c.environments)) {
      assert.equal(writesAllowed(e, {}), e.kind !== 'prod', `${f}: ${e.name}`); // only a prod environment is read-only by default
      assert.match(new URL(e.url).hostname, /(^|\.)example\.org$/, `${f}: ${e.name}`);
    }
    for (const url of text.match(/https?:\/\/[^"]+/g) ?? []) assert.match(new URL(url).hostname, /(^|\.)example\.org$/, `${f}: ${url}`);
    assert.ok(!/\b\d{12}\b/.test(text), `${f}: no account ids`);
    assert.ok(!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text), `${f}: no email addresses`);
  }
  // the multi-environment example shows a custom name that must say its kind, and every environment it names
  const multi = parseConfig(JSON.parse(readFileSync(new URL('config.multi-environment.example.json', dir), 'utf8')), 'multi');
  assert.deepEqual(Object.keys(multi.environments), ['dev', 'staging', 'campus-live']);
  assert.equal(multi.environments['campus-live'].kind, 'prod');
  assert.deepEqual(multi.environments.staging.expectedAreas, ['Library', 'Workflows']);
  assert.equal(resolveEnvironment(undefined, multi, {}).name, 'dev');
  assert.equal(resolveEnvironment('campus-live', multi, {}).name, 'campus-live');
  // and the minimal one needs no E2E_ENV: there is only one environment
  const minimal = parseConfig(JSON.parse(readFileSync(new URL('config.minimal.example.json', dir), 'utf8')), 'minimal');
  assert.equal(resolveEnvironment(undefined, minimal, {}).name, 'dev');
});

const cfgWith = (extra: Record<string, unknown> = {}) =>
  parseConfig(
    {
      environments: {
        dev: { url: 'https://dev.example.org', kind: 'dev' },
        live: { url: 'https://app.example.org', kind: 'prod', expectedUser: 'tester@example.org' },
        ...extra,
      },
    },
    FILE,
  );

test('effectiveEnvironment: the strictest environment owning the URL applies, and an unknown URL is refused', () => {
  const cfg = cfgWith();
  const dev = cfg.environments.dev;
  assert.equal(effectiveEnvironment(undefined, dev, cfg).name, 'dev');
  assert.equal(effectiveEnvironment('https://dev.example.org/some/path', dev, cfg).name, 'dev');
  // a page that would open production while the selected environment is dev gets production's policy
  assert.equal(effectiveEnvironment('https://app.example.org', dev, cfg).kind, 'prod');
  assert.equal(effectiveEnvironment('http://localhost:3000', dev, cfg).kind, 'local');
  assert.throws(() => effectiveEnvironment('https://unknown.example.org', dev, cfg), /neither the URL of environment "dev"/);
  // two environments on one origin: production wins, whichever of them is selected (a hand-built config: parseConfig refuses this, see below)
  const sharedOrigin = (url: string) => ({ ...cfg, environments: { ...cfg.environments, writable: { name: 'writable', url, kind: 'dev' as const, role: 'user' as const } } });
  const shared = sharedOrigin('https://app.example.org');
  assert.equal(effectiveEnvironment('https://app.example.org', shared.environments.writable, shared).kind, 'prod', 'the SELECTED writable environment must not win on a production origin');
  assert.equal(effectiveEnvironment('https://app.example.org', shared.environments.writable, shared).name, 'live');
  assert.equal(effectiveEnvironment('https://APP.example.org:443/x', shared.environments.writable, shared).kind, 'prod');
  // other spellings of the production site are production too, never "unknown"
  for (const spelling of ['https://app.example.org.', 'http://app.example.org', 'https://app.example.org:8443', 'https://u:p@app.example.org/x', 'HTTPS://App.Example.ORG']) {
    assert.equal(effectiveEnvironment(spelling, dev, cfg).kind, 'prod', spelling);
  }
  assert.equal(siteOf('https://App.Example.org.:443/p?q#f'), 'app.example.org');
});

test('a config with two environments on one site but different kinds is refused at load', () => {
  assert.throws(
    () => parseConfig({ environments: { dev: { url: 'https://app.example.org', kind: 'dev' }, prod: { url: 'https://app.example.org/', kind: 'prod', expectedUser: 'x' } } }, FILE),
    /name the same site \(host\) but have different kinds/,
  );
  // the same kind on one site is fine (two accounts of one dev site), and so are different sites
  assert.doesNotThrow(() => parseConfig({ environments: { a: { url: 'https://x.example.org', kind: 'dev' }, b: { url: 'https://x.example.org', kind: 'dev' } } }, FILE));
  assert.doesNotThrow(() => parseConfig({ environments: { a: { url: 'https://x.example.org', kind: 'dev' }, b: { url: 'https://y.example.org', kind: 'prod' } } }, FILE));
  // scheme, port, case, user info, path and a trailing dot do not make a different site
  for (const other of ['https://app.example.org.', 'http://app.example.org', 'https://APP.example.org:8443/x', 'https://u:p@app.example.org', 'https://app.example.org..']) {
    assert.throws(
      () => parseConfig({ environments: { dev: { url: 'https://app.example.org', kind: 'dev' }, prod: { url: other, kind: 'prod', expectedUser: 'x' } } }, FILE),
      /name the same site/,
      other,
    );
  }
});

test('refusal follows the effective environment: a writable name that opens production is refused', () => {
  const cfg = cfgWith();
  const env = effectiveEnvironment('https://app.example.org', cfg.environments.dev, cfg);
  assert.match(refusalFor(env, ['@side-effect'], {}) ?? '', /@side-effect/);
  assert.match(refusalFor(env, [], {}) ?? '', /not tagged @readonly/);
  assert.equal(refusalFor(env, ['@readonly'], {}), undefined);
});

test('resolveSessionFile: pipeline runs always use the automation session; E2E_SESSION is a plain name, manual only', () => {
  const env = { name: 'live' };
  const dir = '/d';
  assert.equal(resolveSessionFile(env, true, { E2E_SESSION: 'dev-resource' }, dir), '/d/live-resource.json');
  assert.equal(resolveSessionFile(env, true, {}, dir), '/d/live-resource.json');
  assert.equal(resolveSessionFile(env, false, {}, dir), '/d/live.json');
  assert.equal(resolveSessionFile(env, false, { E2E_SESSION: 'mine' }, dir), '/d/mine.json');
  for (const bad of ['../x', 'a/b', '..', 'x/../y', '.hidden', '/abs']) assert.throws(() => resolveSessionFile(env, false, { E2E_SESSION: bad }, dir), /plain session name/, bad);
});

test('a name that suggests production but is not kind prod is warned about in the banner', () => {
  assert.match(nameKindWarning({ name: 'production', kind: 'dev' }) ?? '', /suggests production/);
  assert.match(nameKindWarning({ name: 'uni-live', kind: 'staging' }) ?? '', /treated as writable/);
  assert.equal(nameKindWarning({ name: 'prod', kind: 'prod' }), undefined);
  assert.equal(nameKindWarning({ name: 'dev', kind: 'dev' }), undefined);
  const env = cfgWith({ production: { url: 'https://p.example.org', kind: 'dev' } }).environments.production;
  assert.ok(describeEnvironment(env, {}).some((l) => l.includes('WARNING')));
});

test('expectedAreas / expectedSections are optional lists of names', () => {
  const ok = cfgWith({ x: { url: 'https://x.example.org', kind: 'dev', expectedAreas: ['Library'], expectedSections: ['Skills'] } });
  assert.deepEqual([ok.environments.x.expectedAreas, ok.environments.x.expectedSections], [['Library'], ['Skills']]);
  assert.equal(ok.environments.dev.expectedAreas, undefined);
  assert.throws(() => cfgWith({ x: { url: 'https://x.example.org', kind: 'dev', expectedAreas: 'Library' } }), ConfigError);
  assert.throws(() => cfgWith({ x: { url: 'https://x.example.org', kind: 'dev', expectedAreas: [''] } }), ConfigError);
});
