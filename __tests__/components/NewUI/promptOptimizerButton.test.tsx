// @vitest-environment jsdom
import React, { useState } from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import HomeContext, { type HomeContextProps } from '@/components/Home/home.context';
import { initialState } from '@/components/Home/home.state';
import { PromptOptimizerButton } from '@/components/NewUI/shared/PromptOptimizerButton';
import type { OptimizerMode } from '@/utils/app/promptOptimizer';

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
const reply = (text: string) => `Changes: role.\n/OPTIMIZE_PROMPT_START\n${text}\n/OPTIMIZE_PROMPT_END`;
const OPTIMIZED = 'Act as an expert editor. Summarize {{Article}} in five bullet points.';

let host: HTMLDivElement;
let root: Root;
let setFieldFromOutside: (text: string) => void = () => {};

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

/** A field that owns its text, the way the dialogs do. */
const Field: React.FC<{ initial: string; mode: OptimizerMode; onChangeSpy?: (t: string) => void }> = ({
  initial,
  mode,
  onChangeSpy,
}) => {
  const [text, setText] = useState(initial);
  setFieldFromOutside = setText;
  return (
    <>
      <textarea id="field" value={text} onChange={(e) => setText(e.target.value)} />
      <PromptOptimizerButton
        mode={mode}
        value={text}
        onChange={(t) => {
          onChangeSpy?.(t);
          setText(t);
        }}
      />
    </>
  );
};

function render(
  initial: string,
  { flag = true, mode = 'promptTemplate' as OptimizerMode, onChangeSpy }: { flag?: boolean; mode?: OptimizerMode; onChangeSpy?: (t: string) => void } = {},
) {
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
        <Field initial={initial} mode={mode} onChangeSpy={onChangeSpy} />
      </HomeContext.Provider>,
    ),
  );
}

const optimizeButton = () =>
  host.querySelector<HTMLButtonElement>('button[aria-label^="Optimize"]');
const undoButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Undo optimization"]');
const fieldText = () => host.querySelector<HTMLTextAreaElement>('#field')!.value;
const inlineError = () => host.querySelector('[role="alert"]');

/** A promptForData call that stays pending until the test resolves it. */
function pendingReply() {
  let resolve: (value: string | null) => void = () => {};
  promptForData.mockImplementationOnce(() => new Promise<string | null>((r) => { resolve = r; }));
  return (value: string | null) => resolve(value);
}

