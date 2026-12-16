/**
 * Where things live, how an environment is described, and the safety guards that depend on it.
 *
 * Non-secret local settings live in ~/.amplify-e2e/config.json (never in the repo, which holds no URLs or ids).
 * See config.example.json for the shape:
 *
 *   {
 *     "defaultEnvironment": "dev",                      // optional
 *     "environments": {
 *       "dev":  { "url": "https://...", "kind": "dev",  "expectedUser": "<email or username the app reports>", "role": "user" },
 *       "prod": { "url": "https://...", "kind": "prod", "expectedUser": "...", "role": "user" }
 *     }
 *   }
 *
 * `E2E_ENV=<name>` picks an environment. `kind` (local | dev | staging | prod) drives the safety policy: a `prod`
 * environment is read-only unless E2E_ALLOW_PROD_WRITES=<that environment's name> is set (see `writesAllowed`).
 *
 * There is exactly one layout: everything about a deployment lives under `environments.<name>`. A file that still has
 * the pre-environments top-level keys (`devUrl`, `prodUrl`, `expectedUser`, `role`, `services`) is refused with a message
 * that says how to move them; nothing is translated silently.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import environments from '../environments.json' with { type: 'json' };

export const SESSION_DIR = process.env.E2E_SESSION_DIR || join(homedir(), '.amplify-e2e');

export type EnvKind = 'local' | 'dev' | 'staging' | 'prod';
const KINDS: readonly EnvKind[] = ['local', 'dev', 'staging', 'prod'];
/** Names that imply a kind. Any other name must say its `kind` explicitly (fail closed: no guessing "prod"). */
const NAME_IMPLIES_KIND: Record<string, EnvKind> = { local: 'local', dev: 'dev', staging: 'staging', prod: 'prod' };
const NAME_RE = /^[a-z][a-z0-9-]{0,30}$/;

export interface Environment {
  /** The name used in E2E_ENV and in file / Keychain item names. */
  name: string;
  url: string;
  kind: EnvKind;
  /** The email, username or name the app must report for the test account. Required before any run on a prod environment. */
  expectedUser?: string;
  /** What the test account is: regular user (default) or admin. Admin-only checks run only when "admin". */
  role: 'user' | 'admin';
  /** Login adapter for the automated sign-in (see lib/auth/adapters). Unset = the default example adapter; "manual" = none. */
  loginAdapter?: string;
  /** The raw `services` block for the Python tier (read there; kept here for completeness). */
  services?: Record<string, unknown>;
  /** Optional: sidebar areas this deployment MUST show. If one is missing the test fails instead of skipping. */
  expectedAreas?: string[];
  /** Optional: Settings sections this deployment MUST show (same rule). */
  expectedSections?: string[];
}

export interface LocalConfig {
  defaultEnvironment?: string;
  environments: Record<string, Environment>;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export const configFile = (): string => join(SESSION_DIR, 'config.json');

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function parseUrl(value: unknown, where: string): string {
  if (typeof value !== 'string' || !value) throw new ConfigError(`${where}: "url" is missing.`);
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new ConfigError(`${where}: "url" is not a valid URL.`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ConfigError(`${where}: "url" must be http(s).`);
  return value.replace(/\/+$/, '');
}

function stringList(v: unknown, where: string): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x)) throw new ConfigError(`${where} must be a list of names.`);
  return v as string[];
}

