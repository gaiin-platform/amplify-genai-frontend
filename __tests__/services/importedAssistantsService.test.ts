import { beforeEach, describe, expect, it, vi } from 'vitest';

const { queryAll, batchPut } = vi.hoisted(() => ({ queryAll: vi.fn(), batchPut: vi.fn() }));

vi.mock('@/services/userDataService', () => ({
  createAppDataClient: () => ({ collection: () => ({ queryAll, batchPut }) }),
}));

import { Prompt } from '@/types/prompt';
import { listSavedImportedAssistants, saveImportedAssistants } from '@/services/importedAssistantsService';
import { encodeImportedAssistant } from '@/utils/app/importedAssistants';

const prompt = (id: string, noShare = true): Prompt =>
  ({
    id,
    name: id,
    description: '',
    content: '',
    type: 'root',
    folderId: null,
    data: { assistant: { id, definition: { name: id } }, noShare },
  }) as Prompt;

beforeEach(() => {
  queryAll.mockReset();
  batchPut.mockReset();
});

describe('listSavedImportedAssistants', () => {
  it('decodes stored records and drops unreadable ones', async () => {
    queryAll.mockResolvedValue({
      success: true,
      data: [{ data: encodeImportedAssistant(prompt('a')) }, { data: { payload: '{bad' } }],
    });
    const result = await listSavedImportedAssistants();
    expect(result?.map((p) => p.id)).toEqual(['a']);
  });

  it('returns null (not an empty list) when the read fails', async () => {
    queryAll.mockResolvedValue({ success: false });
    expect(await listSavedImportedAssistants()).toBeNull();
    queryAll.mockRejectedValue(new Error('network'));
    expect(await listSavedImportedAssistants()).toBeNull();
  });
});

describe('saveImportedAssistants', () => {
  it('saves only imported assistants, keyed by prompt id', async () => {
    batchPut.mockResolvedValue({ success: true });
    expect(await saveImportedAssistants([prompt('a'), prompt('b', false)])).toBe(true);
    expect(batchPut).toHaveBeenCalledTimes(1);
    expect(batchPut.mock.calls[0][0].map((i: any) => i.itemId)).toEqual(['a']);
  });

  it('does nothing when there is nothing to save', async () => {
    expect(await saveImportedAssistants([prompt('b', false)])).toBe(true);
    expect(batchPut).not.toHaveBeenCalled();
  });

  it('sends large sets in batches of 25 and reports a failed batch', async () => {
    batchPut.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false });
    const many = Array.from({ length: 30 }, (_, i) => prompt(`p${i}`));
    expect(await saveImportedAssistants(many)).toBe(false);
    expect(batchPut.mock.calls.map((c) => c[0].length)).toEqual([25, 5]);
  });

  it('never throws', async () => {
    batchPut.mockRejectedValue(new Error('boom'));
    expect(await saveImportedAssistants([prompt('a')])).toBe(false);
  });
});
