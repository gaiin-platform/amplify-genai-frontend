/**
 * resolveCurrentUsername gives the id the backend knows the signed-in user by (#378).
 *
 * Group members are stored under the backend's user id. With no immutable id in the
 * session, the backend falls back to the sign-in user name while the frontend fell back
 * to the email address, so `group.members[email]` never matched and members could not
 * use their own groups. The first test shows that mismatch; the rest cover the resolver.
 */
import { resolveCurrentUsername } from '@/utils/app/currentUser';
import { getUserIdentifier } from '@/utils/app/data';

import { GroupAccessType } from '@/types/groups';

import { describe, expect, it } from 'vitest';

// What the backend returns: user id -> email address.
const amplifyUsers = {
  smithj: 'smithj@example.org',
  jonesa: 'jonesa@example.org',
};

// Group members are keyed by the backend's user id.
const members = {
  smithj: GroupAccessType.ADMIN,
  jonesa: GroupAccessType.READ,
};

// A session from a deployment with no immutable id attribute: email only.
const emailOnlyUser = { email: 'smithj@example.org' };

describe('resolveCurrentUsername', () => {
  it('finds a member whose user name differs from their email', () => {
    // The old lookup: falls back to the email, which is not a key of `members`.
    const before = getUserIdentifier(emailOnlyUser) ?? '';
    expect(members[before as keyof typeof members]).toBeUndefined();

    const after = resolveCurrentUsername(emailOnlyUser, amplifyUsers) ?? '';
    expect(after).toBe('smithj');
    expect(members[after as keyof typeof members]).toBe(GroupAccessType.ADMIN);
  });

  it('uses the session user name when there is one', () => {
    const user = { username: 'immutable-123', email: 'smithj@example.org' };
    expect(resolveCurrentUsername(user, amplifyUsers)).toBe('immutable-123');
  });

  it('matches the email without regard to case or surrounding spaces', () => {
    const user = { email: '  SmithJ@Example.org ' };
    expect(resolveCurrentUsername(user, amplifyUsers)).toBe('smithj');
  });

  it('falls back to the email until the user map has loaded', () => {
    expect(resolveCurrentUsername(emailOnlyUser, {})).toBe(
      'smithj@example.org',
    );
    expect(resolveCurrentUsername(emailOnlyUser, undefined)).toBe(
      'smithj@example.org',
    );
    expect(resolveCurrentUsername(emailOnlyUser, null)).toBe(
      'smithj@example.org',
    );
  });

  it('falls back to the email when the map has no entry for it', () => {
    const user = { email: 'nobody@example.org' };
    expect(resolveCurrentUsername(user, amplifyUsers)).toBe(
      'nobody@example.org',
    );
  });

  it('keeps working where the user id is the email address', () => {
    const emailKeyed = { 'smithj@example.org': 'smithj@example.org' };
    expect(resolveCurrentUsername(emailOnlyUser, emailKeyed)).toBe(
      'smithj@example.org',
    );
  });

  it('ignores map values that are not strings', () => {
    const odd = { broken: undefined, smithj: 'smithj@example.org' } as any;
    expect(resolveCurrentUsername(emailOnlyUser, odd)).toBe('smithj');
  });

  it('returns null with no signed-in user or no identifier at all', () => {
    expect(resolveCurrentUsername(undefined, amplifyUsers)).toBeNull();
    expect(resolveCurrentUsername(null, amplifyUsers)).toBeNull();
    expect(resolveCurrentUsername({}, amplifyUsers)).toBeNull();
  });
});