function parseEnvironment(name: string, raw: unknown, file: string): Environment {
  const where = `${file}: environment "${name}"`;
  if (!NAME_RE.test(name)) throw new ConfigError(`${where}: names must match ${NAME_RE} (lowercase letters, digits, "-").`);
  if (name === 'local') throw new ConfigError(`${where}: "local" is built in; pick another name.`);
  if (!isObj(raw)) throw new ConfigError(`${where}: must be an object.`);
  const kind = (raw.kind ?? NAME_IMPLIES_KIND[name]) as EnvKind | undefined;
  if (!kind || !KINDS.includes(kind)) {
    throw new ConfigError(`${where}: "kind" must be one of ${KINDS.join(', ')}${raw.kind === undefined ? ' (required unless the name is dev, staging or prod)' : ''}.`);
  }
  const adapter = isObj(raw.login) && typeof raw.login.adapter === 'string' ? raw.login.adapter : undefined;
  return {
    name,
    url: parseUrl(raw.url, where),
    kind,
    expectedUser: typeof raw.expectedUser === 'string' && raw.expectedUser ? raw.expectedUser : undefined,
    role: raw.role === 'admin' ? 'admin' : 'user',
    loginAdapter: adapter,
    services: isObj(raw.services) ? raw.services : undefined,
    expectedAreas: stringList(raw.expectedAreas, `${where}: "expectedAreas"`),
    expectedSections: stringList(raw.expectedSections, `${where}: "expectedSections"`),
  };
}

/** Top-level keys of the layout that predates `environments`. They are no longer read; their presence is an error. */
export const RETIRED_TOP_LEVEL_KEYS = ['devUrl', 'prodUrl', 'expectedUser', 'role', 'services'] as const;

/** Pure: turn the parsed file into environments. Refuses the retired top-level keys instead of guessing what they meant. */
export function parseConfig(raw: unknown, file = configFile()): LocalConfig {
  if (!isObj(raw)) throw new ConfigError(`${file}: must contain a JSON object.`);
  const retired = RETIRED_TOP_LEVEL_KEYS.filter((k) => raw[k] !== undefined);
  if (retired.length) {
    throw new ConfigError(
      `${file}: the top-level key(s) ${retired.map((k) => `"${k}"`).join(', ')} are no longer read. Describe each deployment under "environments" instead: ` +
        `{ "environments": { "<name>": { "url", "kind", "expectedUser", "role", "services" } } } (see e2e/config.example.json).`,
    );
  }
  const out: LocalConfig = { environments: {} };
  if (raw.environments !== undefined) {
    if (!isObj(raw.environments)) throw new ConfigError(`${file}: "environments" must be an object of name -> settings.`);
    for (const [name, v] of Object.entries(raw.environments)) out.environments[name] = parseEnvironment(name, v, file);
  }
  if (raw.defaultEnvironment !== undefined) {
    if (typeof raw.defaultEnvironment !== 'string') throw new ConfigError(`${file}: "defaultEnvironment" must be a name.`);
    if (raw.defaultEnvironment !== 'local' && !out.environments[raw.defaultEnvironment]) {
      throw new ConfigError(`${file}: "defaultEnvironment" names "${raw.defaultEnvironment}", which is not defined.`);
    }
    out.defaultEnvironment = raw.defaultEnvironment;
  }
  assertNoMixedOrigins(out, file);
  return out;
}

/**
 * The site a URL belongs to: its host, lower-case, without a trailing dot. Scheme, port, path, user info and letter case do not
 * change which site it is (`http://x`, `https://X:8443/p` and `https://x.` all reach the same machine's name), so none of them may
 * make a production site look like a different one.
 */
export const siteOf = (url: string): string => new URL(url).hostname.toLowerCase().replace(/\.+$/, '');

/**
 * Two environments that name one site must have the same kind. Otherwise a writable name (say "dev") could be pointed at the very
 * site a "prod" environment names, and the policy would depend on which name was typed.
 */
function assertNoMixedOrigins(cfg: LocalConfig, file: string): void {
  const bySite = new Map<string, Environment[]>();
  for (const e of Object.values(cfg.environments)) {
    const o = siteOf(e.url);
    bySite.set(o, [...(bySite.get(o) ?? []), e]);
  }
  for (const group of bySite.values()) {
    if (new Set(group.map((e) => e.kind)).size > 1) {
      throw new ConfigError(
        `${file}: environments ${group.map((e) => `"${e.name}" (kind ${e.kind})`).join(' and ')} name the same site (host) but have different kinds. ` +
          `One site has one kind: if it is production, every environment naming it must say "kind": "prod".`,
      );
    }
  }
}

