import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyOnly, buildPlan, FALLBACK_PLAN, planFile, readPlan, tierFor, writePlan } from './plan.ts';

// Real shapes and prices (per 1,000 tokens) from the dev model list.
const LIST = [
  { id: 'a', name: 'Nova Lite', provider: 'Bedrock', inputTokenCost: 0.00006, outputTokenCost: 0.00024 },
  { id: 'b', name: 'Claude Haiku 4.5', provider: 'Bedrock', inputTokenCost: 0.001, outputTokenCost: 0.005 },
  { id: 'c', name: 'Claude Sonnet 5.5', provider: 'Bedrock', inputTokenCost: 0.002, outputTokenCost: 0.01 },
  { id: 'd', name: 'Claude Opus 4.1', provider: 'Bedrock', inputTokenCost: 0.015, outputTokenCost: 0.075 },
  { id: 'e', name: 'GPT-5.6 Sol', provider: 'Bedrock', inputTokenCost: 0.0055, outputTokenCost: 0.033 },
];

test('tier comes from the output price, and an unknown price is never assumed cheap', () => {
  assert.equal(tierFor({ outputTokenCost: 0.00024 }), 'cheap');
  assert.equal(tierFor({ outputTokenCost: 0.005 }), 'cheap');
  assert.equal(tierFor({ outputTokenCost: 0.0051 }), 'mid');
  assert.equal(tierFor({ outputTokenCost: 0.015 }), 'mid');
  assert.equal(tierFor({ outputTokenCost: 0.02 }), 'expensive');
  assert.equal(tierFor({ outputTokenCost: 0.075 }), 'expensive');
  for (const bad of [undefined, NaN, -1, Infinity]) assert.equal(tierFor({ outputTokenCost: bad as number }), 'mid');
});

test('the plan is every offered model, cheapest first, with the router added once', () => {
  const plan = buildPlan(LIST);
  assert.deepEqual(plan.map((p) => `${p.tier}:${p.name}`), ['cheap:Claude Haiku 4.5', 'cheap:Nova Lite', 'mid:Claude Sonnet 5.5', 'mid:Model Router', 'expensive:Claude Opus 4.1', 'expensive:GPT-5.6 Sol']);
  assert.equal(buildPlan([...LIST, { name: 'Model Router', outputTokenCost: 0.001 }]).filter((p) => p.name === 'Model Router').length, 1);
});

test('a removed model is gone from the plan, a new one appears, with no code change', () => {
  const without = buildPlan(LIST.filter((m) => m.name !== 'Claude Opus 4.1'));
  assert.ok(!without.some((p) => p.name === 'Claude Opus 4.1'));
  const added = buildPlan([...LIST, { name: 'Brand New Model', outputTokenCost: 0.001 }]);
  assert.ok(added.some((p) => p.name === 'Brand New Model' && p.tier === 'cheap'));
});

test('duplicates, blanks and junk entries are dropped, not crashed on', () => {
  const plan = buildPlan([...LIST, ...LIST, { name: '  ' }, {}, { name: 5 as unknown as string }]);
  assert.equal(plan.filter((p) => p.name === 'Nova Lite').length, 1);
  assert.equal(plan.length, 6);
});

test('write then read round-trips; a missing, empty, malformed or tier-less file reads as null (so the spec falls back loudly)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-'));
  try {
    const f = planFile(dir);
    assert.equal(readPlan(f), null, 'no file');
    writePlan(f, buildPlan(LIST), LIST.length);
    assert.equal(readPlan(f)?.length, 6);
    writeFileSync(f, '{"plan":[]}'); assert.equal(readPlan(f), null, 'empty plan');
    writeFileSync(f, 'not json'); assert.equal(readPlan(f), null, 'malformed');
    writeFileSync(f, JSON.stringify({ plan: [{ name: 'X', tier: 'free' }] })); assert.equal(readPlan(f), null, 'unknown tier');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('E2E_MODELS narrows by name and reports names that are not in the plan', () => {
  const plan = buildPlan(LIST);
  assert.deepEqual(applyOnly(plan, 'Nova Lite, Claude Opus 4.1').plan.map((p) => p.name), ['Nova Lite', 'Claude Opus 4.1']);
  assert.deepEqual(applyOnly(plan, 'Nova Lite,Nope').unknown, ['Nope']);
  assert.equal(applyOnly(plan, '').plan.length, plan.length);
  assert.equal(applyOnly(plan, undefined).plan.length, plan.length);
});

test('the fallback plan is itself valid', () => {
  assert.ok(FALLBACK_PLAN.every((p) => ['cheap', 'mid', 'expensive'].includes(p.tier) && p.name));
});
