import { SupportedModel } from '@/types/admin';

/* -------------------------------------------------------------------------- */
/* Cost units                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Costs are STORED per 1K tokens (what the backend and cost calculations use). The admin UI may
 * display/enter them per 1K or per 1M tokens; the conversion happens only in the UI.
 */
export type CostUnit = 'perK' | 'perM';

export const COST_UNIT_LABELS: Record<CostUnit, string> = {
  perK: '1K',
  perM: '1M',
};

/** Default unit shown in the admin UI: providers publish prices per 1M tokens. */
export const DEFAULT_COST_UNIT: CostUnit = 'perM';

// per 1M = per 1K * 1000, i.e. the decimal point moves 3 places
const UNIT_SHIFT: Record<CostUnit, number> = { perK: 0, perM: 3 };

/** Expand a finite number into plain decimal notation (no exponent), e.g. 1e-7 -> "0.0000001". */
export const toPlainDecimalString = (n: number): string => {
  const s = String(n);
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(s);
  if (!m) return s;
  const [, sign, intPart, fracPart = '', expStr] = m;
  const exp = parseInt(expStr, 10);
  const digits = intPart + fracPart;
  const pointPos = intPart.length + exp;
  let out: string;
  if (pointPos <= 0) out = '0.' + '0'.repeat(-pointPos) + digits;
  else if (pointPos >= digits.length) out = digits + '0'.repeat(pointPos - digits.length);
  else out = digits.slice(0, pointPos) + '.' + digits.slice(pointPos);
  return sign + out;
};

const isPlainNonNegativeDecimal = (s: string) => /^(\d+\.?\d*|\.\d+)$/.test(s);

/**
 * Move the decimal point of a non-negative plain decimal string by `places` (positive = right,
 * i.e. multiply by 10^places). Pure string/digit manipulation, so there is no floating point drift.
 * The result has no superfluous leading/trailing zeros ("0.003", "15", "0").
 */
export const shiftDecimal = (value: string, places: number): string => {
  if (!isPlainNonNegativeDecimal(value)) return '';
  const [intPart, fracPart = ''] = value.split('.');
  const digits = (intPart || '') + fracPart;
  const pointPos = (intPart || '').length + places;
  let int: string;
  let frac: string;
  if (pointPos <= 0) {
    int = '0';
    frac = '0'.repeat(-pointPos) + digits;
  } else if (pointPos >= digits.length) {
    int = digits + '0'.repeat(pointPos - digits.length);
    frac = '';
  } else {
    int = digits.slice(0, pointPos);
    frac = digits.slice(pointPos);
  }
  int = int.replace(/^0+(?=\d)/, '');
  frac = frac.replace(/0+$/, '');
  return frac ? `${int}.${frac}` : int || '0';
};

/** Stored per-1K number -> text to show in the given unit. e.g. (0.003, 'perM') -> "3". */
export const costToDisplay = (storedPerK: number | null | undefined, unit: CostUnit): string => {
  if (storedPerK === null || storedPerK === undefined || !Number.isFinite(storedPerK) || storedPerK < 0) {
    return '0';
  }
  return shiftDecimal(toPlainDecimalString(storedPerK), UNIT_SHIFT[unit]);
};

/**
 * Text typed by the admin in the given unit -> number to store per 1K.
 * e.g. ("3", 'perM') -> 0.003 exactly. Returns null when the text is not a valid non-negative
 * number (empty strings are treated as invalid; callers decide what that means mid-typing).
 */
export const parseCostInput = (text: string, unit: CostUnit): number | null => {
  const t = text.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!isPlainNonNegativeDecimal(t)) return null;
  const perK = shiftDecimal(t, -UNIT_SHIFT[unit]);
  if (!perK) return null;
  const n = Number(perK);
  return Number.isFinite(n) ? n : null;
};

/** Convenience for the table: "$3 / 1M" style text for a stored per-1K cost. */
export const formatCostForTable = (storedPerK: number | null | undefined, unit: CostUnit): string =>
  `$${costToDisplay(storedPerK, unit)}`;

/* -------------------------------------------------------------------------- */
/* Template                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Fields never copied from a template:
 *  - id / name: unique identifiers the admin must set (copying would risk overwriting the source)
 *  - isAvailable: a new model starts with the same availability as any brand-new model
 *  - isBuiltIn: a model created from a template is always a custom model (built-in models have a
 *    locked id field)
 * Default-model roles (user / advanced / cheapest / agent / embeddings / documentCaching) live in
 * DefaultModelsConfig, not on the model, so they are never copied.
 */
export const TEMPLATE_EXCLUDED_FIELDS = ['id', 'name', 'isAvailable', 'isBuiltIn'] as const;

