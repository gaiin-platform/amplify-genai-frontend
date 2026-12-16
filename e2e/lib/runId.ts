/**
 * Run identity and the prefix that marks everything a run creates.
 *
 * Every piece of test data (the first message of a chat, a folder, an assistant, ...) starts with
 * `e2e-<yyyymmdd>-<4 hex>-`. The janitor deletes only things that match this exact pattern, so it
 * can never touch data the tests did not create.
 */
import { randomBytes } from 'node:crypto';

export const RUN_ID_RE = /^e2e-\d{8}-[0-9a-f]{4}$/;
/** What a created item's text starts with. The janitor matches ONLY this. */
export const PREFIX_RE = /^e2e-\d{8}-[0-9a-f]{4}-/;

export function newRunId(now: Date = new Date(), rand: string = randomBytes(2).toString('hex')): string {
  return `e2e-${now.toISOString().slice(0, 10).replaceAll('-', '')}-${rand}`;
}

/** The run id for this process tree. The first caller creates it; workers inherit it via the environment. */
export function currentRunId(env: NodeJS.ProcessEnv = process.env): string {
  if (env.E2E_RUN_ID && RUN_ID_RE.test(env.E2E_RUN_ID)) return env.E2E_RUN_ID;
  const id = newRunId();
  env.E2E_RUN_ID = id;
  return id;
}

export const prefixFor = (runId: string): string => `${runId}-`;

/** True only for text that starts with a valid run prefix (safe for the janitor to act on). */
export const hasRunPrefix = (text: string): boolean => PREFIX_RE.test(text);
