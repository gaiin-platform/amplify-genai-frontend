import FormulaParser from 'fast-formula-parser';

interface Arg {
  value: unknown;
  isArray?: boolean;
  isRangeRef?: boolean;
  isCellRef?: boolean;
  omitted?: boolean;
}

const err = (code: string) => new FormulaParser.FormulaError(code);
const NA = () => err('#N/A');
const VALUE = () => err('#VALUE!');
const NUM = () => err('#NUM!');
const DIV0 = () => err('#DIV/0!');

const isErr = (v: unknown): boolean => v instanceof FormulaParser.FormulaError;
const isRange = (a: Arg) => !!a.isRangeRef || !!a.isArray || Array.isArray(a.value);

function values(a: Arg | undefined): unknown[] {
  if (!a || a.omitted) return [];
  const out: unknown[] = [];
  const walk = (v: unknown) => (Array.isArray(v) ? v.forEach(walk) : out.push(v));
  walk(a.value);
  return out;
}

function scalar(a: Arg | undefined): unknown {
  if (!a || a.omitted) return null;
  let v = a.value;
  while (Array.isArray(v)) v = v[0];
  return v;
}

function toNumber(v: unknown): number {
  if (isErr(v)) throw v;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(String(v).trim().replace(/,/g, ''));
  if (String(v).trim() === '' || !Number.isFinite(n)) throw VALUE();
  return n;
}

const toText = (v: unknown): string => {
  if (isErr(v)) throw v;
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
};

function numbers(args: Arg[], all = false): number[] {
  const out: number[] = [];
  for (const a of args) {
    if (a.omitted) continue;
    if (isRange(a) || a.isCellRef) {
      for (const v of values(a)) {
        if (isErr(v)) throw v;
        if (typeof v === 'number') out.push(v);
        else if (all && typeof v === 'boolean') out.push(v ? 1 : 0);
        else if (all && typeof v === 'string') out.push(0);
      }
    } else {
      out.push(toNumber(a.value));
    }
  }
  return out;
}

const wildcard = (pattern: string) =>
  new RegExp(
    '^' +
      pattern.replace(/~([*?])|([*?])|[.+^${}()|[\]\\]/g, (m, escaped, wild) =>
        escaped ? '\\' + escaped : wild === '*' ? '.*' : wild === '?' ? '.' : '\\' + m,
      ) +
      '$',
    'is',
  );

function matcher(criteria: unknown): (v: unknown) => boolean {
  if (isErr(criteria)) throw criteria;
  if (typeof criteria === 'number') return (v) => typeof v === 'number' && v === criteria;
  if (typeof criteria === 'boolean') return (v) => v === criteria;
  const text = toText(criteria);
  const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(text)!;
  const op = m[1] ?? '=';
  const operand = m[2];
  const num = operand.trim() !== '' && Number.isFinite(Number(operand)) ? Number(operand) : null;
  if (op === '=' || op === '<>') {
    let same: (v: unknown) => boolean;
    if (num !== null) same = (v) => (typeof v === 'number' ? v === num : typeof v === 'string' && v.trim() !== '' && Number(v) === num);
    else if (operand === '') same = (v) => v === null || v === undefined || v === '';
    else {
      const re = wildcard(operand);
      same = (v) => (typeof v === 'string' || typeof v === 'boolean') && re.test(toText(v));
    }
    return op === '=' ? same : (v) => !same(v);
  }
  const cmp = (a: number) => (op === '<' ? a < 0 : op === '<=' ? a <= 0 : op === '>' ? a > 0 : a >= 0);
  if (num !== null) return (v) => typeof v === 'number' && cmp(v - num);
  return (v) => typeof v === 'string' && cmp(v.localeCompare(operand, undefined, { sensitivity: 'accent' }));
}

function matchingIndexes(pairs: Arg[], size: number): number[] {
  if (pairs.length % 2 !== 0) throw VALUE();
  const tests: { cells: unknown[]; ok: (v: unknown) => boolean }[] = [];
  for (let i = 0; i < pairs.length; i += 2) {
    const cells = values(pairs[i]);
    if (cells.length !== size) throw VALUE();
    tests.push({ cells, ok: matcher(scalar(pairs[i + 1])) });
  }
  const out: number[] = [];
  for (let i = 0; i < size; i++) if (tests.every((t) => t.ok(t.cells[i]))) out.push(i);
  return out;
}

function ifsValues(target: Arg, pairs: Arg[]): number[] {
  const cells = values(target);
  return matchingIndexes(pairs, cells.length)
    .map((i) => cells[i])
    .filter((v): v is number => typeof v === 'number');
}

const sameKey = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : a === b;

function compare(a: unknown, b: unknown): number | null {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') return a.localeCompare(b, undefined, { sensitivity: 'accent' });
  return null;
}

