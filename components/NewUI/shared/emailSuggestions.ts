/**
 * emailSuggestions — the shared "who can I send this to?" vocabulary.
 *
 * `state.amplifyUsers` is a map of **username/systemId → email address** that
 * `home.tsx` fills once on load from `fetchEmailSuggestions("*")`. The pickers
 * built on it (`EmailChipsInput`, `NewUIShareModal`) need the same three things,
 * and each used to re-derive them inline:
 *
 *   1. the suggestion pool           → buildEmailPool() / normalizeEmailPool()
 *   2. prefix-then-substring ranking → rankEmailSuggestions()
 *   3. email → username on submit    → resolveUsernameForEmail()
 *
 * The map's values can be raw UUIDs — `home.tsx` falls back to the key when a
 * user has no mapped email — and those must never reach a dropdown.
 *
 * No React imports — this module is unit-testable under the `node` test
 * environment in vitest.config.ts.
 *
 * Location: components/NewUI/shared/emailSuggestions.ts
 */

/** Map shape of `state.amplifyUsers`: username/systemId → email address. */
export type AmplifyUsers = Record<string, string> | null | undefined;

export const UUID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a bare UUID. These are internal ids and must never be displayed. */
export const isRawUUID = (value: unknown): boolean =>
    typeof value === 'string' && UUID_PATTERN.test(value.trim());

/** Default number of rows the dropdown shows. */
export const EMAIL_SUGGESTION_LIMIT = 8;

/**
 * Every address in `emails` that is a legitimate suggestion: minus raw UUIDs,
 * minus anything already chosen (`exclude`), de-duplicated case-insensitively
 * and sorted so the dropdown order is stable.
 */
export function normalizeEmailPool(
    emails: readonly unknown[],
    exclude: string[] = [],
): string[] {
    const excluded = new Set(
        exclude
            .filter((e): e is string => typeof e === 'string')
            .map((e) => e.trim().toLowerCase()),
    );

    const seen = new Set<string>();
    const pool: string[] = [];

    for (const value of emails) {
        if (typeof value !== 'string') continue;
        const email = value.trim();
        if (!email || isRawUUID(email)) continue;

        const lower = email.toLowerCase();
        if (seen.has(lower) || excluded.has(lower)) continue;

        seen.add(lower);
        pool.push(email);
    }

    return pool.sort((a, b) => a.localeCompare(b));
}

/** `normalizeEmailPool` over the values of `state.amplifyUsers`. */
export function buildEmailPool(
    amplifyUsers: AmplifyUsers,
    exclude: string[] = [],
): string[] {
    if (!amplifyUsers) return [];
    return normalizeEmailPool(Object.values(amplifyUsers), exclude);
}

/**
 * Rank a pool against what the user has typed: addresses that *start with* the
 * query come first (that is what people expect from an address field), then
 * addresses that merely contain it — so typing a last name still finds
 * `first.last@…`. An empty query returns the head of the pool.
 */
export function rankEmailSuggestions(
    pool: string[],
    query: string,
    limit: number = EMAIL_SUGGESTION_LIMIT,
): string[] {
    if (limit <= 0) return [];

    const q = (query ?? '').trim().toLowerCase();
    if (!q) return pool.slice(0, limit);

    const prefix: string[] = [];
    const contains: string[] = [];

    for (const email of pool) {
        const lower = email.toLowerCase();
        if (lower.startsWith(q)) prefix.push(email);
        else if (lower.includes(q)) contains.push(email);
    }

    return [...prefix, ...contains].slice(0, limit);
}

/**
 * The value the share/permission APIs actually want: the username keyed to this
 * address. Falls back to the address when the map has no entry, which is what
 * the old share modal did — an unmapped address is still worth attempting.
 */
export function resolveUsernameForEmail(
    email: string,
    amplifyUsers: AmplifyUsers,
): string {
    if (!amplifyUsers || !email) return email;

    const target = email.trim().toLowerCase();
    const match = Object.keys(amplifyUsers).find(
        (key) =>
            typeof amplifyUsers[key] === 'string' &&
            amplifyUsers[key].trim().toLowerCase() === target,
    );

    return match ?? email;
}

/**
 * The reverse of `resolveUsernameForEmail`: the address to *show* for a stored
 * username. The server keeps usernames (Cognito ids), never addresses, so
 * anything read back from it must be mapped before it reaches the screen.
 * Returns '' when nothing displayable is known (an unmapped id): a raw UUID
 * must never be shown.
 */
