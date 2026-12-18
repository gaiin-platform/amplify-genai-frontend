import { Prompt } from '@/types/prompt';
import { createEmptyPrompt } from '@/utils/app/prompts';

/**
 * A new template starts with an empty name so the editor shows its "Give your template a name"
 * placeholder, and it is not added to the prompts store until the user saves it.
 */
export const createTemplateDraft = (): Prompt => createEmptyPrompt('', null);

/** Replaces the prompt with the same id, or appends it when it is not in the list yet (a saved draft). */
export const upsertPrompt = (prompts: Prompt[], updated: Prompt): Prompt[] =>
  prompts.some((p) => p.id === updated.id)
    ? prompts.map((p) => (p.id === updated.id ? updated : p))
    : [...prompts, updated];
