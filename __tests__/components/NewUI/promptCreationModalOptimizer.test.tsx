// @vitest-environment jsdom
import React from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import HomeContext, { type HomeContextProps } from '@/components/Home/home.context';
import { initialState } from '@/components/Home/home.state';
import { NewUIPromptCreationModal } from '@/components/NewUI/views/NewUIPromptCreationModal';
import type { Prompt } from '@/types/prompt';

const { promptForData, toastError } = vi.hoisted(() => ({
  promptForData: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@/utils/app/llm', () => ({ promptForData }));
vi.mock('react-hot-toast', () => ({ default: { error: toastError } }));
vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: null, status: 'unauthenticated' }),
}));

const MODEL = { id: 'advanced-model', name: 'Advanced', outputTokenLimit: 4000 };
const reply = (text: string) => `Changes: audience.\n/OPTIMIZE_PROMPT_START\n${text}\n/OPTIMIZE_PROMPT_END`;

const PROMPT = {
  id: 'p1',
  name: 'Summarizer',
  description: '',
  content: 'Summarize {{Article}}',
  folderId: null,
  type: 'prompt',
} as unknown as Prompt;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  promptForData.mockReset();
  toastError.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

function render(flag: boolean) {
  const context = {
    state: {
      ...initialState,
      featureFlags: { promptOptimizer: flag, uploadDocuments: true },
      chatEndpoint: 'https://chat.example/endpoint',
    },
    dispatch: vi.fn(),
    getDefaultModel: () => MODEL,
  } as unknown as HomeContextProps;

  act(() =>
    root.render(
      <HomeContext.Provider value={context}>
        <NewUIPromptCreationModal prompt={PROMPT} onSave={vi.fn()} onCancel={vi.fn()} onUpdatePrompt={vi.fn()} />
      </HomeContext.Provider>,
    ),
  );
}

const optimizeButton = () =>
  host.querySelector<HTMLButtonElement>('button[aria-label="Optimize prompt template"]');

/** The variable names listed in the Variables section, in order. */
const variableNames = () => {
  const heading = Array.from(host.querySelectorAll('p')).find((p) => p.textContent === 'Variables');
  if (!heading) return [];
  const section = heading.parentElement!.parentElement!;
  return Array.from(section.children)
    .slice(1)
    .map((row) => row.querySelector('span')!.textContent);
};

describe('NewUIPromptCreationModal with the prompt optimizer', () => {
  it('lists a variable the optimized body adds in the Variables section', async () => {
    render(true);
    expect(variableNames()).toEqual(['Article']);
    promptForData.mockResolvedValueOnce(reply('Act as an editor. Summarize {{Article}} for {{Audience}}.'));

    await act(async () => {
      optimizeButton()!.click();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });

    expect(host.querySelector<HTMLTextAreaElement>('#pt-creation-content')!.value).toBe(
      'Act as an editor. Summarize {{Article}} for {{Audience}}.',
    );
    expect(variableNames()).toEqual(['Article', 'Audience']);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('renders no optimize button when the promptOptimizer flag is off', () => {
    render(false);
    expect(host.querySelector('button[aria-label^="Optimize"]')).toBeNull();
    expect(variableNames()).toEqual(['Article']);
  });
});