export function resolveEmailForUsername(
    username: string,
    amplifyUsers: AmplifyUsers,
): string {
    if (typeof username !== 'string') return '';
    const value = username.trim();
    if (!value) return '';

    if (amplifyUsers) {
        const lower = value.toLowerCase();
        const key =
            value in amplifyUsers
                ? value
                : Object.keys(amplifyUsers).find((k) => k.toLowerCase() === lower);
        const mapped = key !== undefined ? amplifyUsers[key] : undefined;
        if (typeof mapped === 'string' && mapped.trim() && !isRawUUID(mapped)) {
            return mapped.trim();
        }
    }

    // Some records already hold an address (the share API falls back to the
    // typed address when no username is known), or a System ID, which is shown as is.
    return looksLikeEmail(value) || looksLikeSystemId(value) ? value : '';
}

/**
 * Display strings for a list of stored recipients. Addresses we can resolve are
 * listed by name; the rest are counted ("2 more", or "1 person" when none could
 * be resolved) so an internal id is never shown.
 */
export function recipientsForDisplay(
    recipients: readonly string[] | null | undefined,
    amplifyUsers: AmplifyUsers,
): string[] {
    const names: string[] = [];
    let unresolved = 0;

    for (const recipient of recipients ?? []) {
        const email = resolveEmailForUsername(recipient, amplifyUsers);
        if (email) names.push(email);
        else unresolved++;
    }

    if (unresolved === 0) return names;
    if (names.length === 0) return [`${unresolved} ${unresolved === 1 ? 'person' : 'people'}`];
    return [...names, `${unresolved} more`];
}

/**
 * Split pasted text (or a typed run of addresses) on commas, semicolons and
 * whitespace. Pasting a mail-client recipient list is the common case.
 */
export function splitEmailList(text: string): string[] {
    if (!text) return [];
    return text
        .split(/[,;\s]+/)
        .map((part) => part.trim())
        .filter(Boolean);
}

/** Loose address check — the backend owns the real validation. */
export const looksLikeEmail = (value: string): boolean =>
    typeof value === 'string' && /^[^@\s]+@[^@\s]+$/.test(value.trim());

// The identity of a System API key. Same shapes the backend accepts when it validates the
// people a share goes to (`are_valid_amplify_users`): a group key `GroupName_<uuid>`, or a
// general key such as `TDX-iPaas-150125`. Unlike emails these are case-sensitive.
const GROUP_SYSTEM_ID_PATTERN =
    /^[A-Z][a-zA-Z0-9]*_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const GENERAL_SYSTEM_ID_PATTERN = /^[A-Za-z][A-Za-z0-9]*(?:-+[A-Za-z0-9]+)*-[0-9]+$/;

/**
 * Loose System ID check — the backend owns the real validation. A bare UUID is never one
 * (it is an internal user id), even when its last segment happens to be all digits.
 */
export const looksLikeSystemId = (value: string): boolean => {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (!trimmed || isRawUUID(trimmed)) return false;
    return GROUP_SYSTEM_ID_PATTERN.test(trimmed) || GENERAL_SYSTEM_ID_PATTERN.test(trimmed);
};

/** Someone a share can go to: an email address, or a System ID (a System API key). */
export const looksLikeRecipient = (value: string): boolean =>
    looksLikeEmail(value) || looksLikeSystemId(value);

/**
 * "@" as the first character asks for a System ID (the identity of an API key you own) instead
 * of an address, as in the classic share dialog. Only meaningful where System IDs are accepted.
 */
export const isSystemIdQuery = (input: string): boolean =>
    typeof input === 'string' && input.trimStart().startsWith('@');

/** What follows the "@" trigger. */
export const systemIdQuery = (input: string): string =>
    typeof input === 'string' ? input.trimStart().replace(/^@/, '').trim() : '';

/**
 * Rank System IDs against the text after "@": ids that start with it first, then ids that contain
 * it. System IDs are case-sensitive, so they are only matched loosely, never altered; ids already
 * chosen are left out. An empty query returns the head of the pool.
 */
export function rankSystemIdSuggestions(
    pool: readonly string[],
    query: string,
    exclude: readonly string[] = [],
    limit: number = EMAIL_SUGGESTION_LIMIT,
): string[] {
    if (limit <= 0) return [];

    const taken = new Set(exclude);
    const unique = Array.from(new Set(pool)).filter(
        (id) => typeof id === 'string' && id.length > 0 && !taken.has(id),
    );

    const q = (query ?? '').trim().toLowerCase();
    if (!q) return unique.slice(0, limit);

    const prefix: string[] = [];
    const contains: string[] = [];
    for (const id of unique) {
        const lower = id.toLowerCase();
        if (lower.startsWith(q)) prefix.push(id);
        else if (lower.includes(q)) contains.push(id);
    }
    return [...prefix, ...contains].slice(0, limit);
}