function findIn(lookup: unknown, list: unknown[], mode: number): number {
  if (mode === 0) {
    if (typeof lookup === 'string' && /[*?]/.test(lookup)) {
      const re = wildcard(lookup);
      return list.findIndex((v) => typeof v === 'string' && re.test(v));
    }
    return list.findIndex((v) => sameKey(v, lookup));
  }
  let found = -1;
  for (let i = 0; i < list.length; i++) {
    const c = compare(list[i], lookup);
    if (c === null) continue;
    if (mode > 0 ? c <= 0 : c >= 0) found = i;
    else break;
  }
  return found;
}

function pmt(rate: number, nper: number, pv: number, fv = 0, type = 0): number {
  if (nper === 0) throw NUM();
  if (rate === 0) return -(pv + fv) / nper;
  const f = Math.pow(1 + rate, nper);
  return (-(pv * f + fv) * rate) / ((1 + rate * type) * (f - 1));
}

const num = (a: Arg | undefined, fallback?: number): number => {
  if (!a || a.omitted) {
    if (fallback === undefined) throw VALUE();
    return fallback;
  }
  return toNumber(scalar(a));
};

const pick = (list: number[], k: number, largest: boolean) => {
  if (!Number.isInteger(k) || k < 1 || k > list.length) throw NUM();
  const sorted = [...list].sort((a, b) => (largest ? b - a : a - b));
  return sorted[k - 1];
};

export const extraFunctions: Record<string, (...args: Arg[]) => unknown> = {
  MAX: (...a) => {
    const n = numbers(a);
    return n.length ? Math.max(...n) : 0;
  },
  MIN: (...a) => {
    const n = numbers(a);
    return n.length ? Math.min(...n) : 0;
  },
  MAXA: (...a) => {
    const n = numbers(a, true);
    return n.length ? Math.max(...n) : 0;
  },
  MINA: (...a) => {
    const n = numbers(a, true);
    return n.length ? Math.min(...n) : 0;
  },
  MEDIAN: (...a) => {
    const n = numbers(a).sort((x, y) => x - y);
    if (!n.length) throw NUM();
    const mid = Math.floor(n.length / 2);
    return n.length % 2 ? n[mid] : (n[mid - 1] + n[mid]) / 2;
  },
  LARGE: (range, k) => pick(numbers([range]), num(k), true),
  SMALL: (range, k) => pick(numbers([range]), num(k), false),

  COUNTA: (...a) => a.reduce((n, arg) => n + (arg.omitted ? 0 : values(arg).filter((v) => v !== null && v !== undefined && v !== '').length), 0),
  COUNTBLANK: (range) => values(range).filter((v) => v === null || v === undefined || v === '').length,
  COUNTIFS: (...pairs) => matchingIndexes(pairs, values(pairs[0]).length).length,
  SUMIFS: (sumRange, ...pairs) => ifsValues(sumRange, pairs).reduce((s, v) => s + v, 0),
  AVERAGEIFS: (avgRange, ...pairs) => {
    const v = ifsValues(avgRange, pairs);
    if (!v.length) throw DIV0();
    return v.reduce((s, x) => s + x, 0) / v.length;
  },
  MAXIFS: (maxRange, ...pairs) => {
    const v = ifsValues(maxRange, pairs);
    return v.length ? Math.max(...v) : 0;
  },
  MINIFS: (minRange, ...pairs) => {
    const v = ifsValues(minRange, pairs);
    return v.length ? Math.min(...v) : 0;
  },

  MATCH: (lookup, range, type) => {
    const mode = Math.sign(num(type, 1));
    const i = findIn(scalar(lookup), values(range), mode);
    if (i < 0) throw NA();
    return i + 1;
  },
  XMATCH: (lookup, range, mode) => {
    const m = num(mode, 0);
    const i = findIn(scalar(lookup), values(range), m === 0 || m === 2 ? 0 : m === -1 ? 1 : -1);
    if (i < 0) throw NA();
    return i + 1;
  },
  XLOOKUP: (lookup, lookupRange, returnRange, notFound, mode) => {
    const m = num(mode, 0);
    const keys = values(lookupRange);
    const results = values(returnRange);
    if (keys.length !== results.length) throw VALUE();
    const i = findIn(scalar(lookup), keys, m === 0 || m === 2 ? 0 : m === -1 ? 1 : -1);
    if (i < 0) {
      if (notFound && !notFound.omitted) return scalar(notFound);
      throw NA();
    }
    return results[i] ?? 0;
  },
  SWITCH: (expr, ...rest) => {
    const v = scalar(expr);
    if (isErr(v)) throw v;
    for (let i = 0; i + 1 < rest.length; i += 2) if (sameKey(scalar(rest[i]), v)) return scalar(rest[i + 1]);
    if (rest.length % 2 === 1) return scalar(rest[rest.length - 1]);
    throw NA();
  },

  UPPER: (text) => toText(scalar(text)).toUpperCase(),
  VALUE: (text) => {
    const v = scalar(text);
    if (typeof v === 'number') return v;
    const t = toText(v).trim();
    const pct = /%$/.test(t);
    const n = Number(t.replace(/[$,%]/g, ''));
    if (t === '' || !Number.isFinite(n)) throw VALUE();
    return pct ? n / 100 : n;
  },
  SUBSTITUTE: (text, oldText, newText, instance) => {
    const s = toText(scalar(text));
    const from = toText(scalar(oldText));
    const to = toText(scalar(newText));
    if (from === '') return s;
    if (!instance || instance.omitted) return s.split(from).join(to);
    const nth = num(instance);
    if (!Number.isInteger(nth) || nth < 1) throw VALUE();
    let at = -1;
    for (let k = 0; k < nth; k++) {
      at = s.indexOf(from, at + 1);
      if (at < 0) return s;
    }
    return s.slice(0, at) + to + s.slice(at + from.length);
  },
  TEXTJOIN: (delimiter, ignoreEmpty, ...items) => {
    const skip = scalar(ignoreEmpty);
    const parts: string[] = [];
    for (const item of items) for (const v of values(item)) {
      const t = toText(v);
      if (t === '' && skip !== false && skip !== 0) continue;
      parts.push(t);
    }
    return parts.join(toText(scalar(delimiter)));
  },

  PMT: (rate, nper, pv, fv, type) => pmt(num(rate), num(nper), num(pv), num(fv, 0), num(type, 0)),
  FV: (rate, nper, payment, pv, type) => {
    const r = num(rate), n = num(nper), p = num(payment), v = num(pv, 0), t = num(type, 0);
    if (r === 0) return -(v + p * n);
    const f = Math.pow(1 + r, n);
    return -(v * f + (p * (1 + r * t) * (f - 1)) / r);
  },
  PV: (rate, nper, payment, fv, type) => {
    const r = num(rate), n = num(nper), p = num(payment), f0 = num(fv, 0), t = num(type, 0);
    if (r === 0) return -(f0 + p * n);
    const f = Math.pow(1 + r, n);
    return -(f0 + (p * (1 + r * t) * (f - 1)) / r) / f;
  },
  NPV: (rate, ...flows) => {
    const r = num(rate);
    return numbers(flows).reduce((s, v, i) => s + v / Math.pow(1 + r, i + 1), 0);
  },
};

