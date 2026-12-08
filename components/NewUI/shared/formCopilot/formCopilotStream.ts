/**
 * formCopilotStream — React-free parsing of an AI builder reply while it streams.
 *
 * A reply is prose plus, optionally, ONE patch block:
 *
 *   Here's a draft. Want it to ask for a due date?
 *   ```amplify-patch
 *   {"changes":{"name":"Essay Grader","tags":["writing"]},"suggestions":{}}
 *   <<field:content>>
 *   Grade the essay below… (raw markdown — quotes, backticks and } are fine)
 *   <</field>>
 *   ```
 *
 * Short fields travel as JSON; long text fields travel in `<<field:NAME>>…<</field>>`
 * sections so markdown never has to be escaped inside a JSON string.
 *
 * Why not `parsePartialJson` (utils/app/data.ts): it loops forever on `null` and
 * leaves `\n` / `\"` as literal backslashes. `parsePartialJsonValue` here handles
 * every JSON literal, decodes escapes, and always terminates — each step either
 * consumes input or stops.
 *
 * No React imports.
 */

export const PATCH_FENCE_OPEN = '```amplify-patch';
const FENCE_CLOSE = '```';
const FIELD_OPEN_RE = /<<field:([A-Za-z][A-Za-z0-9_]*)>>/g;
const FIELD_CLOSE = '<</field>>';

// ─────────────────────────────────────────────────────────────────────────────
// Tolerant partial JSON
// ─────────────────────────────────────────────────────────────────────────────

export interface PartialJsonResult {
    /** Best-effort value parsed so far. `undefined` when nothing usable was found. */
    value: unknown;
    /** True when the value (and every nested value) was closed in the input. */
    complete: boolean;
}

/**
 * Parse a JSON value that may be cut off at any point. Incomplete strings yield the
 * decoded text so far; incomplete objects/arrays yield the members parsed so far
 * (an object member whose value has not started is omitted). Paths of values that
 * are still open are reported through `openPaths` when supplied.
 */
export function parsePartialJsonValue(input: string, openPaths?: Set<string>): PartialJsonResult {
    const p = new Parser(input, openPaths);
    p.ws();
    if (p.eof()) return { value: undefined, complete: false };
    const r = p.value('');
    return r ?? { value: undefined, complete: false };
}

class Parser {
    i = 0;
    constructor(private s: string, private open?: Set<string>) {}

    eof() { return this.i >= this.s.length; }
    ws() { while (this.i < this.s.length && /\s/.test(this.s[this.i])) this.i++; }

    private markOpen(path: string) { this.open?.add(path); }

    /** Returns null when the next token is not a JSON value (stops parsing). */
    value(path: string): PartialJsonResult | null {
        this.ws();
        if (this.eof()) return null;
        const c = this.s[this.i];
        if (c === '{') return this.object(path);
        if (c === '[') return this.array(path);
        if (c === '"') return this.string(path);
        if (c === '-' || (c >= '0' && c <= '9')) return this.number(path);
        return this.literal(path);
    }

    private literal(path: string): PartialJsonResult | null {
        const rest = this.s.slice(this.i);
        for (const [word, val] of [['null', null], ['true', true], ['false', false]] as const) {
            if (rest.startsWith(word)) {
                this.i += word.length;
                return { value: val, complete: true };
            }
            // Cut off mid-literal (e.g. "nu"): treat as not yet available.
            if (word.startsWith(rest) && rest.length > 0) {
                this.i = this.s.length;
                this.markOpen(path);
                return null;
            }
        }
        return null; // unknown token — stop
    }

    private number(path: string): PartialJsonResult | null {
        const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(this.s.slice(this.i));
        if (!m) { this.i = this.s.length; this.markOpen(path); return null; }
        this.i += m[0].length;
        // A number touching end-of-input may still be growing.
        const complete = !this.eof();
        if (!complete) this.markOpen(path);
        return { value: Number(m[0]), complete };
    }

    private string(path: string): PartialJsonResult {
        this.i++; // opening quote
        let out = '';
        while (this.i < this.s.length) {
            const c = this.s[this.i];
            if (c === '"') { this.i++; return { value: out, complete: true }; }
            if (c === '\\') {
                const n = this.s[this.i + 1];
                if (n === undefined) { this.i++; break; } // dangling backslash
                const simple: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
                if (n in simple) { out += simple[n]; this.i += 2; continue; }
                if (n === 'u') {
                    const hex = this.s.slice(this.i + 2, this.i + 6);
                    if (hex.length < 4) { this.i = this.s.length; break; } // cut off mid-escape
                    const code = parseInt(hex, 16);
                    if (!Number.isNaN(code)) out += String.fromCharCode(code);
                    this.i += 6;
                    continue;
                }
                out += n; // unknown escape: keep the character
                this.i += 2;
                continue;
            }
            out += c;
            this.i++;
        }
        this.markOpen(path);
        return { value: out, complete: false };
    }

