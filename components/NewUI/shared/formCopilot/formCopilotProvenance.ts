/**
 * formCopilotProvenance — who last changed each field, and what is safe to write.
 * React-free.
 *
 * User edits are detected by comparing values instead of wiring a "touched" call
 * into every input. During a turn the engine remembers, per field, the value at
 * send time and every value the AI wrote since. If the live value is none of
 * those, the user changed it: the AI stops touching that field for the rest of
 * the turn. Keeping every written value (not only the last) matters because the
 * form re-renders asynchronously — a value read just after a write can still be
 * the previous AI value, which is not a user edit.
 *
 * The field the user is focused on is never written.
 */

export type FieldValues = Record<string, unknown>;
/** Field → values the AI wrote this turn, oldest first. */
export type AiWrites = Record<string, unknown[]>;

export function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === undefined || a === null || b === undefined || b === null) return (a ?? '') === (b ?? '');
    try {
        return JSON.stringify(a) === JSON.stringify(b);
    } catch {
        return false;
    }
}

/** True when `current` is a value the engine knows about (start value or an AI write). */
export function isKnownValue(field: string, current: unknown, turnStart: FieldValues, aiWrites: AiWrites): boolean {
    if (sameValue(current, turnStart[field])) return true;
    return (aiWrites[field] ?? []).some((v) => sameValue(current, v));
}

export interface ApplyPlanInput {
    /** Validated values the AI wants right now. */
    proposed: FieldValues;
    /** Values when the request was sent. */
    turnStart: FieldValues;
    aiWrites: AiWrites;
    /** Live form values. */
    current: FieldValues;
    /** Fields the user has claimed during this turn (sticky). */
    userClaimed: Set<string>;
    /** Field currently focused by the user, if any. */
    focusedField?: string | null;
}

export interface ApplyPlan {
    toApply: FieldValues;
    /** Newly detected user edits (add to `userClaimed`). */
    newlyClaimed: string[];
    /** Skipped only because the field is focused right now (may apply later). */
    deferred: string[];
}

export function planApply(input: ApplyPlanInput): ApplyPlan {
    const { proposed, turnStart, aiWrites, current, userClaimed, focusedField } = input;
    const toApply: FieldValues = {};
    const newlyClaimed: string[] = [];
    const deferred: string[] = [];

    for (const [field, value] of Object.entries(proposed)) {
        if (userClaimed.has(field)) continue;
        if (!isKnownValue(field, current[field], turnStart, aiWrites)) {
            newlyClaimed.push(field);
            continue;
        }
        if (focusedField && focusedField === field) {
            deferred.push(field);
            continue;
        }
        const last = aiWrites[field]?.[aiWrites[field].length - 1];
        const alreadyThere = aiWrites[field]?.length ? sameValue(last, value) : sameValue(current[field], value);
        if (!alreadyThere) toApply[field] = value;
    }
    return { toApply, newlyClaimed, deferred };
}

export interface RevertPlanInput {
    fields: string[];
    turnStart: FieldValues;
    aiWrites: AiWrites;
    current: FieldValues;
}

export interface RevertPlan {
    restore: FieldValues;
    /** Fields the user (or a later AI turn) changed after this turn wrote them; left alone. */
    skipped: string[];
}

/** Undo (or roll back) AI writes, leaving any field that has been changed since. */
export function planRevert({ fields, turnStart, aiWrites, current }: RevertPlanInput): RevertPlan {
    const restore: FieldValues = {};
    const skipped: string[] = [];
    for (const field of fields) {
        const writes = aiWrites[field];
        if (!writes || writes.length === 0) continue;
        if (!writes.some((v) => sameValue(current[field], v))) {
            skipped.push(field);
            continue;
        }
        restore[field] = turnStart[field];
    }
    return { restore, skipped };
}
