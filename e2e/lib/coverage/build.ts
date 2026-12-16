/** Shared by `npm run coverage` and `verify`: join the inventory, the sources, the listed tests and (when there is a run) its results. */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseTestRefs } from '../report/parse.ts';
import type { ServiceResult, UiTest } from '../report/types.ts';
import { computeCoverage } from './compute.ts';
import { loadInventory } from './inventory.ts';
import { scanSources } from './sources.ts';
import type { CoverageResult, TestRef } from './types.ts';

export function buildCoverage(args: { e2eDir: string; listJson: unknown; ui?: UiTest[]; services?: ServiceResult[] }): CoverageResult {
  const { e2eDir } = args;
  const inventory = loadInventory(join(e2eDir, 'coverage', 'features.json'));
  const manifest = JSON.parse(readFileSync(join(e2eDir, 'services', 'manifest.json'), 'utf8'));
  const { sources, problems: scanProblems } = scanSources(resolve(e2eDir, '..'), manifest);

  let tests: TestRef[] = parseTestRefs(args.listJson as Parameters<typeof parseTestRefs>[0]);
  if (args.ui) {
    const outcome = new Map(args.ui.map((t) => [`${t.file}::${t.title}`, t.outcome]));
    tests = tests.map((t) => ({ ...t, outcome: outcome.get(`${t.file}::${t.title}`) }));
  }
  const result = computeCoverage({ inventory, sources, tests, services: args.services, ran: !!args.ui });
  result.problems.unshift(...scanProblems);
  if (args.ui) {
    // A test that ran but was not in the list (or the reverse) would silently drop out of "last result".
    const listed = new Set(tests.map((t) => `${t.file}::${t.title}`));
    const missing = args.ui.filter((t) => !listed.has(`${t.file}::${t.title}`));
    if (missing.length) result.problems.push(`${missing.length} test(s) in the run's results were not in the test list, so their last result is not in this table (first: "${missing[0].title}")`);
  }
  return result;
}
