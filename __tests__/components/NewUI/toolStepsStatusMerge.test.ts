import { describe, expect, it, vi } from 'vitest';

// The markdown renderer pulls in syntax highlighters that do not load under node;
// analyzeStatus never renders it.
vi.mock('@/components/Status/PromptStatusDetails', () => ({ PromptStatusDetails: () => null }));

import { analyzeStatus } from '@/components/NewUI/chat/NewUIToolStepsLayer';
import { mergedList, statusSequences } from '../../utils/app/fixtures/statusSequences';

describe('NewUIToolStepsLayer analyzeStatus with merged reasoning chunks', () => {
  it('returns the same call, visibility, reasoning flags and reasoning text for the merged list as for the per-chunk list', () => {
    for (const seq of statusSequences) {
      expect(analyzeStatus(mergedList(seq))).toEqual(analyzeStatus(seq));
    }
  });

  it('finds at least one sequence whose merged list is shorter, so the comparison covers real merges', () => {
    expect(statusSequences.some((seq) => mergedList(seq).length < seq.length)).toBe(true);
  });
});