    private array(path: string): PartialJsonResult {
        this.i++; // [
        const arr: unknown[] = [];
        let complete = true;
        for (;;) {
            this.ws();
            if (this.eof()) { complete = false; break; }
            if (this.s[this.i] === ']') { this.i++; return { value: arr, complete: complete && true }; }
            if (this.s[this.i] === ',') { this.i++; continue; }
            const start = this.i;
            const r = this.value(`${path}[${arr.length}]`);
            if (!r) { complete = false; break; }
            arr.push(r.value);
            if (!r.complete) complete = false;
            if (this.i === start) break; // safety: no progress
        }
        this.markOpen(path);
        return { value: arr, complete: false };
    }

    private object(path: string): PartialJsonResult {
        this.i++; // {
        const obj: Record<string, unknown> = {};
        let allMembersComplete = true;
        for (;;) {
            this.ws();
            if (this.eof()) break;
            const c = this.s[this.i];
            if (c === '}') { this.i++; return { value: obj, complete: allMembersComplete }; }
            if (c === ',') { this.i++; continue; }
            if (c !== '"') break; // malformed — stop
            const keyStart = this.i;
            const key = this.string('');
            if (!key.complete) break;
            this.ws();
            if (this.eof() || this.s[this.i] !== ':') break;
            this.i++;
            this.ws();
            if (this.eof()) break; // value not started — omit the member
            const childPath = path ? `${path}.${key.value}` : String(key.value);
            const r = this.value(childPath);
            if (!r) break;
            obj[key.value as string] = r.value;
            if (!r.complete) allMembersComplete = false;
            if (this.i === keyStart) break; // safety: no progress
        }
        this.markOpen(path);
        return { value: obj, complete: false };
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Reply splitting
// ─────────────────────────────────────────────────────────────────────────────

export interface ParsedReply {
    /** The prose shown in the chat bubble (patch block removed). */
    prose: string;
    /** True once the opening fence has been seen. */
    hasPatch: boolean;
    /** True once the closing fence has been seen. */
    patchClosed: boolean;
    /** Short-field JSON parsed so far (`changes` / `suggestions`). */
    json: { changes: Record<string, unknown>; suggestions: Record<string, unknown> };
    /** Top-level `changes.*` keys whose JSON value is complete. */
    completeJsonFields: Set<string>;
    /** Long-text sections: value so far + whether `<</field>>` was seen. */
    longFields: Record<string, { value: string; complete: boolean }>;
}

/**
 * Split accumulated reply text into prose and patch, parsing the patch as far as it
 * has arrived. Safe to call on every chunk.
 */
export function parseReply(text: string): ParsedReply {
    const result: ParsedReply = {
        prose: text,
        hasPatch: false,
        patchClosed: false,
        json: { changes: {}, suggestions: {} },
        completeJsonFields: new Set(),
        longFields: {},
    };

    const open = text.indexOf(PATCH_FENCE_OPEN);
    if (open === -1) {
        // Hide a fence that is still arriving ("```amp…") so it never flashes in the bubble.
        result.prose = stripTrailingPartialFence(text);
        return result;
    }

    result.hasPatch = true;
    const bodyStart = text.indexOf('\n', open + PATCH_FENCE_OPEN.length);
    let body = bodyStart === -1 ? '' : text.slice(bodyStart + 1);
    let after = '';

    const close = findClosingFence(body);
    if (close !== -1) {
        result.patchClosed = true;
        after = body.slice(close + FENCE_CLOSE.length);
        body = body.slice(0, close);
    }
    result.prose = (text.slice(0, open).trimEnd() + (after.trim() ? `\n\n${after.trim()}` : '')).trim();

    // Long-text sections.
    const firstField = body.search(FIELD_OPEN_RE);
    const jsonPart = firstField === -1 ? body : body.slice(0, firstField);
    if (firstField !== -1) {
        const re = new RegExp(FIELD_OPEN_RE.source, 'g');
        re.lastIndex = firstField;
        let m: RegExpExecArray | null;
        while ((m = re.exec(body)) !== null) {
            const name = m[1];
            const start = m.index + m[0].length;
            const end = body.indexOf(FIELD_CLOSE, start);
            const raw = end === -1 ? stripTrailingPartial(body.slice(start), FIELD_CLOSE) : body.slice(start, end);
            result.longFields[name] = { value: trimSectionEdges(raw), complete: end !== -1 };
            if (end === -1) break;
            re.lastIndex = end + FIELD_CLOSE.length;
        }
    }

    // Short-field JSON.
    const jsonStart = jsonPart.indexOf('{');
    if (jsonStart !== -1) {
        const openPaths = new Set<string>();
        const { value } = parsePartialJsonValue(jsonPart.slice(jsonStart), openPaths);
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            const v = value as Record<string, unknown>;
            if (isPlainObject(v.changes)) result.json.changes = v.changes as Record<string, unknown>;
            if (isPlainObject(v.suggestions)) result.json.suggestions = v.suggestions as Record<string, unknown>;
            for (const key of Object.keys(result.json.changes)) {
                const p = `changes.${key}`;
                const stillOpen = Array.from(openPaths).some((o) => o === p || o.startsWith(`${p}.`) || o.startsWith(`${p}[`));
                if (!stillOpen) result.completeJsonFields.add(key);
            }
        }
    }

