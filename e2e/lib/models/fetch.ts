/**
 * Read the app's own model list and write this run's model plan. Called by `verify` BEFORE it lists the tests
 * (`playwright test --list` skips the global setup, so without this the spend ceiling would be priced on the
 * fallback plan) and again by the global setup, which then finds the file and keeps it: the list the ceiling
 * was computed from and the list that runs are the same list.
 */
import { request } from '@playwright/test';
import { callOp } from '../api/requestOp.ts';
import { buildPlan, planFile, readPlan, writePlan, type PlanEntry } from './plan.ts';

export interface EnsureResult {
  plan: PlanEntry[] | null;
  /** True when a plan for this run already existed and was kept. */
  reused: boolean;
  /** Why no plan could be made. */
  error?: string;
  offered?: number;
}

export async function ensureModelPlan(opts: { baseURL: string; storageState: string; runDir: string }): Promise<EnsureResult> {
  const file = planFile(opts.runDir);
  const existing = readPlan(file);
  if (existing) return { plan: existing, reused: true };
  const api = await request.newContext({ baseURL: opts.baseURL, storageState: opts.storageState });
  try {
    const r = await callOp(api, { method: 'GET', path: '/available_models' });
    const models = r.body?.data?.models;
    if (!r.ok || !Array.isArray(models) || models.length === 0) {
      return { plan: null, reused: false, error: `HTTP ${r.httpStatus}${r.message ? `: ${r.message}` : ''}, ${Array.isArray(models) ? 'empty list' : 'no list'}` };
    }
    const plan = buildPlan(models);
    writePlan(file, plan, models.length);
    return { plan, reused: false, offered: models.length };
  } catch (e) {
    return { plan: null, reused: false, error: String(e).slice(0, 160) };
  } finally {
    await api.dispose();
  }
}

export const describePlan = (r: EnsureResult): string =>
  r.plan
    ? `model plan: ${r.plan.length} model(s) to test${r.offered ? ` of ${r.offered} offered` : ''}${r.reused ? ' (kept from earlier in this run)' : ''}, ${r.plan.filter((p) => p.tier === 'expensive').length} expensive`
    : `model plan: the offered-model list could not be read (${r.error}); the models spec will use its short fallback plan and fail loudly to say so`;