function variance(a: Arg[], sample: boolean): number {
  const n = numbers(a);
  if (n.length < (sample ? 2 : 1)) throw DIV0();
  const mean = n.reduce((x, y) => x + y, 0) / n.length;
  return n.reduce((x, y) => x + (y - mean) ** 2, 0) / (n.length - (sample ? 1 : 0));
}

function percentile(range: Arg, k: number): number {
  const n = numbers([range]).sort((x, y) => x - y);
  if (!n.length || k < 0 || k > 1) throw NUM();
  const pos = k * (n.length - 1);
  const lo = Math.floor(pos);
  return n[lo] + (pos - lo) * ((n[lo + 1] ?? n[lo]) - n[lo]);
}

function rank(value: Arg, range: Arg, order: Arg | undefined, average: boolean): number {
  const v = num(value);
  const list = numbers([range]);
  if (!list.includes(v)) throw NA();
  const ascending = num(order, 0) !== 0;
  const better = list.filter((x) => (ascending ? x < v : x > v)).length;
  const ties = list.filter((x) => x === v).length;
  return better + 1 + (average ? (ties - 1) / 2 : 0);
}

function mode(a: Arg[]): number {
  const counts = new Map<number, number>();
  let best: number | null = null;
  let bestCount = 1;
  for (const v of numbers(a)) {
    const c = (counts.get(v) ?? 0) + 1;
    counts.set(v, c);
    if (c > bestCount) {
      best = v;
      bestCount = c;
    }
  }
  if (best === null) throw NA();
  return best;
}

const statistics: Record<string, (...args: Arg[]) => unknown> = {
  'VAR.S': (...a) => variance(a, true),
  'VAR.P': (...a) => variance(a, false),
  'STDEV.S': (...a) => Math.sqrt(variance(a, true)),
  'STDEV.P': (...a) => Math.sqrt(variance(a, false)),
  'PERCENTILE.INC': (range, k) => percentile(range, num(k)),
  'QUARTILE.INC': (range, q) => {
    const quart = Math.trunc(num(q));
    if (quart < 0 || quart > 4) throw NUM();
    return percentile(range, quart / 4);
  },
  'RANK.EQ': (value, range, order) => rank(value, range, order, false),
  'RANK.AVG': (value, range, order) => rank(value, range, order, true),
  'MODE.SNGL': (...a) => mode(a),
};
Object.assign(extraFunctions, statistics, {
  VAR: statistics['VAR.S'],
  VARP: statistics['VAR.P'],
  STDEV: statistics['STDEV.S'],
  STDEVP: statistics['STDEV.P'],
  PERCENTILE: statistics['PERCENTILE.INC'],
  QUARTILE: statistics['QUARTILE.INC'],
  RANK: statistics['RANK.EQ'],
  MODE: statistics['MODE.SNGL'],
});

export const contextFunctions: Record<string, (context: unknown, ...args: Arg[]) => unknown> = {
  CHOOSE: (_context, index, ...options) => {
    const i = Math.trunc(num(index));
    if (i < 1 || i > options.length) throw VALUE();
    return options[i - 1].value;
  },
};
