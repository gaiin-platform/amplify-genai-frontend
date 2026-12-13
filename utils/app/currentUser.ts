/**
 * The id the backend knows the signed-in user by.
 *
 * Group members, and other access lists, are stored under the backend's user id. The
 * session only carries that id when the deployment sets an immutable id attribute. With
 * none, the backend falls back to the sign-in user name, while `getUserIdentifier` falls
 * back to the email address, so a lookup such as `group.members[email]` never matches
 * (#378).
 *
 * `amplifyUsers` is the backend's user id -> email map, so the entry whose email is the
 * session's email gives the id the backend uses. Until that map has loaded, or when it
 * has no entry for the address, the result is the email, as before.
 */
export const resolveCurrentUsername = (
  user: { username?: string | null; email?: string | null } | null | undefined,
  amplifyUsers?: { [username: string]: string } | null,
): string | null => {
  if (!user) return null;
  if (user.username) return user.username;

  const email = user.email;
  if (!email) return null;

  const target = email.trim().toLowerCase();
  const match = Object.keys(amplifyUsers ?? {}).find((username) => {
    const mapped = (amplifyUsers as { [username: string]: string })[username];
    return typeof mapped === 'string' && mapped.trim().toLowerCase() === target;
  });

  return match ?? email;
};