    return result;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** The closing ``` must be on its own line and outside any long-text section. */
function findClosingFence(body: string): number {
    let i = 0;
    while (i < body.length) {
        const fieldOpen = body.slice(i).search(FIELD_OPEN_RE);
        const fence = indexOfLineFence(body, i);
        if (fence === -1) return -1;
        if (fieldOpen !== -1 && i + fieldOpen < fence) {
            const end = body.indexOf(FIELD_CLOSE, i + fieldOpen);
            if (end === -1) return -1; // still inside a long field
            i = end + FIELD_CLOSE.length;
            continue;
        }
        return fence;
    }
    return -1;
}

function indexOfLineFence(body: string, from: number): number {
    let idx = from;
    while ((idx = body.indexOf(FENCE_CLOSE, idx)) !== -1) {
        const lineStart = idx === 0 || body[idx - 1] === '\n';
        const restOfLine = body.slice(idx + 3).split('\n', 1)[0];
        if (lineStart && restOfLine.trim() === '') return idx;
        idx += 3;
    }
    return -1;
}

/** Remove a trailing prefix of `marker` (e.g. "<</fie") that may be the start of it. */
function stripTrailingPartial(s: string, marker: string): string {
    for (let k = Math.min(marker.length - 1, s.length); k > 0; k--) {
        if (s.endsWith(marker.slice(0, k))) return s.slice(0, -k);
    }
    return s;
}

function stripTrailingPartialFence(s: string): string {
    const lastLine = s.slice(s.lastIndexOf('\n') + 1);
    if (lastLine.length > 0 && PATCH_FENCE_OPEN.startsWith(lastLine.trim()) && lastLine.trim().startsWith('`')) {
        return s.slice(0, s.length - lastLine.length).trimEnd();
    }
    return s;
}

/** Drop the newline right after `<<field:x>>` and right before `<</field>>`. */
function trimSectionEdges(raw: string): string {
    const v = raw.startsWith('\r\n') ? raw.slice(2) : raw.startsWith('\n') ? raw.slice(1) : raw;
    // While open, a trailing newline may be the one before `<</field>>`; hold it back so the
    // live value is always a prefix of the final one.
    return v.replace(/\r?\n$/, '');
}

// ─────────────────────────────────────────────────────────────────────────────
// Final outcome
// ─────────────────────────────────────────────────────────────────────────────

export interface FinalReply {
    prose: string;
    /** Every field value the reply set (JSON + long sections). Long sections win. */
    changes: Record<string, unknown>;
    suggestions: Record<string, unknown>;
    /** Stream ended before the patch closed: values listed in `incompleteFields` must not be kept. */
    truncated: boolean;
    incompleteFields: string[];
}

/** Interpret the complete reply once the stream has ended. */
export function finalizeReply(text: string): FinalReply {
    const parsed = parseReply(text);
    const changes: Record<string, unknown> = {};
    const incomplete: string[] = [];

    for (const [k, v] of Object.entries(parsed.json.changes)) {
        if (parsed.completeJsonFields.has(k)) changes[k] = v;
        else incomplete.push(k);
    }
    for (const [k, f] of Object.entries(parsed.longFields)) {
        if (f.complete) changes[k] = f.value;
        else incomplete.push(k);
    }

    return {
        prose: parsed.prose,
        changes,
        suggestions: parsed.json.suggestions,
        truncated: parsed.hasPatch && (!parsed.patchClosed || incomplete.length > 0),
        incompleteFields: incomplete,
    };
}
