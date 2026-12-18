import { describe, expect, it } from 'vitest';
import {
  buildModelFromTemplate,
  compareModels,
  costToDisplay,
  defaultDirectionFor,
  filterTemplateOptions,
  formatCostForTable,
  hasEditsBeyondIdentity,
  nextSortState,
  parseCostInput,
  shiftDecimal,
  sortModels,
  toPlainDecimalString,
} from '@/components/Admin/AdminComponents/supportedModelsUtils';
import { emptySupportedModel } from '@/components/Admin/AdminComponents/SupportedModels';
import { SupportedModel } from '@/types/admin';

const model = (over: Partial<SupportedModel>): SupportedModel => ({
  ...emptySupportedModel(),
  ...over,
});

describe('cost unit conversion', () => {
  it.each([
    [0.003, '3'],
    [0.00125, '1.25'],
    [0.015, '15'],
    [0.0001, '0.1'],
    [0, '0'],
    [0.0000001, '0.0001'], // stored value that String() renders as 1e-7
    [1, '1000'],
  ])('stored %s per 1K shows as %s per 1M', (stored, shown) => {
    expect(costToDisplay(stored, 'perM')).toBe(shown);
  });

  it('per 1K display is the stored value unchanged', () => {
    expect(costToDisplay(0.003, 'perK')).toBe('0.003');
    expect(costToDisplay(0, 'perK')).toBe('0');
    expect(costToDisplay(0.0000001, 'perK')).toBe('0.0000001');
  });

  it.each([
    ['3', 0.003],
    ['1.25', 0.00125],
    ['15', 0.015],
    ['0.1', 0.0001],
    ['0', 0],
    ['0.0001', 0.0000001],
    ['.5', 0.0005],
    ['0.075', 0.000075],
  ])('%s per 1M saves as exactly %s per 1K', (typed, stored) => {
    expect(parseCostInput(typed, 'perM')).toBe(stored);
  });

  it('per 1K input is stored as typed', () => {
    expect(parseCostInput('0.003', 'perK')).toBe(0.003);
    expect(parseCostInput('0.00125', 'perK')).toBe(0.00125);
  });

  it('does not drift where naive division does', () => {
    // 0.07 / 1000 === 0.00007000000000000001 in floating point
    expect(0.07 / 1000).not.toBe(0.00007);
    expect(parseCostInput('0.07', 'perM')).toBe(0.00007);
    expect(parseCostInput('3', 'perM')).toBe(0.003);
    expect(costToDisplay(0.00007, 'perM')).toBe('0.07');
  });

  it('round-trips per-1K and per-1M with no drift', () => {
    const values = [0.003, 0.00125, 0.015, 0.0001, 0, 0.00000125, 0.0075, 0.000375, 0.06, 1.1, 0.00115];
    for (const v of values) {
      for (const unit of ['perK', 'perM'] as const) {
        expect(parseCostInput(costToDisplay(v, unit), unit)).toBe(v);
      }
    }
  });

  it('the same economic value saves identically from either unit', () => {
    expect(parseCostInput('3', 'perM')).toBe(parseCostInput('0.003', 'perK'));
    expect(parseCostInput('15', 'perM')).toBe(parseCostInput('0.015', 'perK'));
  });

  it('rejects invalid input', () => {
    for (const bad of ['', '  ', '-1', 'abc', '1.2.3', '1e3', '.', '--']) {
      expect(parseCostInput(bad, 'perM')).toBeNull();
    }
  });

  it('tolerates a leading $, commas and whitespace', () => {
    expect(parseCostInput(' $1,000 ', 'perM')).toBe(1);
  });

  it('handles bad stored values', () => {
    expect(costToDisplay(null, 'perM')).toBe('0');
    expect(costToDisplay(undefined, 'perM')).toBe('0');
    expect(costToDisplay(NaN, 'perM')).toBe('0');
  });

  it('helpers', () => {
    expect(toPlainDecimalString(1e-7)).toBe('0.0000001');
    expect(toPlainDecimalString(1.5e-7)).toBe('0.00000015');
    expect(toPlainDecimalString(1e21)).toBe('1000000000000000000000');
    expect(shiftDecimal('0.003', 3)).toBe('3');
    expect(shiftDecimal('3', -3)).toBe('0.003');
    expect(shiftDecimal('12.5', 1)).toBe('125');
    expect(formatCostForTable(0.003, 'perM')).toBe('$3');
    expect(formatCostForTable(0.003, 'perK')).toBe('$0.003');
  });
});

