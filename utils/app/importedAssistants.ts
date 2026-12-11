import { Prompt } from '@/types/prompt';
import { ReservedTags } from '@/types/tags';

import { baseAssistantFolder } from './basePrompts';

/**
 * Assistants a user imported (from a share, an export file or a workspace) are read-only copies
 * kept in the prompt list with `noShare`. They are not part of `listAssistants()`, so before they were
 * also saved server-side they only existed in the browser that imported them.
 */

const STORED_VERSION = 1;

const isAssistant = (prompt: Prompt) => Boolean(prompt.data?.assistant);

/** True for an imported (read-only, non-group, non-system) assistant prompt. */
export const isImportedAssistantPrompt = (prompt: Prompt): boolean => {
  if (!isAssistant(prompt) || !prompt.data?.noShare || prompt.groupId) return false;
  const tags = prompt.data?.assistant?.definition?.tags;
  return !(Array.isArray(tags) && tags.includes(ReservedTags.SYSTEM));
};

/** The shape stored in the user data service for one imported assistant. */
export interface StoredImportedAssistant {
  version: number;
  id: string;
  name: string;
  /** The prompt as JSON with `<` and `>` escaped (see encodeImportedAssistant). */
  payload: string;
}

/**
 * The user data service strips anything that looks like an HTML tag from stored strings. Assistant
 * instructions often contain tag-like text (for example `<context>` blocks), so the prompt is stored
 * as JSON with `<` and `>` written as `\u003c` / `\u003e`; JSON.parse turns them back.
 */
export const encodeImportedAssistant = (prompt: Prompt): StoredImportedAssistant => ({
  version: STORED_VERSION,
  id: prompt.id,
  name: prompt.name,
  payload: JSON.stringify(prompt).replace(/</g, '\\u003c').replace(/>/g, '\\u003e'),
});

/** Reads one stored record back into a prompt. Returns null for anything that is not a usable assistant prompt. */
export const decodeImportedAssistant = (stored: unknown): Prompt | null => {
  try {
    const record = stored as Partial<StoredImportedAssistant> | null | undefined;
    if (!record || typeof record.payload !== 'string') return null;
    const prompt = JSON.parse(record.payload) as Prompt;
    if (!prompt || typeof prompt.id !== 'string' || !prompt.id || !isAssistant(prompt)) return null;
    return prompt;
  } catch {
    return null;
  }
};

/**
 * Combine the imported assistants found in local storage with the ones saved on the server.
 * A local copy wins when both exist (it carries the folder the user put it in). A saved copy is skipped
 * when the user's own server assistants already have one with that name, matching how local copies are
 * treated. Saved copies in a folder this browser does not have go to the base Assistants folder.
 */
export const mergeImportedAssistants = (
  local: Prompt[],
  saved: Prompt[],
  ownAssistantNames: Set<string>,
  folderIds: string[],
): Prompt[] => {
  const localIds = new Set(local.map((p) => p.id));
  const restored = saved
    .filter((p) => isImportedAssistantPrompt(p) && !localIds.has(p.id) && !ownAssistantNames.has(p.name))
    .map((p) =>
      p.folderId && p.folderId !== baseAssistantFolder.id && !folderIds.includes(p.folderId)
        ? { ...p, folderId: baseAssistantFolder.id }
        : p,
    );
  return [...local, ...restored];
};
