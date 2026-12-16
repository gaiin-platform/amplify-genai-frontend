import { WRITE_TAGS_PATTERN } from '../config.ts';

/** Pure decisions for `npm run verify`: flags, test selection, which secrets to hunt for, which old runs to drop. */

export interface Flags {
  ui: boolean;
  services: boolean;
  smoke: boolean;
  skipCostly: boolean;
  noGate: boolean;
  grep?: string;
  capUsd: number;
}

export const USAGE = `npm run verify -- [--ui | --services] [--smoke] [--skip-costly] [--no-gate] [--grep TEXT] [--cap USD]

  --ui            only the browser/API tests (no services half)
  --services      only the backend checks (no browser)
  --smoke         only the smoke tier (about 3 minutes with the services half, one tiny model call)
  --skip-costly   skip every test that calls a model (same as --grep-invert @costly)
  --no-gate       run the UI half even if a critical backend check failed
  --grep TEXT     only tests whose title or tags match TEXT (a tag looks like @models)
  --cap USD       abort if the estimated or measured model spend passes this (default 2)`;

export function parseFlags(argv: string[]): Flags {
  const f: Flags = { ui: true, services: true, smoke: false, skipCostly: false, noGate: false, capUsd: 2 };
  let onlyUi = false;
  let onlyServices = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--ui': onlyUi = true; break;
      case '--services': onlyServices = true; break;
      case '--smoke': f.smoke = true; break;
      case '--skip-costly': f.skipCostly = true; break;
      case '--no-gate': f.noGate = true; break;
      case '--grep': {
        const v = argv[++i];
        if (!v || v.startsWith('--')) throw new Error('--grep needs a value');
        f.grep = v;
        break;
      }
      case '--cap': {
        const n = Number(argv[++i]);
        if (!Number.isFinite(n) || n <= 0) throw new Error('--cap needs a positive number of US dollars');
        f.capUsd = n;
        break;
      }
      default:
        throw new Error(`Unknown flag "${a}".\n${USAGE}`);
    }
  }
  if (onlyUi && onlyServices) throw new Error('--ui and --services cannot be combined (leave both off to run both halves).');
  if (f.smoke && f.grep) throw new Error('--smoke and --grep cannot be combined; use one.');
  f.ui = !onlyServices;
  f.services = !onlyUi;
  if (onlyServices && (f.smoke || f.skipCostly || f.grep)) throw new Error('--smoke, --skip-costly and --grep select UI tests, so they do nothing with --services.');
  return f;
}

/**
 * Playwright selection arguments for these flags. The tag of the smoke tier is @smoke. On a read-only environment
 * (production without the write override) the selection is narrowed to @readonly tests and every write tag is excluded.
 * Playwright ANDs a command-line --grep with the config's own filter, so the config alone already cannot be widened;
 * stating it here as well keeps the plan (and the spend ceiling computed from it) honest.
 */
export function selectionArgs(f: Flags, readOnly = false): string[] {
  const args: string[] = [];
  if (f.smoke) args.push('--grep', '@smoke');
  else if (f.grep) args.push('--grep', f.grep);
  else if (readOnly) args.push('--grep', '@readonly');
  if (readOnly) args.push('--grep-invert', WRITE_TAGS_PATTERN);
  else if (f.skipCostly) args.push('--grep-invert', '@costly');
  return args;
}

/** The flags as the user typed them, for the report header. */
export const describeFlags = (f: Flags): string[] => [
  ...(f.ui && !f.services ? ['--ui'] : []),
  ...(f.services && !f.ui ? ['--services'] : []),
  ...(f.smoke ? ['--smoke'] : []),
  ...(f.skipCostly ? ['--skip-costly'] : []),
  ...(f.noGate ? ['--no-gate'] : []),
  ...(f.grep ? ['--grep', JSON.stringify(f.grep)] : []),
  ...(f.capUsd !== 2 ? ['--cap', String(f.capUsd)] : []),
];

export const hasAwsCredentials = (env: NodeJS.ProcessEnv): boolean => !!(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY && env.AWS_SESSION_TOKEN);

/**
 * The real secret values to hunt for in artifacts: auth-looking cookie values from the session, the account password,
 * and the AWS secret values. Cookie values that are plain settings (a URL, "new") are NOT secrets and are left out,
 * otherwise ordinary text in a report would be flagged.
 */
export function secretsToHunt(session: { cookies?: { name: string; value: string }[] } | undefined, password: string | undefined, env: NodeJS.ProcessEnv): string[] {
  const out: string[] = [];
  for (const c of session?.cookies ?? []) if (/token|session|csrf|secret|auth/i.test(c.name) && !/callback-url/i.test(c.name) && c.value.length >= 16) out.push(c.value);
  if (password && password.length >= 8) out.push(password);
  for (const k of ['AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN']) if (env[k] && env[k]!.length >= 16) out.push(env[k]!);
  return [...new Set(out)];
}

const RUN_DIR_RE = /^(e2e-\d{8}-[0-9a-f]{4}|services-\d{8}-\d{6})$/;

/** Which run folders to delete so that only the newest `keep` remain. Never the current one, never anything else. */
export function runsToDelete(dirs: { name: string; mtimeMs: number }[], keep: number, currentRunId: string): string[] {
  const runs = dirs.filter((d) => RUN_DIR_RE.test(d.name)).sort((a, b) => b.mtimeMs - a.mtimeMs);
  const kept = new Set(runs.slice(0, keep).map((d) => d.name));
  kept.add(currentRunId);
  return runs.filter((d) => !kept.has(d.name)).map((d) => d.name);
}

/**
 * The janitor arguments `verify` uses before the UI half. On a read-only environment (production without the override) it only
 * CHECKS for leftovers; it never deletes. Elsewhere it removes leftovers of earlier runs (the run lock keeps two writing runs apart).
 */
export const preflightJanitorArgs = (readOnly: boolean): string[] => (readOnly ? ['--check'] : ['--apply']);

/** After the UI half: delete only what THIS run created, or nothing at all (undefined) on a read-only environment. */
export const cleanupJanitorArgs = (readOnly: boolean, runId: string): string[] | undefined => (readOnly ? undefined : ['--apply', '--run', runId]);
