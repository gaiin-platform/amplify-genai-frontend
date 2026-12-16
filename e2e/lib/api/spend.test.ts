import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSpend } from './spend.ts';

test('month-to-date is "MTD Cost", not "monthlyCost" (which is only the earlier days of the month)', () => {
  // The real shape: monthlyCost 0.078 + dailyCost 0.531 = MTD Cost 0.609.
  const s = parseSpend({ email: 'x', dailyCost: 0.53099124, monthlyCost: 0.07816859, 'MTD Cost': 0.60915983 });
  assert.equal(s.daily, 0.53099124);
  assert.equal(s.prior, 0.07816859);
  assert.equal(s.monthly, 0.60915983);
});

test('without "MTD Cost" the total is today plus prior days, and a missing figure is an error', () => {
  assert.ok(Math.abs(parseSpend({ dailyCost: 1, monthlyCost: 2 }).monthly - 3) < 1e-9);
  assert.throws(() => parseSpend({ dailyCost: 1 }), /dailyCost and monthlyCost/);
  assert.throws(() => parseSpend(undefined), /dailyCost and monthlyCost/);
  assert.throws(() => parseSpend({ dailyCost: 'a', monthlyCost: 2 }), /dailyCost and monthlyCost/);
});
