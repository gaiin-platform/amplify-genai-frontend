/**
 * Rules the repo-hygiene test applies. Kept apart from the test so the rules themselves can be tested.
 *
 * Nothing here names an organisation or a person: this file is committed to a shared, public repository. Terms that are
 * specific to YOUR organisation (its name, your username, your hostnames) go in an untracked local file instead,
 * ~/.amplify-e2e/hygiene-terms.json (a JSON list of case-insensitive substrings); the hygiene test also checks those when
 * the file exists.
 */

/** Hosts that may appear in committed text: documentation domains, reserved test TLDs, loopback and code hosting. */
const ALLOWED_HOST = /(^|\.)(example\.(org|com|net)|invalid|test|localhost|github\.com|githubusercontent\.com|npmjs\.org|npmjs\.com|playwright\.dev|nodejs\.org|python\.org)$|^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i;

export const hostsInText = (src: string): string[] =>
  [...src.matchAll(/\bhttps?:\/\/([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g)].map((m) => m[1]);

/** Hosts in `src` that are not on the allow-list (a real deployment's address must never be committed). */
export const disallowedHosts = (src: string): string[] => [...new Set(hostsInText(src).filter((h) => !ALLOWED_HOST.test(h)))];

/** 12-digit AWS account ids inside ARNs that are not obviously fake (all one digit, or 0...042). */
export function realLookingAccountIds(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/arn:aws[a-z-]*:[a-z0-9-]*:[a-z0-9-]*:(\d{12}):/g)) {
    if (!/^(\d)\1{11}$/.test(m[1]) && m[1] !== '000000000042') out.push(m[1]);
  }
  return out;
}

/**
 * Any string that names Playwright's test module: `@playwright/test`, `playwright/test`, with or without a sub-path, with ' " or `
 * quotes, and also reached by a relative or absolute path (`../node_modules/@playwright/test/index.js`).
 */
const PLAYWRIGHT_MODULE = String.raw`['"\x60][^'"\x60\n]*?(?:@playwright|(?<![\w@-])playwright)\/test(?:\/[^'"\x60]*)?['"\x60]`;

/**
 * Why `src` bypasses the guarded `test` from fixtures/test.ts, or undefined if it does not. Allowed from Playwright: type-only
 * imports and named non-`test` imports (`expect`, `request`, `chromium` ...). Not allowed: `test` (or `default`) in any form, a
 * default or namespace import (it can reach `.test`), any `export ... from` the module (a helper that re-exports it), `require()` or a
 * dynamic `import()` of it. Apply it to every code file except fixtures/test.ts, not only to specs: a spec can get the bare `test`
 * through a helper.
 */
export function bareTestImport(src: string): string | undefined {
  if (new RegExp(String.raw`require\(\s*${PLAYWRIGHT_MODULE}\s*\)`).test(src)) return 'require() of Playwright';
  // `import('@playwright/test').Page` in a type position is fine; a value import() is not.
  if (new RegExp(String.raw`import\(\s*${PLAYWRIGHT_MODULE}\s*\)(?!\s*\.\s*[A-Z])`).test(src)) return 'dynamic import() of Playwright';
  if (new RegExp(String.raw`import\s+\w+\s*=\s*require\(`).test(src) && new RegExp(PLAYWRIGHT_MODULE).test(src)) return 'import = require() of Playwright';
  for (const m of src.matchAll(new RegExp(String.raw`\bexport\s+(type\s+)?(\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?)\s+from\s+${PLAYWRIGHT_MODULE}`, 'gs'))) {
    if (m[1]) continue;
    if (!m[2].startsWith('{')) return 'a re-export (export * from) of Playwright';
    for (const n of m[2].replace(/^\{|\}$/g, '').split(',').map((x) => x.trim().replace(/^type\s+/, '')).filter(Boolean)) {
      const original = n.split(/\s+as\s+/)[0].trim();
      if (original === 'test' || original === 'default') return `a re-export of the bare Playwright "${original}"`;
    }
  }
  for (const m of src.matchAll(new RegExp(String.raw`\bimport\s+(type\s+)?([^;]*?)\s+from\s+${PLAYWRIGHT_MODULE}`, 'gs'))) {
    if (m[1]) continue; // `import type ...` carries no runtime value
    const clause = m[2].trim();
    if (!clause.startsWith('{')) return 'a default or namespace import of Playwright';
    const names = clause.replace(/^\{|\}$/g, '').split(',').map((n) => n.trim().replace(/^type\s+/, '')).filter((n) => n && !/^type\s/.test(n));
    for (const n of names) {
      const original = n.split(/\s+as\s+/)[0].trim();
      if (original === 'test' || original === 'default') return `the bare Playwright "${original}"`;
    }
  }
  return undefined;
}

/**
 * Ways a spec can open a different site than the one the guard judged. The guard decides from the test's `baseURL`; an absolute
 * URL in `page.goto` or a context built with its own `baseURL` would go around it.
 */
export function retargetsTheSite(src: string): string | undefined {
  // `baseURL` passed on as it is (the test's own value, shorthand) is fine; a different value is not.
  const call = (opener: RegExp): string[] => {
    const out: string[] = [];
    for (const m of src.matchAll(opener)) {
      let depth = 1;
      let i = m.index! + m[0].length;
      const start = i;
      for (; i < src.length && depth > 0; i++) depth += src[i] === '(' ? 1 : src[i] === ')' ? -1 : 0;
      out.push(src.slice(start, i));
    }
    return out;
  };
  if (call(/\btest\.use\(/g).some((body) => /\bbaseURL\b/.test(body))) return 'test.use({ baseURL }) (it would change the site after the guard looked)';
  if (call(/\bnewContext\(/g).some((body) => /\bbaseURL\s*:\s*(?!baseURL\b)/.test(body))) return 'a browser context with its own baseURL';
  if (/\.goto\(\s*['"`]https?:\/\//.test(src)) return 'page.goto() of an absolute URL';
  return undefined;
}

/** A URL assembled from pieces (`'https://' + 'app.' + ...`) hides a host from every other rule. */
export const splitUrl = (src: string): boolean => /https?:\/\/['"`]\s*\+|['"`]https?:\/\/['"`]\s*\)?\s*\+/.test(src);

/** Hosts written without a scheme under a registrable suffix that only real institutions use. */
export const bareInstitutionHosts = (src: string): string[] => [...src.matchAll(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:edu|gov|mil|ac\.[a-z]{2})\b/gi)].map((m) => m[0]);

/** Cognito user-pool ids (`us-east-2_AbCdEfGhI`). */
export const cognitoPoolIds = (src: string): string[] => [...src.matchAll(/\b[a-z]{2}-[a-z]+-\d_[A-Za-z0-9]{6,}\b/g)].map((m) => m[0]);

/** 12-digit numbers that are not obviously fake (all one digit, 000000000042, 123456789012) and not part of a longer number or a version. */
export function bareAccountIds(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/(?<![\w.-])(\d{12})(?![\w.-])/g)) {
    if (!/^(\d)\1{11}$/.test(m[1]) && m[1] !== '000000000042' && m[1] !== '123456789012') out.push(m[1]);
  }
  return out;
}