export function loadLocalConfig(file = configFile()): LocalConfig {
  if (!existsSync(file)) return { environments: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new ConfigError(`${file} is not valid JSON.`);
  }
  return parseConfig(raw, file);
}

const localEnvironment = (): Environment => ({ name: 'local', url: (environments as Record<string, string>).local, kind: 'local', role: 'user' });

/**
 * Which environment this process targets: the argument, else E2E_ENV, else the config's `defaultEnvironment`, else the
 * only configured environment, else the built-in local dev server. Never guesses between several.
 */
export function resolveEnvironment(requested?: string, cfg?: LocalConfig, vars: NodeJS.ProcessEnv = process.env): Environment {
  const asked = requested || vars.E2E_ENV || undefined;
  if (asked === 'local') return localEnvironment();
  const c = cfg ?? loadLocalConfig();
  const names = Object.keys(c.environments);
  const pick = asked ?? c.defaultEnvironment ?? (names.length === 1 ? names[0] : undefined);
  if (!pick) {
    if (!names.length) return localEnvironment();
    throw new ConfigError(`Several environments are configured (${names.join(', ')}) and none was chosen. Set E2E_ENV=<name> or "defaultEnvironment" in ${configFile()}.`);
  }
  if (pick === 'local') return localEnvironment();
  const env = c.environments[pick];
  if (!env) {
    throw new ConfigError(`Unknown environment "${pick}". ${names.length ? `Configured: ${names.join(', ')}.` : `None is configured in ${configFile()} (copy e2e/config.example.json there).`}`);
  }
  return env;
}

// ---------------------------------------------------------------------------------------------- sessions

/** Session of the automated test account for this environment. The only kind of session automation may use. */
export const automationSessionFile = (env: Pick<Environment, 'name'>, dir = SESSION_DIR): string => join(dir, `${env.name}-resource.json`);
/** A person's own session (manual runs). Automation must never use it. */
export const personalSessionFile = (env: Pick<Environment, 'name'>, dir = SESSION_DIR): string => join(dir, `${env.name}.json`);

/**
 * Which session file a Playwright run uses. Pipeline runs ALWAYS use the environment's automation session (the one the
 * identity check ran against); E2E_SESSION is honoured only in manual mode, and only as a plain file name (no path).
 */
export function resolveSessionFile(env: Pick<Environment, 'name'>, pipeline: boolean, vars: NodeJS.ProcessEnv = process.env, dir = SESSION_DIR): string {
  if (pipeline) return automationSessionFile(env, dir);
  const named = vars.E2E_SESSION;
  if (!named) return personalSessionFile(env, dir);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(named) || named.includes('..')) {
    throw new Error('E2E_SESSION must be a plain session name (letters, digits, ".", "_", "-"), not a path.');
  }
  return join(dir, `${named}.json`);
}

/** The personal session must never be used by automation: only `<name>-resource.json` files are accepted. */
export function assertNotPersonalSession(sessionFile: string): void {
  if (!/-resource\.json$/.test(basename(sessionFile))) {
    throw new Error(`Refusing to use "${sessionFile}": automated runs use <environment>-resource.json sessions only.`);
  }
}

/** The automated pipeline only ever targets the configured URL of the chosen environment, exactly (same origin). */
export function assertEnvUrl(url: string, env: Pick<Environment, 'name' | 'url'>): void {
  const norm = (u: string) => new URL(u).origin;
  if (norm(url) !== norm(env.url)) {
    throw new Error(`Refusing to run: ${norm(url)} is not the configured URL of environment "${env.name}" (${norm(env.url)}).`);
  }
}

// ---------------------------------------------------------------------------------------------- safety policy

/** Tags that mark a test which changes data or spends money. */
export const WRITE_TAGS = ['@side-effect', '@costly', '@expensive'] as const;
export const READ_TAG = '@readonly';
/** A regular expression source matching any write tag (for --grep-invert). */
export const WRITE_TAGS_PATTERN = WRITE_TAGS.join('|');