async function settle(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

describe('PromptOptimizerButton', () => {
  it('renders nothing when the promptOptimizer flag is off', () => {
    render('Summarize {{Article}}', { flag: false });
    expect(optimizeButton()).toBeNull();
    expect(host.querySelectorAll('button')).toHaveLength(0);
  });

  it('renders a keyboard-reachable button named after the field when the flag is on', () => {
    render('Be helpful.', { mode: 'assistantInstructions' });
    const button = optimizeButton()!;
    expect(button.tagName).toBe('BUTTON');
    expect(button.type).toBe('button');
    expect(button.getAttribute('aria-label')).toBe('Optimize instructions');
    expect(button.tabIndex).not.toBe(-1);
  });

  it('is disabled while the field is empty or only whitespace, and does not call the model', async () => {
    render('   ');
    expect(optimizeButton()!.disabled).toBe(true);
    await settle(() => optimizeButton()!.click());
    expect(promptForData).not.toHaveBeenCalled();

    await settle(() => setFieldFromOutside('Summarize {{Article}}'));
    expect(optimizeButton()!.disabled).toBe(false);
  });

  it('shows a busy state while the request runs and ignores a second click', async () => {
    render('summarize {{Article}}');
    const resolve = pendingReply();

    await settle(() => optimizeButton()!.click());
    const button = optimizeButton()!;
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.textContent).toContain('Optimizing');
    expect(button.querySelector('.nui-generating-spinner')).not.toBeNull();

    await settle(() => button.click());
    expect(promptForData).toHaveBeenCalledTimes(1);

    await settle(() => resolve(reply(OPTIMIZED)));
    expect(optimizeButton()!.getAttribute('aria-busy')).toBe('false');
    expect(optimizeButton()!.textContent).toBe('Optimize');
  });

  it('sends the field text with the template instructions and replaces the text with the result', async () => {
    render('summarize {{Article}}');
    promptForData.mockResolvedValueOnce(reply(OPTIMIZED));

    await settle(() => optimizeButton()!.click());

    expect(promptForData.mock.calls[0][0]).toBe('https://chat.example/endpoint');
    expect(promptForData.mock.calls[0][1][0].content).toContain('Original Template:\nsummarize {{Article}}');
    expect(promptForData.mock.calls[0][2]).toBe(MODEL);
    expect(fieldText()).toBe(OPTIMIZED);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('keeps the text and shows an error toast when the request fails', async () => {
    render('summarize {{Article}}');
    promptForData.mockResolvedValueOnce(null);

    await settle(() => optimizeButton()!.click());

    expect(fieldText()).toBe('summarize {{Article}}');
    expect(toastError).toHaveBeenCalledWith('Could not optimize: the AI service did not respond. Please try again.');
    expect(undoButton()).toBeNull();
  });

  it('shows the failure message inline in a role="alert" element as well as in the toast', async () => {
    render('summarize {{Article}}');
    promptForData.mockResolvedValueOnce(null);

    await settle(() => optimizeButton()!.click());

    expect(inlineError()!.textContent).toBe('Could not optimize: the AI service did not respond. Please try again.');
    expect(inlineError()!.textContent).toBe(toastError.mock.calls[0][0]);
  });

  it('clears the inline message on the next click of the button', async () => {
    render('summarize {{Article}}');
    promptForData.mockResolvedValueOnce(null);
    await settle(() => optimizeButton()!.click());
    expect(inlineError()).not.toBeNull();

    const resolve = pendingReply();
    await settle(() => optimizeButton()!.click());
    expect(inlineError()).toBeNull();

    await settle(() => resolve(reply(OPTIMIZED)));
    expect(inlineError()).toBeNull();
  });

  it('clears the inline message when the field text changes', async () => {
    render('summarize {{Article}}');
    promptForData.mockResolvedValueOnce(null);
    await settle(() => optimizeButton()!.click());
    expect(inlineError()).not.toBeNull();

    await settle(() => setFieldFromOutside('summarize {{Article}} briefly'));
    expect(inlineError()).toBeNull();
  });

  it('keeps the text and names the lost variable when the result drops one', async () => {
    render('summarize {{Article}} for {{Audience}}');
    promptForData.mockResolvedValueOnce(reply('Act as an editor. Summarize {{Article}} for a general reader.'));

    await settle(() => optimizeButton()!.click());

    expect(fieldText()).toBe('summarize {{Article}} for {{Audience}}');
    expect(toastError).toHaveBeenCalledOnce();
    expect(toastError.mock.calls[0][0]).toContain('lost the variable {{Audience}}');
  });

  it('restores the previous text once with Undo, then hides Undo', async () => {
    render('summarize {{Article}}');
    promptForData.mockResolvedValueOnce(reply(OPTIMIZED));
    await settle(() => optimizeButton()!.click());
    expect(fieldText()).toBe(OPTIMIZED);

    await settle(() => undoButton()!.click());

    expect(fieldText()).toBe('summarize {{Article}}');
    expect(undoButton()).toBeNull();
  });

  it('moves focus from Undo to the Optimize button after undo', async () => {
    render('summarize {{Article}}');
    promptForData.mockResolvedValueOnce(reply(OPTIMIZED));
    await settle(() => optimizeButton()!.click());

    undoButton()!.focus();
    expect(document.activeElement).toBe(undoButton());
    await settle(() => undoButton()!.click());

    expect(document.activeElement).toBe(optimizeButton());
  });

  it('hides Undo once the user edits the optimized text', async () => {
    render('summarize {{Article}}');
    promptForData.mockResolvedValueOnce(reply(OPTIMIZED));
    await settle(() => optimizeButton()!.click());
    expect(undoButton()).not.toBeNull();

    await settle(() => setFieldFromOutside(`${OPTIMIZED} Keep it short.`));
    expect(undoButton()).toBeNull();
  });

  it('does not overwrite text the user changed while the request ran', async () => {
    render('summarize {{Article}}');
    const resolve = pendingReply();
    await settle(() => optimizeButton()!.click());

    await settle(() => setFieldFromOutside('summarize {{Article}} briefly'));
    await settle(() => resolve(reply(OPTIMIZED)));

    expect(fieldText()).toBe('summarize {{Article}} briefly');
    expect(toastError).toHaveBeenCalledWith(
      'Your text changed while it was being optimized, so the optimized version was not applied.',
    );
    expect(inlineError()!.textContent).toBe(
      'Your text changed while it was being optimized, so the optimized version was not applied.',
    );
    expect(undoButton()).toBeNull();
  });

  it('neither changes the text nor shows a toast when the result arrives after unmount', async () => {
    const onChangeSpy = vi.fn();
    render('summarize {{Article}}', { onChangeSpy });
    const resolve = pendingReply();
    await settle(() => optimizeButton()!.click());

    act(() => root.unmount());
    await settle(() => resolve(reply(OPTIMIZED)));

    expect(onChangeSpy).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    root = createRoot(host);
  });
});
