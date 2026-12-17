import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeCoverage } from './compute.ts';
import { loadInventory, parseFeatureAnnotation, validateInventory } from './inventory.ts';
import { flagsInSource, routeGroupsOf, scanSources, settingsInSource, viewsInSource } from './sources.ts';
import type { FeatureDef, Inventory, Sources, TestRef } from './types.ts';

const feat = (id: string, extra: Partial<FeatureDef> = {}): FeatureDef => ({ id, name: id, category: 'Chat', ...extra });
const inv = (features: FeatureDef[], extra: Partial<Inventory> = {}): Inventory => ({ categories: ['Chat'], ignoredFlags: {}, ignoredRoutes: {}, flagsSeenInAccount: [], features, ...extra });
const src = (extra: Partial<Sources> = {}): Sources => ({ flags: [], settings: [], views: [], routeGroups: [], ...extra });
const t = (title: string, file: string, ...refs: string[]): TestRef => ({ title, file, tags: [], features: refs.map(parseFeatureAnnotation) });

test('annotations parse to id and depth; an unknown or missing depth is kept as null so it can be named', () => {
  assert.deepEqual(parseFeatureAnnotation('chat.stop@flow'), { id: 'chat.stop', depth: 'flow', raw: 'chat.stop@flow' });
  assert.equal(parseFeatureAnnotation('chat.stop').depth, null);
  assert.equal(parseFeatureAnnotation('chat.stop@deep').depth, null);
});

test('flags are read from dot, optional-chaining and bracket access, never from comments or look-alikes', () => {
  const text = [
    'if (featureFlags.mcp && featureFlags?.skills) {}',
    "const a = featureFlags['createAstAdminGroups'];",
    ' * Anything gated with a bare `featureFlags.x` disappears',
    '// featureFlags.commentedOut',
    'const b = myfeatureFlags.notThis; const c = featureFlagsX.alsoNot;',
  ].join('\n');
  assert.deepEqual(flagsInSource(text).sort(), ['createAstAdminGroups', 'mcp', 'skills']);
});

test('settings sections and sidebar views are read from the modal and sidebar layouts', () => {
  const modal = "items: [\n { id: 'general', label: 'General', Icon: IconSettings },\n { id: 'apikeys', label: 'API Access', Icon: IconKey },\n]\nconst x = { id: 'notNav', label: 'No icon' };";
  assert.deepEqual(settingsInSource(modal), ['general', 'apikeys']);
  const sidebar = "const navItems: NavItem[] = ([\n { label: 'Chats', icon: A },\n { label: 'Assistants', icon: B },\n  ]).filter(Boolean);\nconst other = { label: 'Not a nav item' };";
  assert.deepEqual(viewsInSource(sidebar), ['Chats', 'Assistants']);
  assert.deepEqual(viewsInSource('no nav here'), []);
});

test('route groups are service plus first path segment', () => {
  assert.deepEqual(routeGroupsOf({ routes: [{ service: 'lambda', path: '/state/settings/get' }, { service: 'lambda', path: '/state/accounts/get' }, { service: 'api', path: 'apiKeys/keys/get' }] }), ['api:/apiKeys', 'lambda:/state']);
});