/**
 * May this run change data on the environment? Always yes except on `prod`, where it takes a deliberate, loudly named
 * override: E2E_ALLOW_PROD_WRITES=<the environment's name>. Any other value (including "1" or "true") does nothing.
 */
export function writesAllowed(env: Pick<Environment, 'name' | 'kind'>, vars: NodeJS.ProcessEnv = process.env): boolean {
  return env.kind !== 'prod' || vars.E2E_ALLOW_PROD_WRITES === env.name;
}

/** Why this test must not run here, or undefined if it may. Fail closed: on prod a test must carry @readonly. */
export function refusalFor(env: Pick<Environment, 'name' | 'kind'>, tags: readonly string[], vars: NodeJS.ProcessEnv = process.env): string | undefined {
  if (writesAllowed(env, vars)) return undefined;
  const writes = tags.filter((t) => (WRITE_TAGS as readonly string[]).includes(t));
  if (writes.length) return `it is tagged ${writes.join(', ')}, which change data or spend money`;
  if (!tags.includes(READ_TAG)) return `it is not tagged ${READ_TAG}, so it is not known to be read-only`;
  return undefined;
}

/** Throws unless writes are allowed. Used by anything that deletes or creates (the janitor with --apply). */
export function assertWritesAllowed(env: Pick<Environment, 'name' | 'kind'>, what: string, vars: NodeJS.ProcessEnv = process.env): void {
  if (writesAllowed(env, vars)) return;
  throw new Error(
    `Refusing to ${what} on "${env.name}" (kind prod). Production is read-only by default. ` +
      `If you really mean it, set E2E_ALLOW_PROD_WRITES=${env.name} for this one command.` +
      (vars.E2E_ALLOW_PROD_WRITES ? ` (E2E_ALLOW_PROD_WRITES is set, but not to "${env.name}".)` : ''),
  );
}

/** "ab***@example.org": enough to recognise the account, not enough to reuse the identifier. */
export function maskIdentity(value: string | undefined): string {
  if (!value) return '(none)';
  const [local, domain] = value.split('@');
  const head = local.slice(0, Math.min(2, Math.max(1, local.length - 1)));
  return `${head}***${domain ? `@${domain}` : ''}`;
}

/**
 * A warning when the name suggests production but the kind does not say so (the kind is what drives the policy, so a
 * mislabelled environment would be treated as writable).
 */
export function nameKindWarning(env: Pick<Environment, 'name' | 'kind'>): string | undefined {
  if (env.kind !== 'prod' && /prod|live/i.test(env.name)) {
    return `WARNING: the name "${env.name}" suggests production but its kind is "${env.kind}", so it is treated as writable. Set "kind": "prod" if it is production.`;
  }
  return undefined;
}

const originOf = (u: string): string => new URL(u).origin;

/**
 * The environment whose policy applies to a test that will open `baseURL`. Normally the selected environment. If the page
 * would open the URL of ANOTHER configured environment (for instance a --config file whose baseURL is production while
 * E2E_ENV is unset), the strictest match wins, so production is never reached under a writable name. A URL that belongs
 * to no configured environment (and is not the built-in local one) is refused: nothing says what it is. Matching is by site, so
 * `http://prod-host`, `https://prod-host:8443` and `https://prod-host.` are all judged as production, never as something unknown.
 */
export function effectiveEnvironment(baseURL: string | undefined, active: Environment, cfg: LocalConfig): Environment {
  if (!baseURL) return active;
  const origin = originOf(baseURL);
  const site = siteOf(baseURL);
  // Every environment that names this SITE (host: scheme, port, case and a trailing dot do not matter) counts, the selected one
  // included: if any of them is production, production wins.
  const same = [active, ...Object.values(cfg.environments)].filter((e) => siteOf(e.url) === site);
  const prod = same.find((e) => e.kind === 'prod');
  if (prod) return prod;
  if (same.includes(active)) return active;
  if (same[0]) return same[0];
  const local = localEnvironment();
  if (origin === originOf(local.url)) return local;
  throw new Error(
    `Refusing to run: the tests would open ${origin}, which is neither the URL of environment "${active.name}" nor of any other configured environment. ` +
      `Nothing says whether it is production.`,
  );
}

