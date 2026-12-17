// @vitest-environment jsdom
/**
 * The new-UI "Save a Copy of the Conversation?" prompt (Chat.tsx, shown after
 * editing a message that is not the last one) is the shared ConfirmDialog with a
 * middle action. These tests use the same props Chat passes. The point of the
 * change: the prompt now has a Cancel choice that triggers neither outcome.
 *
 * Also pins the classic editor's markup so the new-UI work cannot alter it.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { ConfirmDialog } from '@/components/NewUI/shared/ConfirmDialog';
import UserMessageEditor from '@/components/Chat/ChatContentBlocks/UserMessageEditor';

let host: HTMLElement;
let root: Root;
let onCancel: Mock<() => void>;
let onSecondary: Mock<() => void>;
let onConfirm: Mock<() => void>;

const renderDialog = async (withSecondary = true) => {
  await act(async () => {
    root.render(
      <ConfirmDialog
        isOpen
        variant="neutral"
        title="Save a Copy of the Conversation?"
        message="Would you like to save a copy?"
        cancelLabel="Cancel"
        onCancel={onCancel}
        secondaryLabel={withSecondary ? 'Overwrite Only' : undefined}
        onSecondary={withSecondary ? onSecondary : undefined}
        confirmLabel="Save Copy"
        onConfirm={onConfirm}
      />,
    );
  });
};

const dialogButton = (label: string) =>
  Array.from(document.body.querySelectorAll('[role="dialog"] button')).find(
    (b) => b.textContent === label,
  ) as HTMLButtonElement | undefined;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  onCancel = vi.fn<() => void>();
  onSecondary = vi.fn<() => void>();
  onConfirm = vi.fn<() => void>();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  vi.useRealTimers();
});

describe('Save-a-copy dialog (new UI)', () => {
  it('offers Cancel, Overwrite Only and Save Copy, in that order', async () => {
    await renderDialog();
    const labels = Array.from(document.body.querySelectorAll('[role="dialog"] button')).map((b) => b.textContent);
    expect(labels).toEqual(['Cancel', 'Overwrite Only', 'Save Copy']);
    expect(document.body.textContent).toContain('Save a Copy of the Conversation?');
  });

  it('Cancel does nothing but cancel: no overwrite, no copy', async () => {
    await renderDialog();
    await act(async () => dialogButton('Cancel')!.click());
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSecondary).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('Escape cancels without choosing an outcome', async () => {
    await renderDialog();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSecondary).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('Overwrite Only and Save Copy each run only their own action', async () => {
    await renderDialog();
    await act(async () => dialogButton('Overwrite Only')!.click());
    expect(onSecondary).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();

    await act(async () => dialogButton('Save Copy')!.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onSecondary).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('focuses Cancel on open, so Enter cannot pick an outcome by accident', async () => {
    await renderDialog();
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(document.activeElement).toBe(dialogButton('Cancel'));
  });

  it('stays a two-button dialog when no secondary action is given', async () => {
    await renderDialog(false);
    const labels = Array.from(document.body.querySelectorAll('[role="dialog"] button')).map((b) => b.textContent);
    expect(labels).toEqual(['Cancel', 'Save Copy']);
  });
});

describe('Classic UserMessageEditor is unchanged', () => {
  it('renders the same markup as before the new-UI editor existed', () => {
    const html = renderToStaticMarkup(
      <UserMessageEditor
        message={{ role: 'user', content: 'hi' } as any}
        handleEditMessage={() => {}}
        setIsEditing={() => {}}
        isEditing
        messageContent="hi"
        setMessageContent={() => {}}
      />,
    );
    expect(html).toBe(
      '<div class="flex w-full flex-col">' +
        '<textarea id="editResponse" class="w-full resize-none whitespace-pre-wrap border-none dark:bg-[#343541]" ' +
        'style="font-family:inherit;font-size:inherit;line-height:inherit;padding:0;margin:0;overflow:hidden">hi</textarea>' +
        '<div class="mt-10 flex justify-center space-x-4">' +
        '<button id="saveTextChange" class="h-[40px] rounded-md bg-blue-500 px-4 py-1 text-sm font-medium text-white enabled:hover:bg-blue-600 disabled:opacity-50">Save &amp; Submit</button>' +
        '<button id="cancelTextChange" class="h-[40px] rounded-md border border-neutral-300 px-4 py-1 text-sm font-medium text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800">Cancel</button>' +
        '</div></div>',
    );
  });
});