test('a scan that finds nothing is itself a problem, so an empty scan can never make every check pass', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cov-'));
  try {
    const { problems } = scanSources(dir, { routes: [] });
    assert.equal(problems.length, 4);
    assert.match(problems.join('\n'), /flag scan found only 0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('inventory structure: duplicate ids, unknown categories, bad ids and bad route claims are reported', () => {
  const bad = inv([feat('chat.a'), feat('chat.a'), feat('nodot'), feat('chat.b', { category: 'Nope' }), feat('chat.c', { routes: ['lambda/state'] }), feat('chat.d', { exempt: ' ' })]);
  const p = validateInventory(bad).join('\n');
  assert.match(p, /appears twice/);
  assert.match(p, /must look like "area.thing"/);
  assert.match(p, /category "Nope"/);
  assert.match(p, /route "lambda\/state"/);
  assert.match(p, /exempt without a reason/);
  assert.deepEqual(validateInventory(inv([feat('chat.a')])), []);
});

test('a test that names a feature that is not in the inventory, or names it without a depth, is a problem', () => {
  const r = computeCoverage({ inventory: inv([feat('chat.stop')]), sources: src(), tests: [t('x', 'tests/a.spec.ts', 'chat.stopp@flow'), t('y', 'tests/a.spec.ts', 'chat.stop')] });
  assert.match(r.problems.join('\n'), /"chat.stopp@flow", which is not in the inventory/);
  assert.match(r.problems.join('\n'), /needs a depth/);
});

test('a flag, settings section, view or route group that exists but is claimed by no feature is a problem; ignoring one needs a reason', () => {
  const sources = src({ flags: ['mcp', 'seasonal'], settings: ['skills'], views: ['Chats'], routeGroups: ['lambda:/chat'] });
  const r = computeCoverage({ inventory: inv([feat('chat.a')], { ignoredFlags: { seasonal: 'a theme, not a feature' } }), sources, tests: [] });
  const p = r.problems.join('\n');
  assert.match(p, /feature flag "mcp" exists but no feature claims it/);
  assert.match(p, /settings section "skills"/);
  assert.match(p, /sidebar view "Chats"/);
  assert.match(p, /route group "lambda:\/chat"/);
  assert.doesNotMatch(p, /"seasonal"/);
});

test('a claim of something that no longer exists is a problem (a renamed flag, a removed route)', () => {
  const r = computeCoverage({ inventory: inv([feat('chat.a', { flags: ['gone'], routes: ['lambda:/old'], settings: ['nope'], views: ['Missing'] })]), sources: src(), tests: [] });
  const p = r.problems.join('\n');
  for (const k of ['feature flag "gone"', 'route group "lambda:/old"', 'settings section "nope"', 'sidebar view "Missing"']) assert.ok(p.includes(k), k);
});

test('flags the account sees count as existing even when the code scan misses them', () => {
  const ok = computeCoverage({ inventory: inv([feat('chat.a', { flags: ['market'] })], { flagsSeenInAccount: ['market'] }), sources: src(), tests: [] });
  assert.deepEqual(ok.problems, []);
  const unclaimed = computeCoverage({ inventory: inv([feat('chat.a')], { flagsSeenInAccount: ['market'] }), sources: src(), tests: [] });
  assert.match(unclaimed.problems.join('\n'), /feature flag "market" exists but no feature claims it/);
});

test('status: tested, services only, none, and not automated; a feature that is exempt AND tested is flagged', () => {
  const features = [feat('a.one'), feat('a.two', { routes: ['lambda:/chat'] }), feat('a.three'), feat('a.four', { exempt: 'opens OAuth pages' }), feat('a.five', { exempt: 'never' })];
  const r = computeCoverage({ inventory: inv(features), sources: src({ routeGroups: ['lambda:/chat'] }), tests: [t('x', 'tests/a.spec.ts', 'a.one@flow', 'a.five@flow')] });
  const s = Object.fromEntries(r.rows.map((x) => [x.feature.id, x.status]));
  assert.deepEqual(s, { 'a.one': 'tested', 'a.two': 'services only', 'a.three': 'none', 'a.four': 'not automated', 'a.five': 'tested' });
  assert.match(r.problems.join('\n'), /"a.five" is marked exempt .* but a test names it/);
  assert.deepEqual(r.totals, { features: 5, tested: 2, servicesOnly: 1, none: 1, notAutomated: 1 });
});

test('UI and API tests are told apart by folder, and a cell shows the deepest depth', () => {
  const r = computeCoverage({ inventory: inv([feat('a.one')]), sources: src(), tests: [t('ui1', 'chat/chat.spec.ts', 'a.one@loads'), t('ui2', 'chat/chat.spec.ts', 'a.one@flow'), t('api1', 'api/authenticated.spec.ts', 'a.one@reads')] });
  assert.equal(r.rows[0].ui.summary, 'flow (2)');
  assert.equal(r.rows[0].api.summary, 'reads (1)');
});

test('backend checks: matched by the service behind the feature, and labelled reachability only when only the edge probe looked', () => {
  const features = [feat('a.one', { routes: ['lambda:/chat'] })];
  const edgeOnly = computeCoverage({ inventory: inv(features), sources: src({ routeGroups: ['lambda:/chat'] }), tests: [], services: [{ id: 'edge.api.lambda', status: 'PASS' }, { id: 'edge.api.admin', status: 'PASS' }] });
  assert.match(edgeOnly.rows[0].services.summary, /1 check\(s\) \(reachability only\)/);
  const deeper = computeCoverage({ inventory: inv(features), sources: src({ routeGroups: ['lambda:/chat'] }), tests: [], services: [{ id: 'edge.api.lambda', status: 'PASS' }, { id: 'infra.lambdas.lambda', status: 'PASS' }, { id: 'drift.backend.lambda', status: 'WARN' }] });
  assert.equal(deeper.rows[0].services.summary, '3 check(s)');
  const none = computeCoverage({ inventory: inv(features), sources: src({ routeGroups: ['lambda:/chat'] }), tests: [], services: [] });
  assert.equal(none.rows[0].services.summary, 'no check ran');
});

test('last result: failed beats flaky beats passed; all skipped says skipped; a red backend check is mentioned; no run says so', () => {
  const run = (...outcomes: ('passed' | 'failed' | 'flaky' | 'skipped')[]) =>
    computeCoverage({ inventory: inv([feat('a.one')]), sources: src(), ran: true, tests: outcomes.map((o, i) => ({ ...t(`t${i}`, 'x.spec.ts', 'a.one@flow'), outcome: o })) }).rows[0].last;
  assert.equal(run('passed', 'failed', 'flaky'), 'FAILED');
  assert.equal(run('passed', 'flaky'), 'flaky');
  assert.equal(run('passed', 'skipped'), 'passed');
  assert.equal(run('skipped', 'skipped'), 'skipped');
  assert.equal(computeCoverage({ inventory: inv([feat('a.one')]), sources: src(), tests: [t('t', 'x.spec.ts', 'a.one@flow')] }).rows[0].last, 'not run');
});

// ---- the real inventory against the real sources: the same check `npm run coverage -- --check` makes, minus the tests
test('the real inventory claims every flag, settings section, sidebar view and route group the real sources have', () => {
  const e2e = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const inventory = loadInventory(join(e2e, 'coverage', 'features.json'));
  const manifest = JSON.parse(readFileSync(join(e2e, 'services', 'manifest.json'), 'utf8'));
  const { sources, problems: scanProblems } = scanSources(resolve(e2e, '..'), manifest);
  assert.deepEqual(scanProblems, []);
  assert.ok(sources.flags.length > 30 && sources.settings.length >= 9 && sources.views.length >= 6 && sources.routeGroups.length >= 30, JSON.stringify({ f: sources.flags.length, s: sources.settings.length, v: sources.views.length, r: sources.routeGroups.length }));
  const r = computeCoverage({ inventory, sources, tests: [] });
  assert.deepEqual(r.problems, []);
});

test('a fake repo with a new flag nobody claimed fails the same check (the table cannot silently drift)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cov-'));
  try {
    const write = (rel: string, body: string) => {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), body);
    };
    write('components/a.tsx', Array.from({ length: 12 }, (_, i) => `featureFlags.flag${i};`).join('\n') + '\nfeatureFlags.brandNew;');
    const sources = scanSources(dir, { routes: [] }).sources;
    assert.ok(sources.flags.includes('brandNew'));
    const claimed = Array.from({ length: 12 }, (_, i) => `flag${i}`);
    const r = computeCoverage({ inventory: inv([feat('chat.a', { flags: claimed })]), sources, tests: [] });
    assert.match(r.problems.join('\n'), /feature flag "brandNew" exists but no feature claims it/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
