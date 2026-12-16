/**
 * Secret redaction for anything that might be logged, thrown, or written to a report.
 *
 * Rules the whole e2e tooling follows:
 *   - Credentials live in memory only. They are never logged, written to disk, or put in a report.
 *   - Every error that can escape code that handled a secret goes through `redactError` /
 *     `withRedaction` first, because libraries (Playwright call logs, HTTP clients) sometimes echo
 *     the values they were given.
 */

const MASK = '[REDACTED]';

/** Header-ish and token-ish shapes we never want in output even when we don't know the value. */
const GENERIC_PATTERNS: Array<[RegExp, string]> = [
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, '[JWT]'],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  // The whole credential, whatever the scheme (Bearer, Basic, Digest, Token ...), not just the scheme word.
  [/(authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|digest|token)\s+)?[^\s"',;]+/gi, '$1[REDACTED]'],
  // Credential-carrying headers and fields whose value we cannot know in advance.
  [/((?:x-amz-security-token|x-api-key|x-auth-token|x-csrf-token|proxy-authorization)["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, '$1[REDACTED]'],
  [/((?:access|refresh|id|session|auth|api)[_-]?(?:token|key)|client[_-]?secret)(["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{12,}/gi, '$1$2[REDACTED]'],
  [/(next-auth\.session-token[^=\s]*=)[^;\s"']+/gi, '$1[REDACTED]'],
  [/(__Secure-next-auth\.session-token[^=\s]*=)[^;\s"']+/gi, '$1[REDACTED]'],
  [/(\bcookie["']?\s*[:=]\s*["']?)[^\r\n"']+/gi, '$1[REDACTED]'],
  [/(set-cookie["']?\s*[:=]\s*["']?)[^\r\n"']+/gi, '$1[REDACTED]'],
  [/\bamp-v1-[A-Za-z0-9-]{8,}/g, 'amp-v1-[REDACTED]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[AWS_KEY_ID]'],
  [/\bASIA[0-9A-Z]{16}\b/g, '[AWS_KEY_ID]'],
  // AWS secret keys / session tokens next to their names (env dumps, JSON, ini), and password=... pairs.
  [/(secret_?access_?key|session_?token)(["']?\s*[:=]\s*["']?)[A-Za-z0-9/+=]{16,}/gi, '$1$2[REDACTED]'],
  [/(\bpassword["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, '$1[REDACTED]'],
];

/** The forms a secret can take once something has encoded it. */
function variantsOf(secret: string): string[] {
  const out = new Set<string>();
  out.add(secret);
  out.add(encodeURIComponent(secret));
  out.add(JSON.stringify(secret).slice(1, -1)); // as it appears inside a JSON string
  out.add(Buffer.from(secret, 'utf8').toString('base64'));
  out.add(Buffer.from(secret, 'utf8').toString('base64url'));
  out.add(Buffer.from(secret, 'utf8').toString('hex'));
  out.add(encodeURIComponent(encodeURIComponent(secret)));
  return [...out].filter((v) => v.length > 0);
}

export type Redactor = (text: string) => string;

/**
 * Build a redactor for a set of known secret values. Longer variants are replaced first so a
 * short secret that is a substring of a longer one cannot leave a fragment behind.
 */
export function createRedactor(secrets: Array<string | undefined | null>): Redactor {
  const variants = [...new Set(secrets.filter((s): s is string => !!s).flatMap(variantsOf))].sort(
    (a, b) => b.length - a.length,
  );
  return (text: string): string => {
    let out = String(text ?? '');
    for (const v of variants) out = out.split(v).join(MASK);
    for (const [re, repl] of GENERIC_PATTERNS) out = out.replace(re, repl);
    return out;
  };
}

/**
 * Same message/stack, secrets removed. The original error object is not mutated, and the clean copy
 * keeps the original's class (so `instanceof` checks in callers still work).
 */
export function redactError(err: unknown, redact: Redactor): Error {
  const src = err instanceof Error ? err : new Error(String(err));
  const clean = Object.create(Object.getPrototypeOf(src)) as Error;
  Object.defineProperty(clean, 'message', { value: redact(src.message), writable: true, configurable: true });
  clean.name = src.name;
  clean.stack = src.stack ? redact(src.stack) : undefined;
  return clean;
}

/** Run `fn`; if it throws, rethrow a redacted copy so a secret cannot leak through the error. */
export async function withRedaction<T>(secrets: Array<string | undefined | null>, fn: () => Promise<T>): Promise<T> {
  const redact = createRedactor(secrets);
  try {
    return await fn();
  } catch (err) {
    throw redactError(err, redact);
  }
}

/** True if `text` still contains any of the secrets (used by leak checks). */
export function containsSecret(text: string, secrets: Array<string | undefined | null>): boolean {
  return secrets.filter((s): s is string => !!s).some((s) => variantsOf(s).some((v) => text.includes(v)));
}
