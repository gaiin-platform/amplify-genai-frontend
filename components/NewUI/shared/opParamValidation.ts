import type { OpBindings, Schema } from '@/types/op';

type ParameterSchema = Schema['properties'][string];
type Feedback = { error?: string; warning?: string };

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

const validDate = (value: string) => {
  const match = value.match(DATE);
  if (!match || match[1] === '0000') return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
};

export const bindingInputValue = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);

export const parseBindingJson = (value: string): unknown => JSON.parse(value, (_key, item) => {
  if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('Number is out of range.');
  return item;
});

const valueError = (value: unknown, schema: ParameterSchema): string | undefined => {
  if (schema.enum && !schema.enum.some((entry: unknown) => JSON.stringify(entry) === JSON.stringify(value))) {
    return 'Choose one of the allowed values.';
  }
  switch (schema.type) {
    case 'integer':
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'Enter a number.';
      if (schema.type === 'integer' && !Number.isSafeInteger(value)) return 'Enter a whole number within the supported range.';
      if (value < schema.minimum) return `Enter a value of at least ${schema.minimum}.`;
      if (value > schema.maximum) return `Enter a value of at most ${schema.maximum}.`;
      if (value <= schema.exclusiveMinimum) return `Enter a value greater than ${schema.exclusiveMinimum}.`;
      if (value >= schema.exclusiveMaximum) return `Enter a value less than ${schema.exclusiveMaximum}.`;
      if (schema.multipleOf > 0) {
        const quotient = value / schema.multipleOf;
        if (Math.abs(quotient - Math.round(quotient)) > Math.max(1, Math.abs(quotient)) * Number.EPSILON * 2) {
          return `Enter a multiple of ${schema.multipleOf}.`;
        }
      }
      break;
    }
    case 'boolean':
      if (typeof value !== 'boolean') return 'Choose true or false.';
      break;
    case 'array': {
      if (!Array.isArray(value)) return 'Enter a JSON array.';
      if (value.length < schema.minItems) return `Include at least ${schema.minItems} items.`;
      if (value.length > schema.maxItems) return `Include at most ${schema.maxItems} items.`;
      if (schema.items) {
        for (const [index, item] of Object.entries(value)) {
          const error = valueError(item, schema.items);
          if (error) return `Item ${Number(index) + 1}. ${error}`;
        }
      }
      break;
    }
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Enter a JSON object.';
      const object = value as Record<string, unknown>;
      const missing = Array.isArray(schema.required) && schema.required.find((key) => !Object.hasOwn(object, key));
      if (missing) return `Include ${missing}.`;
      for (const [key, childSchema] of Object.entries<ParameterSchema>(schema.properties ?? {})) {
        if (!Object.hasOwn(object, key)) continue;
        const error = valueError(object[key], childSchema);
        if (error) return `${key}. ${error}`;
      }
      break;
    }
    case 'string': {
      if (typeof value !== 'string') return 'Enter text.';
      const length = Array.from(value).length;
      if (length < schema.minLength) return `Use at least ${schema.minLength} characters.`;
      if (length > schema.maxLength) return `Use at most ${schema.maxLength} characters.`;
      if (schema.pattern) {
        try {
          if (!new RegExp(schema.pattern).test(value)) return `Use the required pattern (${schema.pattern}).`;
        } catch {
          return 'This action has an invalid parameter pattern.';
        }
      }
      if (schema.format === 'date' && !validDate(value)) return 'Enter a valid date as YYYY-MM-DD.';
      if (schema.format === 'date-time') {
        const match = value.match(DATETIME);
        if (!match || match[0] !== value || !validDate(match[1])) return 'Enter a date and time with a time zone, for example 2026-12-01T09:00:00Z.';
      }
      if (schema.format === 'email' && value.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)?.[0] !== value) {
        return 'Enter a valid email address.';
      }
      break;
    }
    case 'null':
      if (value !== null) return 'Enter null.';
      break;
  }
};

export const getArrayItemError = (schema: ParameterSchema, item: unknown) =>
  schema.items ? valueError(item, schema.items) : undefined;

export const validateManualParam = (name: string, raw: string, schema?: ParameterSchema): Feedback => {
  if (typeof raw !== 'string' || !raw.trim()) return { error: 'Enter a manual value.' };
  if (!schema) return { error: 'This parameter is no longer available. Switch it to AI or remove the action.' };
  const text = raw.trim();
  let value: unknown = raw;
  if (schema.type === 'number' || schema.type === 'integer') {
    if (!NUMBER.test(text) || (schema.type === 'integer' && !/^[+-]?\d+$/.test(text))) {
      return { error: schema.type === 'integer' ? 'Enter a whole number.' : 'Enter a number.' };
    }
    value = Number(text);
  } else if (schema.type === 'boolean') {
    if (!/^(true|false)$/i.test(text)) return { error: 'Choose true or false.' };
    value = text.toLowerCase() === 'true';
  } else if (['array', 'object', 'null'].includes(schema.type)) {
    try {
      value = parseBindingJson(text);
    } catch {
      return { error: `Enter valid JSON for this ${schema.type}.` };
    }
  }
  const error = valueError(value, schema);
  if (error) return { error };
  const context = `${name} ${schema.description ?? ''}`.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
  if (schema.type === 'string' && !schema.format && /\b(?:dates?|datetime|timestamp)\b/i.test(context)
    && !validDate(raw) && !DATETIME.test(raw)) {
    return { warning: 'Check the date format expected by this action.' };
  }
  return {};
};

export const getManualBindingErrors = (schema: Schema | undefined, bindings?: OpBindings) =>
  Object.entries(bindings ?? {}).flatMap(([name, binding]) => {
    if (binding?.mode !== 'manual') return [];
    const error = validateManualParam(name, binding.value, schema?.properties?.[name]).error;
    return error ? [{ name, error }] : [];
  });