/**
 * The environment whose policy applies to the test that is running now, as decided by the fixture guard from the URL that test
 * opens (see fixtures/test.ts). Backend helpers (callOp) read it so that their read-only rule follows the same decision instead of
 * only the selected name. Unset outside a guarded test.
 */
let policyEnvironment: Pick<Environment, 'name' | 'kind'> | undefined;
export const setPolicyEnvironment = (env: Pick<Environment, 'name' | 'kind'> | undefined): void => {
  policyEnvironment = env;
};
export const getPolicyEnvironment = (): Pick<Environment, 'name' | 'kind'> | undefined => policyEnvironment;

/** Banner lines that say what is about to be touched. Printed before anything runs. */
export function describeEnvironment(env: Environment, vars: NodeJS.ProcessEnv = process.env): string[] {
  const writes = writesAllowed(env, vars);
  const warning = nameKindWarning(env);
  return [
    ...(warning ? [warning] : []),
    `environment "${env.name}" (kind ${env.kind}), site ${new URL(env.url).host}`,
    `test account: ${env.expectedUser ? maskIdentity(env.expectedUser) : 'NOT CONFIGURED (identity check is off)'}, role ${env.role}`,
    env.kind === 'prod' && !writes
      ? `mode: READ-ONLY (production). Only @readonly tests run; @side-effect, @costly, @expensive and untagged tests are refused.`
      : env.kind === 'prod'
        ? `mode: WRITES ENABLED on production by E2E_ALLOW_PROD_WRITES=${env.name}`
        : 'mode: read and write (this environment is not production)',
  ];
}

/** How long a banner marker stays believable. A stale value left in a shell profile must not hide the banner for good. */
export const BANNER_MARKER_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/**
 * What a process puts in E2E_BANNER_PRINTED after printing the banner, so the processes it starts do not print it again.
 * It names the environment, its kind and the write mode (so a marker from another environment, or from before the mode was
 * changed, does not count) and carries the time (so an old value exported once into a shell does not hide it forever).
 */
export const bannerMarker = (env: Pick<Environment, 'name' | 'kind'>, writes: boolean, now = Date.now()): string => `v1:${env.name}:${env.kind}:${writes ? 'w' : 'r'}:${now}`;

export function bannerAlreadyPrinted(env: Pick<Environment, 'name' | 'kind'>, writes: boolean, marker: string | undefined, now = Date.now()): boolean {
  if (!marker) return false;
  const parts = marker.split(':');
  // The environment name may not contain ':' (it is validated), so the marker splits cleanly into five parts.
  if (parts.length !== 5 || parts[0] !== 'v1' || parts[1] !== env.name || parts[2] !== env.kind || parts[3] !== (writes ? 'w' : 'r')) return false;
  const at = Number(parts[4]);
  return Number.isFinite(at) && at <= now + 60_000 && now - at < BANNER_MARKER_MAX_AGE_MS;
}

/** Print the banner once per process tree (workers and child scripts inherit the marker). Goes to stderr so JSON output stays clean. */
export function printBannerOnce(env: Environment, vars: NodeJS.ProcessEnv = process.env, out: (line: string) => void = (l) => process.stderr.write(`${l}\n`)): void {
  const writes = writesAllowed(env, vars);
  if (bannerAlreadyPrinted(env, writes, vars.E2E_BANNER_PRINTED)) return;
  vars.E2E_BANNER_PRINTED = bannerMarker(env, writes);
  for (const line of describeEnvironment(env, vars)) out(`[e2e] ${line}`);
}

/** Before a sign-in or a run as the test account on a pipeline: the identity guard must be configured on prod. */
export function assertIdentityGuard(env: Environment): void {
  if (env.kind === 'prod' && !env.expectedUser) {
    throw new Error(`Environment "${env.name}" is production and has no "expectedUser", so the test account cannot be verified. Add it in ${configFile()}.`);
  }
}
