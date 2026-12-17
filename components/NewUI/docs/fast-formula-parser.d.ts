declare module 'fast-formula-parser' {
  interface Position {
    sheet?: string;
    row: number;
    col: number;
  }
  interface ParserOptions {
    onCell?: (ref: Position) => unknown;
    onRange?: (ref: { sheet?: string; from: { row: number; col: number }; to: { row: number; col: number } }) => unknown[][];
    onVariable?: (name: string, sheet?: string, position?: Position) => unknown;
    functions?: Record<string, (...args: any[]) => unknown>;
    functionsNeedContext?: Record<string, (context: any, ...args: any[]) => unknown>;
  }
  class FormulaError extends Error {
    constructor(error: string, details?: unknown);
    readonly error: string;
  }
  export default class FormulaParser {
    constructor(options?: ParserOptions);
    parse(formula: string, position?: Position, allowReturnArray?: boolean): unknown;
    functions: Record<string, (...args: any[]) => unknown>;
    static FormulaError: typeof FormulaError;
  }
  export const SSF: { format(code: string, value: number): string };
}
