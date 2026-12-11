import { Prompt } from '@/types/prompt';

import {
  StoredImportedAssistant,
  decodeImportedAssistant,
  encodeImportedAssistant,
  isImportedAssistantPrompt,
} from '@/utils/app/importedAssistants';

import { createAppDataClient } from './userDataService';

const APP_ID = 'amplify-imported-assistants';
const ENTITY_TYPE = 'assistants';
const BATCH_SIZE = 25;
// the user data query returns at most this many items
export const IMPORTED_ASSISTANTS_QUERY_LIMIT = 100;

const importedAssistants = createAppDataClient(APP_ID).collection(ENTITY_TYPE);

/**
 * The imported assistants saved on the server for this user, or null if they could not be read
 * (so callers do not mistake a failed read for "nothing saved").
 */
export const listSavedImportedAssistants = async (): Promise<Prompt[] | null> => {
  try {
    const response = await importedAssistants.queryAll(IMPORTED_ASSISTANTS_QUERY_LIMIT);
    if (!response?.success || !Array.isArray(response.data)) return null;
    return response.data
      .map((item: any) => decodeImportedAssistant(item?.data))
      .filter((p: Prompt | null): p is Prompt => p !== null);
  } catch (e) {
    console.error('Failed to read saved imported assistants:', e);
    return null;
  }
};

/** Saves the imported assistants among `prompts` to the server. Never throws; returns true if all saved. */
export const saveImportedAssistants = async (prompts: Prompt[]): Promise<boolean> => {
  const items = prompts.filter(isImportedAssistantPrompt).map((p) => ({
    itemId: p.id,
    data: encodeImportedAssistant(p) as StoredImportedAssistant,
  }));
  if (items.length === 0) return true;
  try {
    let ok = true;
    for (let i = 0; i < items.length; i += BATCH_SIZE) {
      const response = await importedAssistants.batchPut(items.slice(i, i + BATCH_SIZE));
      if (!response?.success) ok = false;
    }
    if (!ok) console.error('Saving imported assistants was not accepted by the server');
    return ok;
  } catch (e) {
    console.error('Failed to save imported assistants:', e);
    return false;
  }
};