describe('template', () => {
  const base = emptySupportedModel();
  const source = model({
    id: 'claude-sonnet-4',
    name: 'Claude Sonnet 4',
    provider: 'Bedrock',
    inputContextWindow: 200000,
    outputTokenLimit: 64000,
    inputTokenCost: 0.003,
    outputTokenCost: 0.015,
    inputCachedTokenCost: 0.0003,
    inputWriteCachedTokenCost: 0.00375,
    description: 'line one\nline two',
    systemPrompt: 'be nice',
    exclusiveGroupAvailability: ['Admins'],
    supportsImages: true,
    supportsReasoning: true,
    supportsSystemPrompts: true,
    isAvailable: true,
    isBuiltIn: true,
  });

  it('copies editable values but not unique identifiers or role flags', () => {
    const t = buildModelFromTemplate(source, base);
    expect(t.id).toBe('');
    expect(t.name).toBe('');
    expect(t.isAvailable).toBe(false);
    expect(t.isBuiltIn).toBe(false);
    expect(t.provider).toBe('Bedrock');
    expect(t.inputContextWindow).toBe(200000);
    expect(t.outputTokenLimit).toBe(64000);
    expect(t.inputTokenCost).toBe(0.003);
    expect(t.outputTokenCost).toBe(0.015);
    expect(t.inputCachedTokenCost).toBe(0.0003);
    expect(t.inputWriteCachedTokenCost).toBe(0.00375);
    expect(t.description).toBe('line one\nline two');
    expect(t.systemPrompt).toBe('be nice');
    expect(t.supportsImages && t.supportsReasoning && t.supportsSystemPrompts).toBe(true);
    expect(t.exclusiveGroupAvailability).toEqual(['Admins']);
  });

  it('does not alias the source arrays and leaves the source unchanged', () => {
    const snapshot = JSON.stringify(source);
    const t = buildModelFromTemplate(source, base);
    t.exclusiveGroupAvailability.push('Other');
    expect(JSON.stringify(source)).toBe(snapshot);
  });

  it('keeps an id/name the admin already typed', () => {
    const t = buildModelFromTemplate(source, base, { id: 'new-id', name: 'New Name' });
    expect(t.id).toBe('new-id');
    expect(t.name).toBe('New Name');
  });

  it('null values in the source fall back to defaults', () => {
    const t = buildModelFromTemplate({ ...source, inputCachedTokenCost: null as any }, base);
    expect(t.inputCachedTokenCost).toBe(0);
  });

  it('detects edits beyond identity', () => {
    const t = buildModelFromTemplate(source, base);
    expect(hasEditsBeyondIdentity({ ...t, id: 'x', name: 'y' }, t)).toBe(false);
    expect(hasEditsBeyondIdentity({ ...t, description: 'changed' }, t)).toBe(true);
    expect(hasEditsBeyondIdentity({ ...t, exclusiveGroupAvailability: [] }, t)).toBe(true);
  });

  it('filters template options by name, id and provider, sorted by name', () => {
    const list = [
      model({ id: 'b-1', name: 'Beta', provider: 'OpenAI' }),
      model({ id: 'a-1', name: 'Alpha', provider: 'Bedrock' }),
      model({ id: 'gpt-x', name: 'Gamma', provider: 'OpenAI' }),
    ];
    expect(filterTemplateOptions(list, '').map((m) => m.name)).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(filterTemplateOptions(list, 'openai').map((m) => m.name)).toEqual(['Beta', 'Gamma']);
    expect(filterTemplateOptions(list, 'GPT').map((m) => m.name)).toEqual(['Gamma']);
    expect(filterTemplateOptions(list, 'zzz')).toEqual([]);
  });
});

