import { describe, expect, it } from 'vitest';
import { validateManualParam } from '../opParamValidation';

describe('manual action parameter validation', () => {
  it('preserves manual strings and recognizes numeric, boolean, and enum constraints', () => {
    expect(validateManualParam('label', 'false', { type: 'string' })).toEqual({});
    expect(validateManualParam('label', '   ', { type: 'string' }).error).toContain('manual');
    expect(validateManualParam('count', '2.5', { type: 'integer' }).error).toContain('whole');
    expect(validateManualParam('count', '0x10', { type: 'number' }).error).toContain('number');
    expect(validateManualParam('count', '12', { type: 'integer', maximum: 10 }).error).toContain('at most 10');
    expect(validateManualParam('count', '0.3', { type: 'number', multipleOf: 0.1 })).toEqual({});
    expect(validateManualParam('count', '0.31', { type: 'number', multipleOf: 0.1 }).error).toContain('multiple');
    expect(validateManualParam('enabled', 'false', { type: 'boolean' })).toEqual({});
    expect(validateManualParam('enabled', '0', { type: 'boolean' }).error).toBeDefined();
    expect(validateManualParam('sort', 'old', { type: 'string', enum: ['ascending', 'descending'] }).error).toContain('allowed');
  });

  it('validates each array item and nested object fields', () => {
    const schema = { type: 'array', items: { type: 'string', format: 'email' } };
    expect(validateManualParam('recipients', '["sam@example.com"]', schema)).toEqual({});
    expect(validateManualParam('recipients', '["sam@example.com", "broken@"]', schema).error).toContain('Item 2');
    expect(validateManualParam('recipients', '["bad"', schema).error).toContain('JSON');
    expect(validateManualParam('options', '{}', { type: 'object', required: ['count'] }).error).toContain('count');
    expect(validateManualParam('options', '{"count":1e400}', { type: 'object' }).error).toContain('JSON');
  });

  it('checks calendar dates and time zones and warns about untyped date strings', () => {
    expect(validateManualParam('from', '2024-02-29', { type: 'string', format: 'date' })).toEqual({});
    expect(validateManualParam('from', '2026-02-29', { type: 'string', format: 'date' }).error).toBeDefined();
    expect(validateManualParam('from', '2024-02-29T09:12:00-06:00', { type: 'string', format: 'date-time' })).toEqual({});
    expect(validateManualParam('from', '2024-02-29T09:12:00', { type: 'string', format: 'date-time' }).error).toBeDefined();
    expect(validateManualParam('from', '2024-02-29T09:12:00Z\n', { type: 'string', format: 'date-time' }).error).toBeDefined();
    expect(validateManualParam('from', '2024-04-31T09:12:00Z', { type: 'string', format: 'date-time' }).error).toBeDefined();
    expect(validateManualParam('startDate', 'tomorrow', { type: 'string' })).toEqual({ warning: expect.any(String) });
    expect(validateManualParam('update', 'anything', { type: 'string' })).toEqual({});
  });
});
