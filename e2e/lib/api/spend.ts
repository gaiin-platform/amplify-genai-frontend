/**
 * What the account has spent, as the app itself reports it (the numbers behind its rate-limit meter).
 * Used to MEASURE what a run cost: read before, read after, subtract. Numbers only; nothing else from the
 * response is kept.
 */
import type { APIRequestContext } from '@playwright/test';
import { callOp } from './requestOp.ts';

export interface Spend {
  /** Today's spend (`dailyCost`). */
  daily: number;
  /** Month-to-date INCLUDING today (`MTD Cost`). */
  monthly: number;
  /** Earlier days of the month only (`monthlyCost`, which the app's Usage page labels "Prior Days"). */
  prior: number;
}

export async function readSpend(request: Pick<APIRequestContext, 'post'>): Promise<Spend> {
  const r = await callOp(request, { method: 'POST', path: '/billing', op: '/mtd-cost', reads: true });
  if (!r.ok) throw new Error(`could not read the account's spend (HTTP ${r.httpStatus}${r.backendStatus ? ` / backend ${r.backendStatus}` : ''})`);
  return parseSpend(r.body);
}

/**
 * The response has THREE figures. `monthlyCost` is only the earlier days of the month (the Usage page calls it
 * "Prior Days"); the month-to-date total is `MTD Cost`. Reading `monthlyCost` as month-to-date, as this once did,
 * makes a run's month-to-date change look like zero. If `MTD Cost` is missing, today plus prior days is the same figure.
 */
export function parseSpend(body: any): Spend {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
  const daily = n(body?.dailyCost);
  const prior = n(body?.monthlyCost);
  const total = n(body?.['MTD Cost']);
  const monthly = Number.isNaN(total) ? daily + prior : total;
  if ([daily, prior, monthly].some(Number.isNaN)) throw new Error('the spend response did not have dailyCost and monthlyCost as numbers');
  return { daily, monthly, prior };
}
