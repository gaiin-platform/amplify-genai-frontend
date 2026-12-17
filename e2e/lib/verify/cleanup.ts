/**
 * After a run, `janitor --check` looks at the whole account. Whose leftovers are they? Only this run's count against it: another
 * run's data (a second computer on the same account) is reported and left alone, because deleting it could destroy that run's work.
 * Anything unclear counts against this run: a check that failed, or that printed nothing readable, must never read as "clean".
 */
export interface CheckOutput {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type AccountState = 'clean' | 'ours' | 'others';

export function classifyAccountAfter(check: CheckOutput, runId: string, readOnly: boolean): AccountState {
  if (check.status === 0 && /no leftovers/.test(check.stdout)) return 'clean';
  const listed = check.status === 1 && /leftover/i.test(check.stdout) && !/FAILED/.test(`${check.stdout}${check.stderr}`);
  if (readOnly || !listed) return 'ours'; // a read-only run cleans nothing; an unreadable check is not a clean one
  return check.stdout.includes(runId) ? 'ours' : 'others';
}
