/**
 * Which secrets a child process gets. A child inherits its parent's environment by default, so without this the test account's
 * password (when it comes from E2E_PASSWORD) would reach the Python services runner and the AWS keys would reach every browser
 * and Playwright worker. Each kind of child gets only what it uses:
 *
 *   ui        browsers, Playwright, the janitor ... : the password (only a sign-in uses it), never the AWS keys
 *   services  the Python backend checks             : the AWS keys, never the test account's password
 *   browser   a launched Chromium                   : neither (a page script can never read the environment, but a
 *                                                     crash report or a debugging flag could expose it)
 */
export const PASSWORD_VARS = ['E2E_PASSWORD'] as const;
export const AWS_SECRET_VARS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'] as const;

export type ChildKind = 'ui' | 'services' | 'browser';

export function childEnv(kind: ChildKind, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const drop: readonly string[] = kind === 'services' ? PASSWORD_VARS : kind === 'browser' ? [...PASSWORD_VARS, ...AWS_SECRET_VARS] : AWS_SECRET_VARS;
  return Object.fromEntries(Object.entries(base).filter(([k]) => !drop.includes(k)));
}
