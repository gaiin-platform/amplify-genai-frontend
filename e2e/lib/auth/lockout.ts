/**
 * "Never retry" has to hold across processes, not only inside one sign-in: every `npm run ...` is a new process that would
 * type the password once more, and two started together would both type it. So the marker file (a timestamp, nothing else) is
 * created ATOMICALLY (`wx`, one winner) right BEFORE the password is typed, and removed only when the sign-in succeeds. Any other
 * process that gets as far as the password form finds the marker and stops without typing: a sign-in still in progress, a failed
 * one and a crashed one all look the same, and a wrong password can only be tried once per cool-down however many commands run.
 * Delete the file to try again sooner (after fixing the credentials).
 */
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SESSION_DIR, type Environment } from '../config.ts';

export const LOCKOUT_MS = 15 * 60 * 1000;

export const lockoutFile = (env: Pick<Environment, 'name'>, dir: string = SESSION_DIR): string => join(dir, `${env.name}-login-failed.json`);

/** Milliseconds of cool-down left for a marker file (0 when none). A damaged file counts as a fresh attempt. */
function remainingFor(file: string, now: number): number {
  if (!existsSync(file)) return 0;
  let at = now;
  try {
    const t = Date.parse(JSON.parse(readFileSync(file, 'utf8')).at);
    if (Number.isFinite(t)) at = t;
  } catch {
    /* unreadable: treat as just attempted */
  }
  return Math.max(0, at + LOCKOUT_MS - now);
}

export const lockoutRemainingMs = (env: Pick<Environment, 'name'>, now = Date.now(), dir: string = SESSION_DIR): number => remainingFor(lockoutFile(env, dir), now);

const refusal = (env: Pick<Environment, 'name'>, left: number, dir: string): Error =>
  new Error(
    `An automated sign-in for "${env.name}" typed the password and has not succeeded (it may still be running in another process), so automated sign-in is paused for ${Math.ceil(left / 60000)} more minute(s) ` +
      `to avoid locking the account. Fix the credentials (or sign in by hand: npm run login -- ${env.name} --test-account), then delete ${lockoutFile(env, dir)} to try again sooner.`,
  );

export function assertNotLockedOut(env: Pick<Environment, 'name'>, now = Date.now(), dir: string = SESSION_DIR): void {
  const left = lockoutRemainingMs(env, now, dir);
  if (left > 0) throw refusal(env, left, dir);
}

/**
 * Take the one permission to type the password. Call it immediately before typing; it throws (and the password is not typed) if
 * another sign-in holds a live marker. Keep the marker if the sign-in does not succeed; call clearLockout when it does.
 */
export function claimLoginAttempt(env: Pick<Environment, 'name'>, now = Date.now(), dir: string = SESSION_DIR): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = lockoutFile(env, dir);
  const body = JSON.stringify({ at: new Date(now).toISOString() });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFileSync(file, body, { flag: 'wx', mode: 0o600 }); // exclusive: of two processes asking at once, one wins
      chmodSync(file, 0o600);
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const left = remainingFor(file, now);
    if (left > 0) throw refusal(env, left, dir);
    // The marker is older than the cool-down. Move it aside (a rename has one winner), then create a fresh one.
    const aside = `${file}.expired.${process.pid}`;
    try {
      renameSync(file, aside);
    } catch {
      continue; // another process already moved it: look again
    }
    const movedLeft = remainingFor(aside, now);
    if (movedLeft > 0) {
      // What was moved is a fresh marker another process wrote in between. Put it back and stop.
      try {
        linkSync(aside, file);
      } catch {
        /* a newer marker already exists: it holds the same promise */
      }
      rmSync(aside, { force: true });
      throw refusal(env, movedLeft, dir);
    }
    rmSync(aside, { force: true });
  }
  throw new Error(`Could not take the sign-in marker ${file}; delete it if no sign-in is running.`);
}

export function clearLockout(env: Pick<Environment, 'name'>, dir: string = SESSION_DIR): void {
  rmSync(lockoutFile(env, dir), { force: true });
}
