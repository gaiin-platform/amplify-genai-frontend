import type { CostNote, UiTest } from './types.ts';

/**
 * USD per 1M tokens, by price tier. These are deliberately generous UPPER-BOUND assumptions, not the vendors'
 * price lists: the point is a safety ceiling and a rough order of magnitude, never an invoice. The authoritative
 * number is the account's own meter, read before and after the run (see lib/api/spend.ts).
 */
export const TIER_RATES = {
  cheap: { in: 1, out: 5 },
  mid: { in: 5, out: 25 },
  expensive: { in: 15, out: 75 },
} as const;

/** Tokens the app adds around a one-line prompt (system prompt, the title-generation call), an assumption. */
const OVERHEAD = { in: 600, out: 40 };
const CHARS_PER_TOKEN = 4;
/** Output allowance for a one-word-reply test, and for @chat tests (a long reply that is stopped, a retry), assumptions. */
const SHORT_REPLY_OUT_TOKENS = 100;
const LONG_REPLY_OUT_TOKENS = 1500;

export function estimateUsd(note: CostNote, tier: keyof typeof TIER_RATES = note.tier ?? 'mid'): number {
  const r = TIER_RATES[tier];
  const inTok = note.promptChars / CHARS_PER_TOKEN + OVERHEAD.in;
  const outTok = note.responseChars / CHARS_PER_TOKEN + OVERHEAD.out;
  return (inTok * r.in + outTok * r.out) / 1e6;
}

/** What tests that actually ran are estimated to have cost, from their own recorded character counts. */
export function estimateRun(tests: UiTest[]): { usd: number; counted: number; costly: number } {
  let usd = 0;
  let counted = 0;
  const costly = tests.filter((t) => t.tags.includes('@costly') && t.outcome !== 'skipped').length;
  for (const t of tests) {
    if (!t.cost) continue;
    usd += estimateUsd(t.cost) * t.attempts;
    counted++;
  }
  return { usd, counted, costly };
}

/**
 * A ceiling for tests that are ABOUT to run, before any has: each costly test is priced at its tier (expensive if
 * tagged @expensive, otherwise mid) with a short-reply output allowance, or a long one if tagged @chat, times 2
 * attempts because retries are on.
 */
export function ceilingBeforeRun(planned: { tags: string[] }[], attempts = 2): number {
  let usd = 0;
  for (const t of planned) {
    if (!t.tags.includes('@costly')) continue;
    const tier = t.tags.includes('@expensive') ? 'expensive' : 'mid';
    const r = TIER_RATES[tier];
    const out = t.tags.includes('@chat') ? LONG_REPLY_OUT_TOKENS : SHORT_REPLY_OUT_TOKENS;
    usd += (((OVERHEAD.in + 100) * r.in + (OVERHEAD.out + out) * r.out) / 1e6) * attempts;
  }
  return usd;
}
