/**
 * promptVariableSyntax — the `{{variable}}` syntax the prompt template editor writes.
 * Moved out of NewUIPromptCreationModal so the AI builder adapter can share it.
 * React-free.
 *
 *   text required  → {{varname}}
 *   text optional  → {{varname:text(optional:true)}}
 *   file required  → {{varname:file}}
 *   file optional  → {{varname:file(optional:true)}}
 */

import { parsePromptVariables, parsePromptVariableValues, getType, getName } from '@/utils/app/prompts';

export interface VarOption {
    /** Name portion — the part before `:` in the raw variable string. */
    name: string;
    type: 'text' | 'file';
    optional: boolean;
}

/** Build the canonical variable syntax string for a given option. */
export const buildVarSyntax = (name: string, type: 'text' | 'file', optional: boolean): string => {
    if (type === 'text' && !optional) return `{{${name}}}`;
    if (type === 'text' && optional) return `{{${name}:text(optional:true)}}`;
    if (type === 'file' && !optional) return `{{${name}:file}}`;
    return `{{${name}:file(optional:true)}}`;
};

/**
 * Replace every occurrence of a variable (by name) in content with new syntax.
 * Uses the same regex strategy as PromptModal.tsx#handleUpdateVariableOptionValues.
 */
export const replaceVarInContent = (content: string, varName: string, newSyntax: string): string => {
    const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const search = new RegExp(`\\{\\{\\s*${escaped}\\s*(\\s*:\\s*(.*?)\\s*(\\(.*?\\))?)?\\s*\\}\\}`, 'g');
    return content.replace(search, newSyntax);
};

/**
 * Sync variable option state with the current content:
 *   - Remove vars no longer in content
 *   - Keep type/optional for existing vars
 *   - Add new vars with type/optional parsed from their syntax
 */
export const syncVarOptions = (content: string, current: VarOption[]): VarOption[] => {
    const currentMap = new Map(current.map((v) => [v.name, v]));
    const rawVars = parsePromptVariables(content);
    const seenNames = new Set<string>();
    const result: VarOption[] = [];

    for (const rawVar of rawVars) {
        const name = getName(rawVar);
        if (seenNames.has(name)) continue;
        seenNames.add(name);

        const existing = currentMap.get(name);
        if (existing) {
            result.push(existing);
        } else {
            const parsedType = getType(rawVar);
            const type: 'text' | 'file' = parsedType === 'file' ? 'file' : 'text';
            const opts = parsePromptVariableValues(rawVar);
            result.push({ name, type, optional: !!opts.optional });
        }
    }

    return result;
};

/** Variable types the template filler understands (utils/app/prompts defaultVariableFillOptions). */
export const KNOWN_VARIABLE_TYPES = ['text', 'file', 'files', 'options', 'conversation', 'template', 'uniqueId'] as const;

/** Problems with the `{{…}}` placeholders in a template body (empty when fine). */
export const findVariableProblems = (content: string): string[] => {
    const problems: string[] = [];
    const opens = (content.match(/\{\{/g) ?? []).length;
    const closes = (content.match(/\}\}/g) ?? []).length;
    if (opens !== closes) problems.push('Unbalanced {{ }} in the template.');
    for (const raw of parsePromptVariables(content)) {
        const name = getName(raw).trim();
        if (!name) { problems.push('A variable has no name.'); continue; }
        const type = raw.includes(':') ? getType(raw).trim() : 'text';
        if (!(KNOWN_VARIABLE_TYPES as readonly string[]).includes(type)) {
            problems.push(`Unknown variable type "${type}" in {{${raw}}}.`);
        }
    }
    return Array.from(new Set(problems));
};
