import { parseFeatureAnnotation, validateInventory } from './inventory.ts';
import type { Cell, CoverageResult, Depth, FeatureDef, Inventory, Row, Sources, TestRef } from './types.ts';

interface SvcResult {
  id: string;
  status: string;
}

const isApiTest = (t: TestRef) => /(^|[\\/])api[\\/]/.test(t.file);
const RANK: Record<Depth, number> = { loads: 0, reads: 1, flow: 2 };

function cell(tests: { depth: Depth | null; outcome?: string }[]): Cell {
  if (!tests.length) return { tests: 0, depth: null, summary: '-' };
  const depths = tests.map((t) => t.depth).filter((d): d is Depth => !!d);
  const depth = depths.length ? depths.reduce((a, b) => (RANK[b] > RANK[a] ? b : a)) : null;
  return { tests: tests.length, depth, summary: `${depth ?? 'unspecified'} (${tests.length})` };
}

/** Which services-half checks look at a route group's service: its edge probe, its infra checks and its drift rows. */
const servicesOf = (group: string) => group.split(':')[0];

function lastResult(tests: TestRef[], svc: SvcResult[], hasRun: boolean): string {
  if (!hasRun) return 'not run';
  const outcomes = tests.map((t) => t.outcome).filter(Boolean) as string[];
  if (!outcomes.length) return tests.length ? 'not run' : '-';
  if (outcomes.includes('failed')) return 'FAILED';
  if (outcomes.includes('flaky')) return 'flaky';
  if (outcomes.every((o) => o === 'skipped')) return 'skipped';
  const bad = svc.some((s) => s.status === 'FAIL');
  return bad ? 'passed (a services check is red)' : 'passed';
}

/**
 * Join the inventory with the tests that name each feature, the services checks, and what the sources say exists.
 * `problems` is everything that makes the table untrustworthy: a test naming an unknown feature, a flag or route
 * group nobody claims, a claim of something that is gone.
 */
export function computeCoverage(args: {
  inventory: Inventory;
  sources: Sources;
  tests: TestRef[];
  /** Results of the services half, when it ran. */
  services?: SvcResult[];
  /** True when `tests` carry outcomes from a real run. */
  ran?: boolean;
}): CoverageResult {
  const { inventory, sources, tests } = args;
  const problems = validateInventory(inventory);
  const byId = new Map<string, FeatureDef>(inventory.features.map((f) => [f.id, f]));

  // ---- tests naming features
  const forFeature = new Map<string, TestRef[]>();
  for (const t of tests) {
    for (const a of t.features) {
      if (!byId.has(a.id)) {
        problems.push(`test "${t.title}" (${t.file}) names the feature "${a.raw}", which is not in the inventory`);
        continue;
      }
      if (!a.depth) problems.push(`test "${t.title}" (${t.file}): feature "${a.raw}" needs a depth, one of loads, reads, flow (for example "${a.id}@flow")`);
      (forFeature.get(a.id) ?? forFeature.set(a.id, []).get(a.id)!).push(t);
    }
  }

  // ---- claims against the sources
  const claimed = (pick: (f: FeatureDef) => string[] | undefined) => new Set(inventory.features.flatMap((f) => pick(f) ?? []));
  const compare = (kind: string, exists: string[], claims: Set<string>, ignored: Record<string, string> = {}, alsoKnown: string[] = []) => {
    const known = new Set([...exists, ...alsoKnown]);
    for (const x of [...known].sort()) if (!claims.has(x) && !(x in ignored)) problems.push(`${kind} "${x}" exists but no feature claims it (add it to a feature${kind === 'route group' ? ', or to ignoredRoutes with a reason' : kind === 'feature flag' ? ', or to ignoredFlags with a reason' : ''})`);
    for (const x of [...claims].sort()) if (!known.has(x)) problems.push(`a feature claims ${kind} "${x}", which no longer exists in the sources`);
  };
  compare('feature flag', sources.flags, claimed((f) => f.flags), inventory.ignoredFlags, inventory.flagsSeenInAccount);
  compare('settings section', sources.settings, claimed((f) => f.settings));
  compare('sidebar view', sources.views, claimed((f) => f.views));
  compare('route group', sources.routeGroups, claimed((f) => f.routes), inventory.ignoredRoutes);

  // ---- rows
  const svc = args.services ?? [];
  const rows: Row[] = inventory.features.map((feature) => {
    const named = forFeature.get(feature.id) ?? [];
    const ui = named.filter((t) => !isApiTest(t));
    const api = named.filter(isApiTest);
    const depthOf = (list: TestRef[]) => list.map((t) => t.features.find((a) => a.id === feature.id)?.depth ?? null);
    const uiCell = cell(ui.map((t, i) => ({ depth: depthOf(ui)[i] })));
    const apiCell = cell(api.map((t, i) => ({ depth: depthOf(api)[i] })));

    const suffixes = [...new Set((feature.routes ?? []).map(servicesOf))];
    const ids = svc.filter((s) => suffixes.some((x) => s.id === `edge.api.${x}` || s.id === `drift.backend.${x}` || s.id.startsWith(`infra.lambdas.${x}`) || s.id === `infra.stack.${x}` || s.id.startsWith(`infra.tables.${x}`))).map((s) => s.id);
    const edgeOnly = suffixes.length > 0 && ids.every((i) => i.startsWith('edge.'));
    const services = {
      ids,
      summary: !suffixes.length ? '-' : !args.services ? `${suffixes.length} service(s), not run` : ids.length ? `${ids.length} check(s)${edgeOnly ? ' (reachability only)' : ''}` : 'no check ran',
    };

    const hasTests = named.length > 0;
    const status: Row['status'] = hasTests ? 'tested' : feature.exempt ? 'not automated' : suffixes.length ? 'services only' : 'none';
    if (hasTests && feature.exempt) problems.push(`feature "${feature.id}" is marked exempt ("${feature.exempt}") but a test names it`);
    const note = feature.exempt ?? feature.notes ?? '';
    return { feature, ui: uiCell, api: apiCell, services, last: lastResult(named, svc.filter((s) => ids.includes(s.id)), !!args.ran), status, note };
  });

  const count = (s: Row['status']) => rows.filter((r) => r.status === s).length;
  return { rows, problems, totals: { features: rows.length, tested: count('tested'), servicesOnly: count('services only'), none: count('none'), notAutomated: count('not automated') } };
}

export { parseFeatureAnnotation };
