import { describe, expect, it } from 'vitest';

import { Prompt } from '@/types/prompt';
import { syncAssistants } from '@/utils/app/assistants';
import { baseAssistantFolder } from '@/utils/app/basePrompts';
import {
  decodeImportedAssistant,
  encodeImportedAssistant,
  isImportedAssistantPrompt,
  mergeImportedAssistants,
} from '@/utils/app/importedAssistants';

const imported = (id: string, name: string, extra: Partial<Prompt> = {}, data: any = {}): Prompt =>
  ({
    id,
    name,
    description: '',
    content: 'Be helpful.',
    type: 'root',
    folderId: baseAssistantFolder.id,
    data: {
      assistant: { id, definition: { assistantId: `ast-${id}`, name, tags: [] } },
      noShare: true,
      noEdit: true,
      noDelete: true,
      noCopy: true,
      sharedAssistant: { sharedBy: 'a@example.com', sharedAt: 1, note: 'n' },
      ...data,
    },
    ...extra,
  }) as Prompt;

describe('isImportedAssistantPrompt', () => {
  it('accepts a read-only assistant and rejects other prompts', () => {
    expect(isImportedAssistantPrompt(imported('1', 'A'))).toBe(true);
    expect(isImportedAssistantPrompt(imported('1', 'A', {}, { noShare: false }))).toBe(false);
    expect(isImportedAssistantPrompt(imported('1', 'A', { groupId: 'g' }))).toBe(false);
    expect(isImportedAssistantPrompt({ id: 'p', name: 'p', data: { noShare: true } } as unknown as Prompt)).toBe(false);
    expect(
      isImportedAssistantPrompt(
        imported('1', 'A', {}, { assistant: { id: '1', definition: { tags: ['amplify:system'] } } }),
      ),
    ).toBe(false);
  });
});

describe('encode / decode', () => {
  it('round-trips a prompt including provenance', () => {
    const p = imported('1', 'A');
    expect(decodeImportedAssistant(encodeImportedAssistant(p))).toEqual(p);
  });

  it('keeps tag-like text in instructions out of the stored string', () => {
    const p = imported('1', 'A', { content: 'Use <context>{{doc}}</context> and a < b > c' });
    const stored = encodeImportedAssistant(p);
    // the server strips <...> from stored strings, so none may appear
    expect(stored.payload).not.toMatch(/<[^>]+>/);
    expect(stored.payload).not.toContain('<');
    expect(decodeImportedAssistant(stored)?.content).toBe(p.content);
  });

  it('returns null for unusable records', () => {
    expect(decodeImportedAssistant(undefined)).toBeNull();
    expect(decodeImportedAssistant({ payload: 'not json' })).toBeNull();
    expect(decodeImportedAssistant({ payload: JSON.stringify({ id: 'x', name: 'x' }) })).toBeNull();
    expect(decodeImportedAssistant({ payload: JSON.stringify({ name: 'x', data: { assistant: {} } }) })).toBeNull();
  });
});

describe('mergeImportedAssistants', () => {
  it('adds saved assistants that this browser does not have', () => {
    const merged = mergeImportedAssistants([imported('1', 'A')], [imported('2', 'B')], new Set(), []);
    expect(merged.map((p) => p.id)).toEqual(['1', '2']);
  });

  it('prefers the local copy and skips names the user already owns', () => {
    const local = imported('1', 'A', { folderId: 'my-folder' });
    const merged = mergeImportedAssistants(
      [local],
      [imported('1', 'A'), imported('3', 'Own')],
      new Set(['Own']),
      ['my-folder'],
    );
    expect(merged).toEqual([local]);
  });

  it('moves a saved assistant into the Assistants folder when its folder is missing here', () => {
    const [restored] = mergeImportedAssistants([], [imported('2', 'B', { folderId: 'gone' })], new Set(), []);
    expect(restored.folderId).toBe(baseAssistantFolder.id);
    const [kept] = mergeImportedAssistants([], [imported('2', 'B', { folderId: 'here' })], new Set(), ['here']);
    expect(kept.folderId).toBe('here');
  });
});

describe('syncAssistants with saved imports', () => {
  it('includes saved imports on a browser with empty local prompts', async () => {
    const result = await syncAssistants([], [], [], [imported('2', 'Shared one')]);
    expect(result.map((p) => p.name)).toEqual(['Shared one']);
    expect(result[0].data?.sharedAssistant?.sharedBy).toBe('a@example.com');
  });

  it('is unchanged when nothing is saved', async () => {
    const local = imported('1', 'A');
    const result = await syncAssistants([], [local], []);
    expect(result).toEqual([local]);
  });
});
