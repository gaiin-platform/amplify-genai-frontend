// @vitest-environment jsdom
import React from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import HomeContext, { type HomeContextProps } from '@/components/Home/home.context';
import { initialState } from '@/components/Home/home.state';
import { NewUIAssistantCreationModal } from '@/components/NewUI/views/NewUIAssistantCreationModal';

const { promptForData, toastError } = vi.hoisted(() => ({
  promptForData: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@/utils/app/llm', () => ({ promptForData }));
vi.mock('react-hot-toast', () => ({ default: { error: toastError, success: vi.fn() } }));
vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: null, status: 'unauthenticated' }),
}));

const MODEL = { id: 'advanced-model', name: 'Advanced', outputTokenLimit: 4000 };
const reply = (text: string) => `Changes: role.\n/OPTIMIZE_PROMPT_START\n${text}\n/OPTIMIZE_PROMPT_END`;

const ORIGINAL = 'Answer questions about the course. Today is {{datetime}}.';
const OPTIMIZED = 'You are a course assistant. Today is {{datetime}}. Answer questions about the course clearly.';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  // An empty in-memory store: the modal reads saved settings from localStorage while it mounts.
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
  });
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
  vi.unstubAllGlobals();
});

function render(flag: boolean) {
  const context = {
    state: {
      ...initialState,
      featureFlags: { promptOptimizer: flag, uploadDocuments: true },
      chatEndpoint: 'https://chat.example/endpoint',
    },
    dispatch: vi.fn(),
    setLoadingMessage: vi.fn(),
    getDefaultModel: () => MODEL,
  } as unknown as HomeContextProps;

  act(() =>
    root.render(
      <HomeContext.Provider value={context}>
        <NewUIAssistantCreationModal onClose={vi.fn()} />
      </HomeContext.Provider>,
    ),
  );
}

const optimizeButton = () =>
  document.querySelector<HTMLButtonElement>('button[aria-label="Optimize instructions"]');
const undoButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Undo optimization"]');
const instructionsField = () => document.querySelector<HTMLTextAreaElement>('#ast-creation-instructions')!;
const instructionsLabel = () =>
  Array.from(document.querySelectorAll('label')).find((l) => l.textContent?.trim() === 'Instructions / System Prompt')!;

/** Types into a controlled textarea the way React listens for it. */
function typeInto(field: HTMLTextAreaElement, text: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setValue.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function settle(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

describe('NewUIAssistantCreationModal with the prompt optimizer', () => {
  it('puts the optimize button in the Instructions label row and keeps the label tied to the textarea', () => {
    render(true);
    const label = instructionsLabel();
    const button = optimizeButton();

    expect(label).toBeTruthy();
    expect(button).not.toBeNull();
    expect(label.parentElement!.contains(button)).toBe(true);
    expect(label.htmlFor).toBe('ast-creation-instructions');
    expect(document.getElementById(label.htmlFor)).toBe(instructionsField());
  });

  it('replaces the instructions with the optimized text and restores them on undo', async () => {
    render(true);
    typeInto(instructionsField(), ORIGINAL);
    expect(instructionsField().value).toBe(ORIGINAL);
    promptForData.mockResolvedValueOnce(reply(OPTIMIZED));

    await settle(() => optimizeButton()!.click());

    expect(promptForData).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(instructionsField().value).toBe(OPTIMIZED);

    await settle(() => undoButton()!.click());

    expect(instructionsField().value).toBe(ORIGINAL);
    expect(undoButton()).toBeNull();
  });

  it('renders the plain label with no optimize button when the promptOptimizer flag is off', () => {
    render(false);
    const label = instructionsLabel();

    expect(optimizeButton()).toBeNull();
    expect(label).toBeTruthy();
    expect(label.htmlFor).toBe('ast-creation-instructions');
    expect(label.parentElement!.contains(instructionsField())).toBe(true);
    expect(label.parentElement!.querySelector('[aria-label="Optimize instructions"]')).toBeNull();
  });
});