describe('sorting', () => {
  const a = model({ id: 'a', name: 'Alpha', provider: 'Bedrock', inputContextWindow: 9000, inputTokenCost: 0.0005, isAvailable: true });
  const b = model({ id: 'b', name: 'beta', provider: 'OpenAI', inputContextWindow: 100000, inputTokenCost: 0.003, isAvailable: false });
  const c = model({ id: 'c', name: 'Gamma', provider: 'Bedrock', inputContextWindow: 128000, inputTokenCost: 0.00125, isAvailable: true });
  const names = (list: SupportedModel[]) => list.map((m) => m.id);

  it('sorts numeric columns numerically, not lexicographically', () => {
    // lexicographic would put "100000" < "128000" < "9000"
    expect(names(sortModels([a, b, c], { key: 'inputContextWindow', direction: 'asc' }))).toEqual(['a', 'b', 'c']);
    expect(names(sortModels([a, b, c], { key: 'inputContextWindow', direction: 'desc' }))).toEqual(['c', 'b', 'a']);
    expect(names(sortModels([a, b, c], { key: 'inputTokenCost', direction: 'asc' }))).toEqual(['a', 'c', 'b']);
  });

  it('sorts text case-insensitively', () => {
    expect(names(sortModels([c, b, a], { key: 'name', direction: 'asc' }))).toEqual(['a', 'b', 'c']);
    expect(names(sortModels([a, b, c], { key: 'name', direction: 'desc' }))).toEqual(['c', 'b', 'a']);
  });

  it('is stable: ties fall back to name ascending in both directions', () => {
    expect(names(sortModels([c, b, a], { key: 'provider', direction: 'asc' }))).toEqual(['a', 'c', 'b']);
    expect(names(sortModels([c, b, a], { key: 'provider', direction: 'desc' }))).toEqual(['b', 'a', 'c']);
  });

  it('sorts boolean columns checked-first / checked-last', () => {
    expect(names(sortModels([a, b, c], { key: 'isAvailable', direction: 'desc' }))).toEqual(['a', 'c', 'b']);
    expect(names(sortModels([a, b, c], { key: 'isAvailable', direction: 'asc' }))).toEqual(['b', 'a', 'c']);
  });

  it('puts missing numeric values last in either direction', () => {
    const missing = model({ id: 'm', name: 'Missing', outputTokenLimit: undefined as any });
    const x = model({ id: 'x', name: 'X', outputTokenLimit: 5 });
    expect(names(sortModels([missing, x], { key: 'outputTokenLimit', direction: 'asc' }))).toEqual(['x', 'm']);
    expect(names(sortModels([missing, x], { key: 'outputTokenLimit', direction: 'desc' }))).toEqual(['x', 'm']);
  });

  it('does not mutate its input', () => {
    const input = [c, b, a];
    sortModels(input, { key: 'name', direction: 'asc' });
    expect(names(input)).toEqual(['c', 'b', 'a']);
    expect(compareModels(a, a, { key: 'name', direction: 'asc' })).toBe(0);
  });

  it('header click state machine', () => {
    const start = { key: 'name', direction: 'asc' } as const;
    expect(nextSortState(start, 'name')).toEqual({ key: 'name', direction: 'desc' });
    expect(nextSortState({ key: 'name', direction: 'desc' }, 'name')).toEqual({ key: 'name', direction: 'asc' });
    expect(nextSortState(start, 'inputTokenCost')).toEqual({ key: 'inputTokenCost', direction: 'asc' });
    expect(nextSortState(start, 'isAvailable')).toEqual({ key: 'isAvailable', direction: 'desc' });
    expect(defaultDirectionFor('provider')).toBe('asc');
  });
});
