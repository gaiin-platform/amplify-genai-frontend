import { parseFeatureAnnotation } from '../coverage/inventory.ts';
import type { TestRef } from '../coverage/types.ts';
import { createRedactor } from '../redact.ts';
import type { CostNote, Outcome, ServicesRun, UiTest } from './types.ts';

const redact = createRedactor([]);
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;
const tidy = (s: string, max = 600) => redact(s.replace(ANSI, '')).replace(/\s+\n/g, '\n').trim().slice(0, max);

interface PwAnnotation {
  type: string;
  description?: string;
}
interface PwResult {
  status: string;
  retry: number;
  duration: number;
  error?: { message?: string };
  attachments?: { name: string; path?: string }[];
}
interface PwTest {
  annotations?: PwAnnotation[];
  status?: string;
  results: PwResult[];
}
interface PwSpec {
  title: string;
  file: string;
  line: number;
  tags?: string[];
  tests: PwTest[];
}
interface PwSuite {
  specs?: PwSpec[];
  suites?: PwSuite[];
}

function* specsOf(s: PwSuite): Generator<PwSpec> {
  for (const sp of s.specs ?? []) yield sp;
  for (const c of s.suites ?? []) yield* specsOf(c);
}

function outcomeOf(t: PwTest): Outcome {
  const last = t.results[t.results.length - 1];
  if (t.status === 'skipped' || last?.status === 'skipped') return 'skipped';
  if (t.status === 'flaky') return 'flaky';
  if (t.status === 'expected') return t.results.length > 1 ? 'flaky' : 'passed';
  return last?.status === 'passed' ? 'flaky' : 'failed';
}

const annotation = (t: PwTest, type: string): string | undefined => t.annotations?.find((a) => a.type === type)?.description;
const featuresOf = (t: PwTest) => (t.annotations ?? []).filter((a) => a.type === 'feature' && a.description).map((a) => parseFeatureAnnotation(a.description as string));

/** Turn Playwright's JSON report into our flat list. `runDir` is used to make attachment paths relative. */
export function parseUi(json: { suites?: PwSuite[] }, runDir?: string): UiTest[] {
  const out: UiTest[] = [];
  for (const root of json.suites ?? []) {
    for (const sp of specsOf(root)) {
      for (const t of sp.tests) {
        const outcome = outcomeOf(t);
        const failing = [...t.results].reverse().find((r) => r.status !== 'passed' && r.status !== 'skipped');
        let cost: CostNote | undefined;
        try {
          const raw = annotation(t, 'cost');
          if (raw) cost = JSON.parse(raw) as CostNote;
        } catch {
          /* malformed note: leave cost unset rather than guess */
        }
        const rel = (p: string) => (runDir && p.startsWith(runDir) ? p.slice(runDir.length).replace(/^[\\/]/, '') : p);
        out.push({
          title: sp.title,
          file: sp.file,
          line: sp.line,
          tags: (sp.tags ?? []).map((x) => `@${x}`),
          svc: (t.annotations ?? []).filter((a) => a.type === 'svc' && a.description).map((a) => a.description as string),
          features: featuresOf(t),
          outcome,
          attempts: t.results.length,
          durationMs: t.results.reduce((n, r) => n + (r.duration || 0), 0),
          skipReason: outcome === 'skipped' ? annotation(t, 'skip') ?? 'skipped (no reason recorded)' : undefined,
          error: outcome === 'failed' || outcome === 'flaky' ? tidy(failing?.error?.message ?? '(no error text)') : undefined,
          cost,
          cleanupFailed: annotation(t, 'cleanup-failed'),
          whatThePageShowed: annotation(t, 'what-the-page-showed') ? tidy(annotation(t, 'what-the-page-showed') as string, 400) : undefined,
          attachments: (failing?.attachments ?? [])
            .filter((a) => a.path && /trace|screenshot|error-context/.test(a.name))
            .map((a) => ({ name: a.name, path: rel(a.path as string) })),
        });
      }
    }
  }
  return out;
}

export function parseServices(json: unknown): ServicesRun {
  const j = json as ServicesRun;
  if (!j || !Array.isArray(j.results) || !j.meta) throw new Error('services.json does not look like a services result file');
  return j;
}

/** The tests a `playwright test --list --reporter=json` run says it would execute. */
export function parsePlanned(json: { suites?: PwSuite[] }): { title: string; tags: string[] }[] {
  const out: { title: string; tags: string[] }[] = [];
  for (const root of json.suites ?? []) for (const sp of specsOf(root)) out.push({ title: sp.title, tags: (sp.tags ?? []).map((x) => `@${x}`) });
  return out;
}

/** Every test a `--list` run would execute, with the features each says it covers (for the coverage table). */
export function parseTestRefs(json: { suites?: PwSuite[] }): TestRef[] {
  const out: TestRef[] = [];
  for (const root of json.suites ?? []) {
    for (const sp of specsOf(root)) {
      for (const t of sp.tests) out.push({ title: sp.title, file: sp.file, tags: (sp.tags ?? []).map((x) => `@${x}`), features: featuresOf(t) });
    }
  }
  return out;
}

/** The same shape, from a finished run, with each test's outcome. */
export const testRefsFromRun = (ui: { title: string; file: string; tags: string[]; features: TestRef['features']; outcome: TestRef['outcome'] }[]): TestRef[] =>
  ui.map((t) => ({ title: t.title, file: t.file, tags: t.tags, features: t.features, outcome: t.outcome }));
