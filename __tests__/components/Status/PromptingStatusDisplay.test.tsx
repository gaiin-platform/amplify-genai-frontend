// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { Status } from '@/types/workflow';

// Each card prints the exact status it was given, so the DOM is the consumer's full output.
vi.mock('@/components/Status/PromptStatus', () => ({
  PromptStatus: ({ status }: { status: Status }) => <pre>{JSON.stringify(status)}</pre>,
}));

import PromptingStatusDisplay from '@/components/Status/PromptingStatusDisplay';
import { mergedList, statusSequences } from '../../utils/app/fixtures/statusSequences';

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (statusHistory: Status[]): string => {
  act(() => root.render(<PromptingStatusDisplay statusHistory={statusHistory} />));
  return container.innerHTML;
};

describe('PromptingStatusDisplay with merged reasoning chunks', () => {
  it('renders the same cards, in the same order, with the same statuses for the merged list as for the per-chunk list', () => {
    for (const seq of statusSequences) {
      expect(render(mergedList(seq))).toBe(render(seq));
    }
  });

  it('renders one reasoning card holding the joined text of all chunks', () => {
    const chunk = (message: string): Status => ({
      id: 'reasoning', summary: 'Thinking Details:', message, type: 'info', inProgress: true, animated: true,
    });
    const html = render(mergedList([chunk('Let '), chunk('me '), chunk('think.')]));
    expect(container.querySelectorAll('pre')).toHaveLength(1);
    expect(html).toContain('"message":"Let me think."');
  });
});
