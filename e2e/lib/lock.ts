/**
 * One `verify` run at a time per environment on this computer.
 *
 * `verify` cleans leftover test data before it starts, and the janitor deletes by run prefix. Two runs at once against the same
 * test account would delete each other's in-flight data. A small lock file (pid, run id, time) makes a second run refuse
 * instead, and makes a hand-run `janitor --apply` refuse while a run is in progress. A lock whose process is gone, or that is
 * older than 12 hours, is ignored. The lock only covers THIS computer: two people (or CI jobs) on one account must still
 * take turns; the README says so.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SESSION_DIR, type Environment } from './config.ts';

export const LOCK_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export interface LockInfo {
  pid: number;
  runId: string;
  at: string;
}

export const lockFile = (env: Pick<Environment, 'name'>, dir: string = SESSION_DIR): string => join(dir, `${env.name}-run.lock`);

export const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** The live lock on this environment, or undefined (no lock, unreadable, dead process, or too old). */
export function liveLock(env: Pick<Environment, 'name'>, now = Date.now(), dir: string = SESSION_DIR, alive: (pid: number) => boolean = processAlive): LockInfo | undefined {
  const file = lockFile(env, dir);
  if (!existsSync(file)) return undefined;
  try {
    const info = JSON.parse(readFileSync(file, 'utf8')) as LockInfo;
    const at = Date.parse(info.at);
    if (!Number.isInteger(info.pid) || typeof info.runId !== 'string' || !Number.isFinite(at)) return undefined;
    if (now - at > LOCK_MAX_AGE_MS || !alive(info.pid)) return undefined;
    return info;
  } catch {
    return undefined;
  }
}

const heldMessage = (env: Pick<Environment, 'name'>, held: LockInfo, dir: string): string =>
  `Another run (${held.runId}, process ${held.pid}) is using the test account on "${env.name}" on this computer. Two runs at once would delete each other's data: ` +
  `wait for it to finish. If it is dead, delete ${lockFile(env, dir)}.`;

/** Take the lock for this run, or throw if another live run holds it. */
export function acquireRunLock(env: Pick<Environment, 'name'>, runId: string, now = Date.now(), dir: string = SESSION_DIR, alive: (pid: number) => boolean = processAlive): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = lockFile(env, dir);
  const body = JSON.stringify({ pid: process.pid, runId, at: new Date(now).toISOString() } satisfies LockInfo);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, body, { flag: 'wx', mode: 0o600 }); // exclusive: two starters cannot both win
      chmodSync(file, 0o600);
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const held = liveLock(env, now, dir, alive);
      if (held) throw new Error(heldMessage(env, held, dir));
      rmSync(file, { force: true }); // stale: its process is gone or it is very old
    }
  }
  throw new Error(`Could not take the run lock ${file}; delete it if no run is in progress.`);
}

/** Give the lock back (only if it is still ours). */
export function releaseRunLock(env: Pick<Environment, 'name'>, runId: string, dir: string = SESSION_DIR): void {
  const file = lockFile(env, dir);
  try {
    if ((JSON.parse(readFileSync(file, 'utf8')) as LockInfo).runId === runId) rmSync(file, { force: true });
  } catch {
    /* already gone */
  }
}

/**
 * A janitor that is about to DELETE: refuse while another live run holds the lock and this deletion could touch that run's data
 * (no `--run` filter, or a filter naming that very run). `ownRunId` is the run this process belongs to (E2E_RUN_ID); a janitor
 * started by `verify` is that run and may proceed.
 */
export function assertNoOtherRun(env: Pick<Environment, 'name'>, scopedRunId: string | undefined, ownRunId: string | undefined, now = Date.now(), dir: string = SESSION_DIR, alive: (pid: number) => boolean = processAlive): void {
  const held = liveLock(env, now, dir, alive);
  if (!held || held.runId === ownRunId) return;
  if (scopedRunId && scopedRunId !== held.runId) return; // deleting some other run's leftovers cannot touch the live one
  throw new Error(heldMessage(env, held, dir));
}
