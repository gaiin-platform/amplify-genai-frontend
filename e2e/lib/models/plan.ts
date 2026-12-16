/**
 * Which models the per-model chat test runs, taken from what the deployment OFFERS right now.
 *
 * The app's own model list (`/available_models`, the same list the picker shows) is fetched once, in the
 * global setup, and written to the run folder. The models spec reads it when the tests are created, so a model
 * an admin adds shows up in the next run and one that is removed stops being tested, with no edit here.
 * The tier (which decides spend and the @expensive tag) comes from the list's own prices, not from a name.
 *
 * If the list cannot be read, the spec falls back to FALLBACK_PLAN and says so, rather than testing nothing.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type Tier = 'cheap' | 'mid' | 'expensive';

export interface OfferedModel {
  id?: string;
  name?: string;
  provider?: string;
  /** Prices are per 1,000 tokens, as in the app's list. */
  inputTokenCost?: number;
  outputTokenCost?: number;
}

export interface PlanEntry {
  name: string;
  tier: Tier;
  id?: string;
  provider?: string;
}

/** Output price per 1,000 tokens at or below which a model is "cheap", and below which it is "mid". */
export const CHEAP_MAX = 0.005;
export const MID_MAX = 0.02;

export function tierFor(m: OfferedModel): Tier {
  const out = m.outputTokenCost;
  if (typeof out !== 'number' || !Number.isFinite(out) || out < 0) return 'mid'; // unknown price: do not assume it is cheap
  if (out <= CHEAP_MAX) return 'cheap';
  if (out < MID_MAX) return 'mid';
  return 'expensive';
}

const ORDER: Record<Tier, number> = { cheap: 0, mid: 1, expensive: 2 };

/**
 * One entry per distinct model name, cheapest first (so a spend-cap stop leaves the priciest untested rather
 * than the cheapest). "Model Router" is a picker feature, not an entry in the list, so it is always added.
 */
export function buildPlan(models: OfferedModel[]): PlanEntry[] {
  const seen = new Map<string, PlanEntry>();
  for (const m of models) {
    const name = typeof m.name === 'string' ? m.name.trim() : '';
    if (!name || seen.has(name)) continue;
    seen.set(name, { name, tier: tierFor(m), ...(m.id ? { id: m.id } : {}), ...(m.provider ? { provider: m.provider } : {}) });
  }
  if (!seen.has('Model Router')) seen.set('Model Router', { name: 'Model Router', tier: 'mid' });
  return [...seen.values()].sort((a, b) => ORDER[a.tier] - ORDER[b.tier] || a.name.localeCompare(b.name));
}

/** Used only when the live list could not be read. A plan, not a promise: models not offered are skipped. */
export const FALLBACK_PLAN: PlanEntry[] = [
  { name: 'Nova Lite', tier: 'cheap' },
  { name: 'GPT-4o-mini', tier: 'cheap' },
  { name: 'Claude Haiku 4.5', tier: 'cheap' },
  { name: 'Gemini 2.5 Flash', tier: 'cheap' },
  { name: 'Model Router', tier: 'mid' },
  { name: 'GPT-5.2', tier: 'mid' },
  { name: 'Claude Sonnet 5.5', tier: 'mid' },
  { name: 'GPT-5.6 Sol', tier: 'expensive' },
  { name: 'Claude Opus 5', tier: 'expensive' },
];

export const planFile = (runDir: string): string => join(runDir, 'model-plan.json');

export function writePlan(file: string, plan: PlanEntry[], offered: number): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ source: '/available_models', offered, plan }, null, 2), { mode: 0o600 });
}

/** The plan written by the global setup, or null when there is none or it is unusable. */
export function readPlan(file: string): PlanEntry[] | null {
  if (!existsSync(file)) return null;
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    const ok = Array.isArray(j?.plan) && j.plan.length > 0 && j.plan.every((e: PlanEntry) => typeof e?.name === 'string' && e.name && ['cheap', 'mid', 'expensive'].includes(e.tier));
    return ok ? (j.plan as PlanEntry[]) : null;
  } catch {
    return null;
  }
}

/** Apply the E2E_MODELS="A,B" override (by name). Names that are not in the plan are reported, never ignored. */
export function applyOnly(plan: PlanEntry[], only: string | undefined): { plan: PlanEntry[]; unknown: string[] } {
  const wanted = (only ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!wanted.length) return { plan, unknown: [] };
  const names = new Set(plan.map((p) => p.name));
  return { plan: plan.filter((p) => wanted.includes(p.name)), unknown: wanted.filter((w) => !names.has(w)) };
}