/** Build the form state for a new model from an existing one. `base` is the empty-model defaults. */
export const buildModelFromTemplate = (
  source: SupportedModel,
  base: SupportedModel,
  current?: Pick<SupportedModel, 'id' | 'name'>,
): SupportedModel => {
  const copy: Record<string, any> = {};
  Object.entries(source).forEach(([k, v]) => {
    if ((TEMPLATE_EXCLUDED_FIELDS as readonly string[]).includes(k)) return;
    // null means "unset" in stored data: fall back to the empty default
    copy[k] = v === null || v === undefined ? (base as any)[k] : Array.isArray(v) ? [...v] : v;
  });
  return {
    ...base,
    ...copy,
    // identity stays whatever the admin already typed (blank for a fresh form)
    id: current?.id ?? base.id,
    name: current?.name ?? base.name,
    isAvailable: base.isAvailable,
    isBuiltIn: base.isBuiltIn,
  } as SupportedModel;
};

/** True when any field other than the identifiers differs from the baseline (i.e. admin edits exist). */
export const hasEditsBeyondIdentity = (current: SupportedModel, baseline: SupportedModel): boolean => {
  const strip = (m: SupportedModel) => {
    const { id: _id, name: _name, ...rest } = m as any;
    return JSON.stringify(Object.keys(rest).sort().map((k) => [k, rest[k]]));
  };
  return strip(current) !== strip(baseline);
};

/** Case-insensitive match on name, id or provider. Empty query matches everything. */
export const filterTemplateOptions = (models: SupportedModel[], query: string): SupportedModel[] => {
  const q = query.trim().toLowerCase();
  const sorted = [...models].sort((a, b) => a.name.localeCompare(b.name));
  if (!q) return sorted;
  return sorted.filter(
    (m) =>
      m.name.toLowerCase().includes(q) ||
      m.id.toLowerCase().includes(q) ||
      (m.provider ?? '').toLowerCase().includes(q),
  );
};

/* -------------------------------------------------------------------------- */
/* Sorting                                                                    */
/* -------------------------------------------------------------------------- */

export type SortDirection = 'asc' | 'desc';

export type ModelSortKey =
  | 'name'
  | 'id'
  | 'provider'
  | 'isAvailable'
  | 'supportsImages'
  | 'supportsReasoning'
  | 'supportsImageGeneration'
  | 'supportsVideo'
  | 'supportsSystemPrompts'
  | 'inputContextWindow'
  | 'outputTokenLimit'
  | 'inputTokenCost'
  | 'outputTokenCost'
  | 'inputCachedTokenCost'
  | 'inputWriteCachedTokenCost';

export interface ModelSortState {
  key: ModelSortKey;
  direction: SortDirection;
}

export const DEFAULT_MODEL_SORT: ModelSortState = { key: 'name', direction: 'asc' };

const BOOLEAN_KEYS: ModelSortKey[] = [
  'isAvailable',
  'supportsImages',
  'supportsReasoning',
  'supportsImageGeneration',
  'supportsVideo',
  'supportsSystemPrompts',
];
const NUMERIC_KEYS: ModelSortKey[] = [
  'inputContextWindow',
  'outputTokenLimit',
  'inputTokenCost',
  'outputTokenCost',
  'inputCachedTokenCost',
  'inputWriteCachedTokenCost',
];

export const sortKind = (key: ModelSortKey): 'boolean' | 'number' | 'text' =>
  BOOLEAN_KEYS.includes(key) ? 'boolean' : NUMERIC_KEYS.includes(key) ? 'number' : 'text';

/**
 * Direction used the first time a column is clicked. Text and numbers start ascending; boolean
 * columns start with checked models first, which is what an admin looking for them wants.
 */
export const defaultDirectionFor = (key: ModelSortKey): SortDirection =>
  sortKind(key) === 'boolean' ? 'desc' : 'asc';

/** Next sort state after clicking a header: same column flips direction, new column uses its default. */
export const nextSortState = (current: ModelSortState, clicked: ModelSortKey): ModelSortState =>
  current.key === clicked
    ? { key: clicked, direction: current.direction === 'asc' ? 'desc' : 'asc' }
    : { key: clicked, direction: defaultDirectionFor(clicked) };

const textCompare = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);

const toNumber = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

/**
 * Compare two models for the given sort state. Missing numeric values always sort last, and ties
 * fall back to name then id (always ascending) so the order is deterministic.
 */
export const compareModels = (a: SupportedModel, b: SupportedModel, sort: ModelSortState): number => {
  const sign = sort.direction === 'asc' ? 1 : -1;
  const kind = sortKind(sort.key);
  let result = 0;

  if (kind === 'number') {
    const av = toNumber((a as any)[sort.key]);
    const bv = toNumber((b as any)[sort.key]);
    if (av === null && bv === null) result = 0;
    else if (av === null) return 1; // missing values last regardless of direction
    else if (bv === null) return -1;
    else result = (av - bv) * sign;
  } else if (kind === 'boolean') {
    result = (Number(!!(a as any)[sort.key]) - Number(!!(b as any)[sort.key])) * sign;
  } else {
    result = textCompare(String((a as any)[sort.key] ?? ''), String((b as any)[sort.key] ?? '')) * sign;
  }

  if (result !== 0) return result;
  return textCompare(a.name ?? '', b.name ?? '') || textCompare(a.id ?? '', b.id ?? '');
};

/** Returns a new, sorted array; the input is not mutated. */
export const sortModels = (models: SupportedModel[], sort: ModelSortState): SupportedModel[] =>
  [...models].sort((a, b) => compareModels(a, b, sort));
