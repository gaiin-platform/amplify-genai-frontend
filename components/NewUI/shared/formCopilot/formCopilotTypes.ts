/**
 * formCopilotTypes — shared types for the AI builder chat that sits beside a
 * creation/edit form (prompt templates, assistants, scheduled tasks).
 *
 * The form keeps owning its state. The copilot only reads a snapshot at send time
 * and writes through the adapter, so manual edits are always what the AI sees.
 *
 * No React imports.
 */

export type FormCopilotKind = 'promptTemplate' | 'assistant' | 'scheduledTask';

export type FieldValueType =
    /** Short single-line text, sent as JSON. */
    | 'string'
    /** Long text (markdown, instructions, template body), sent in a <<field:…>> section. */
    | 'longText'
    | 'stringArray'
    | 'boolean';

export interface FieldSpec {
    name: string;
    /** Label shown in chips ("Name", "Prompt"). */
    label: string;
    type: FieldValueType;
    maxLength?: number;
    /** Guidance for the model about this field. */
    help?: string;
    /** DOM id of the input, used to avoid writing into the field the user is typing in. */
    elementId?: string;
}

export interface FieldValidation {
    /** Values that passed validation, normalised. */
    valid: Record<string, unknown>;
    /** Field → reason it was rejected. */
    rejected: Record<string, string>;
}

export interface FormCopilotAdapter {
    kind: FormCopilotKind;
    mode: 'create' | 'edit';
    /** "prompt template", "assistant", "scheduled task". */
    objectLabel: string;
    fields: FieldSpec[];
    /** The current form values the AI may read (fields above plus any read-only context). */
    getSnapshot(): Record<string, unknown>;
    /** Strict validation of values the AI wants to write. Unknown fields must be rejected. */
    validate(changes: Record<string, unknown>): FieldValidation;
    /**
     * Lighter validation for values that are still streaming (e.g. skip "balanced {{ }}"
     * checks). Defaults to `validate`. The final value always goes through `validate`.
     */
    validatePartial?(changes: Record<string, unknown>): FieldValidation;
    /** Write values into the form. Called with already-validated values only. */
    apply(changes: Record<string, unknown>): void;
    /** Object-specific rules appended to the system prompt. */
    extraInstructions?: string;
    /** Starter prompts shown when the chat is empty. */
    starters?: string[];
}

export interface AppliedTurnSummary {
    applied: string[];
    /** Fields the AI wanted to change but the user was editing. */
    keptUserEdit: string[];
    /** Fields the AI sent that failed validation (field → reason). */
    rejected: Record<string, string>;
    /** Stream ended before these fields finished; they were restored. */
    truncated: string[];
}

export interface CopilotMessage {
    id: string;
    role: 'user' | 'assistant';
    content: string;
    /** Assistant turns only. */
    summary?: AppliedTurnSummary;
    /** Assistant turns only: the turn has been undone. */
    undone?: boolean;
    /** Assistant turns only: still streaming. */
    pending?: boolean;
    error?: string;
}
