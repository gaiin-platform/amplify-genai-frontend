/**
 * promptCopilotAdapter — the AI builder's view of the prompt template form.
 * React-free: validation + field descriptions live here, the modal supplies
 * getSnapshot/apply.
 *
 * The AI may set: name, description, content. Never folder, type, data.*, group.
 */

import { z } from 'zod';
import type { FieldSpec, FieldValidation, FormCopilotAdapter } from '@/components/NewUI/shared/formCopilot/formCopilotTypes';
import { findVariableProblems } from './promptVariableSyntax';

export const PROMPT_NAME_MAX = 200;
export const PROMPT_DESCRIPTION_MAX = 1_000;
export const PROMPT_CONTENT_MAX = 32_000;

export const PROMPT_COPILOT_FIELDS: FieldSpec[] = [
    { name: 'name', label: 'Name', type: 'string', maxLength: PROMPT_NAME_MAX, elementId: 'pt-creation-name', help: 'Short, specific title.' },
    { name: 'description', label: 'Description', type: 'string', maxLength: PROMPT_DESCRIPTION_MAX, elementId: 'pt-creation-description', help: 'One or two sentences on when to use it.' },
    {
        name: 'content', label: 'Prompt', type: 'longText', maxLength: PROMPT_CONTENT_MAX, elementId: 'pt-creation-content',
        help: 'The template body sent to the AI when someone uses it.',
    },
];

const PromptChangesSchema = z.object({
    name: z.string().max(PROMPT_NAME_MAX),
    description: z.string().max(PROMPT_DESCRIPTION_MAX),
    content: z.string().max(PROMPT_CONTENT_MAX),
}).partial().strict();

const FIELD_NAMES = new Set(PROMPT_COPILOT_FIELDS.map((f) => f.name));

/**
 * Validate per field so one bad field never blocks the others. Unknown keys are
 * rejected (the AI cannot reach anything outside the listed fields).
 * `partial` = the value is still streaming; skip checks that only make sense once
 * it is complete (variable balance).
 */
export function validatePromptChanges(changes: Record<string, unknown>, partial = false): FieldValidation {
    const valid: Record<string, unknown> = {};
    const rejected: Record<string, string> = {};
    for (const [key, value] of Object.entries(changes)) {
        if (!FIELD_NAMES.has(key)) { rejected[key] = 'Not a field the AI can change.'; continue; }
        const r = PromptChangesSchema.safeParse({ [key]: value });
        if (!r.success) { rejected[key] = r.error.issues[0]?.message ?? 'Invalid value.'; continue; }
        let v = (r.data as Record<string, string>)[key];
        if (key === 'name') {
            v = v.replace(/\s+/g, ' ').trim();
            if (!v) { rejected[key] = 'Name cannot be empty.'; continue; }
        }
        if (key === 'description') v = v.replace(/\s+/g, ' ').trim();
        if (key === 'content' && !partial) {
            const problems = findVariableProblems(v);
            if (problems.length) { rejected[key] = problems.join(' '); continue; }
        }
        valid[key] = v;
    }
    return { valid, rejected };
}

export const PROMPT_COPILOT_INSTRUCTIONS = [
    'About prompt templates:',
    '- "content" is the text sent to the AI each time someone uses the template.',
    '- Placeholders the user fills in when using the template are written as {{name}} (required text), {{name:text(optional:true)}} (optional text), {{name:file}} (required file) or {{name:file(optional:true)}} (optional file).',
    '- Use short, readable placeholder names without spaces, e.g. {{topic}} or {{essay_file:file}}. Only add placeholders the user will really need to fill in.',
    '- If the user asks for a placeholder type other than text or file, explain that the form supports text and file.',
].join('\n');

export interface PromptAdapterDeps {
    mode: 'create' | 'edit';
    getValues: () => { name: string; description: string; content: string };
    setValues: (changes: Partial<{ name: string; description: string; content: string }>) => void;
}

export function createPromptCopilotAdapter(deps: PromptAdapterDeps): FormCopilotAdapter {
    return {
        kind: 'promptTemplate',
        mode: deps.mode,
        objectLabel: 'prompt template',
        fields: PROMPT_COPILOT_FIELDS,
        getSnapshot: () => ({ ...deps.getValues() }),
        validate: (changes) => validatePromptChanges(changes),
        validatePartial: (changes) => validatePromptChanges(changes, true),
        apply: (changes) => deps.setValues(changes as Partial<{ name: string; description: string; content: string }>),
        extraInstructions: PROMPT_COPILOT_INSTRUCTIONS,
        starters: deps.mode === 'create'
            ? [
                'A template that turns meeting notes into a summary with action items',
                'Help students get feedback on an essay they upload',
            ]
            : [
                'Make this clearer and more specific',
                'Add an optional placeholder for the audience',
            ],
    };
}
