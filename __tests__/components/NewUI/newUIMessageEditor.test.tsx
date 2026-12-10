// @vitest-environment jsdom
/**
 * NewUIMessageEditor — the new-UI inline editor for a sent user message.
 *
 * Markup is checked with renderToStaticMarkup; keyboard behaviour (Esc, Enter,
 * Shift+Enter, IME composition, touch devices) and focus run against real DOM
 * events in jsdom. The Retry bridge selectors have their own file.
 */
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { NewUIMessageEditor } from '@/components/NewUI/chat/NewUIMessageEditor';

const message = { role: 'user', content: 'original text' } as any;

const noop = () => {};

const staticMarkup = (messageContent = 'original text') =>
  renderToStaticMarkup(
    <NewUIMessageEditor
      message={message}
      handleEditMessage={noop}
      setIsEditing={noop}
      messageContent={messageContent}
      setMessageContent={noop}
    />,
  );

describe('NewUIMessageEditor markup', () => {
  it('keeps the ids the Retry bridge and the markdown-hiding CSS rely on', () => {
    const html = staticMarkup();
    expect(html).toContain('<textarea');
    expect(html).toContain('id="editResponse"');
    expect(html).toContain('id="saveTextChange"');
    expect(html).toContain('id="cancelTextChange"');
  });

  it('labels the textarea for assistive tech', () => {
    expect(staticMarkup()).toContain('aria-label="Edit message"');
  });

  it('is a composer-style card built from design tokens', () => {
    const html = staticMarkup();
    expect(html).toContain('new-ui-message-editor');
    expect(html).toContain('rounded-[14px]');
    expect(html).toContain('border-[color:var(--border-subtle)]');
    expect(html).toContain('bg-[color:var(--bg-composer)]');
    expect(html).toContain('focus-within:border-[color:var(--border-composer-active)]');
    expect(html).toContain('bg-[color:var(--accent)]');
    expect(html).toContain('text-[color:var(--accent-fg)]');
    expect(html).toContain('disabled:bg-[color:var(--bg-active)]');
    expect(html).toContain('disabled:text-[color:var(--text-muted)]');
  });

  it('uses no hard-coded colours', () => {
    const html = staticMarkup();
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(html).not.toMatch(/\b(?:bg|text|border)-(?:blue|gray|neutral|slate|red)-\d/);
    expect(html).not.toMatch(/rgba?\(/);
  });

  it('caps the textarea height and scrolls inside it', () => {
    const html = staticMarkup('x\n'.repeat(200));
    expect(html).toContain('max-h-[288px]');
    expect(html).toContain('overflow-y-auto');
    expect(html).toContain('resize-none');
  });

  it('is borderless and transparent with 16px/1.65 Inter text', () => {
    const html = staticMarkup();
    expect(html).toContain('border-0');
    expect(html).toContain('bg-transparent');
    expect(html).toContain('font-size:16px');
    expect(html).toContain('line-height:1.65');
    expect(html).toContain('font-family:Inter');
  });

  it('shows the muted keyboard hint and both buttons', () => {
    const html = staticMarkup();
    expect(html).toContain('Esc to cancel · Enter to save');
    expect(html).toContain('text-[color:var(--text-muted)]');
    expect(html).toContain('Cancel');
    expect(html).toContain('Save &amp; Submit');
  });

  it('disables Save & Submit only when the text is empty or whitespace', () => {
    const saveTag = (html: string) => html.match(/<button[^>]*id="saveTextChange"[^>]*>/)![0];
    expect(saveTag(staticMarkup('hello'))).not.toContain('disabled=""');
    expect(saveTag(staticMarkup(''))).toContain('disabled=""');
    expect(saveTag(staticMarkup('  \n '))).toContain('disabled=""');
  });

  it('renders plain non-submitting buttons', () => {
    const html = staticMarkup();
    expect(html.match(/type="button"/g)).toHaveLength(2);
  });
});

// ─── Behaviour (jsdom) ───────────────────────────────────────────────────────

let host: HTMLElement;
let root: Root;
let handleEditMessage: Mock<() => void>;
let setIsEditing: Mock<(isEditing: boolean) => void>;
let latestContent: string;

/** Owns messageContent the way ChatMessage does, so the textarea is genuinely controlled. */
const Harness: React.FC<{ initial: string }> = ({ initial }) => {
  const [content, setContent] = useState(initial);
  latestContent = content;
  return (
    <NewUIMessageEditor
      message={message}
      handleEditMessage={handleEditMessage}
      setIsEditing={setIsEditing}
      messageContent={content}
      setMessageContent={(c) => {
        latestContent = c;
        setContent(c);
      }}
    />
  );
};

const mount = async (initial = 'original text') => {
  await act(async () => {
    root.render(<Harness initial={initial} />);
  });
};

const textarea = () => host.querySelector('textarea#editResponse') as HTMLTextAreaElement;
const button = (id: string) => host.querySelector(`button#${id}`) as HTMLButtonElement;

const key = async (el: Element, k: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  await act(async () => {
    el.dispatchEvent(event);
  });
  return event;
};

const type = async (value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(textarea(), value);
    textarea().dispatchEvent(new Event('input', { bubbles: true }));
  });
};

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  handleEditMessage = vi.fn<() => void>();
  setIsEditing = vi.fn<(isEditing: boolean) => void>();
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('NewUIMessageEditor keyboard', () => {
  it('Enter saves and does not insert a newline', async () => {
    await mount();
    const event = await key(textarea(), 'Enter');
    expect(handleEditMessage).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('Shift+Enter does not save and keeps the default newline', async () => {
    await mount();
    const event = await key(textarea(), 'Enter', { shiftKey: true });
    expect(handleEditMessage).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('Enter does nothing while the text is empty', async () => {
    await mount('');
    await key(textarea(), 'Enter');
    expect(handleEditMessage).not.toHaveBeenCalled();
    expect(button('saveTextChange').disabled).toBe(true);
  });

  it('Enter that confirms an IME composition does not save (composition events)', async () => {
    await mount();
    await act(async () => {
      textarea().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    const during = await key(textarea(), 'Enter');
    expect(handleEditMessage).not.toHaveBeenCalled();
    expect(during.defaultPrevented).toBe(false);

    await act(async () => {
      textarea().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    await key(textarea(), 'Enter');
    expect(handleEditMessage).toHaveBeenCalledTimes(1);
  });

  it('Enter with isComposing set, or the Safari keyCode 229, does not save', async () => {
    await mount();
    await key(textarea(), 'Enter', { isComposing: true });
    await key(textarea(), 'Enter', { keyCode: 229 });
    expect(handleEditMessage).not.toHaveBeenCalled();
  });

  it('Esc cancels, closes the editor and restores the original text', async () => {
    await mount();
    await type('something else entirely');
    expect(latestContent).toBe('something else entirely');

    const event = await key(textarea(), 'Escape');
    expect(event.defaultPrevented).toBe(true);
    expect(setIsEditing).toHaveBeenCalledWith(false);
    expect(latestContent).toBe('original text');
    expect(handleEditMessage).not.toHaveBeenCalled();
  });

  it('Esc also cancels with focus on a footer button', async () => {
    await mount();
    await key(button('saveTextChange'), 'Escape');
    expect(setIsEditing).toHaveBeenCalledWith(false);
  });

  it('Esc during IME composition leaves the editor open', async () => {
    await mount();
    await key(textarea(), 'Escape', { isComposing: true });
    expect(setIsEditing).not.toHaveBeenCalled();
  });

  it('Enter inserts a newline on touch devices and the hint is hidden', async () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148',
    );
    await mount();
    const event = await key(textarea(), 'Enter');
    expect(handleEditMessage).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(host.textContent).not.toContain('Enter to save');
    // The button still saves.
    await act(async () => button('saveTextChange').click());
    expect(handleEditMessage).toHaveBeenCalledTimes(1);
  });
});

describe('NewUIMessageEditor buttons and state', () => {
  it('Save & Submit calls handleEditMessage', async () => {
    await mount();
    await act(async () => button('saveTextChange').click());
    expect(handleEditMessage).toHaveBeenCalledTimes(1);
    expect(setIsEditing).not.toHaveBeenCalled();
  });

  it('Save & Submit is disabled for whitespace-only text and enabled again once there is text', async () => {
    await mount();
    await type('   ');
    expect(button('saveTextChange').disabled).toBe(true);
    await type('back');
    expect(button('saveTextChange').disabled).toBe(false);
  });

  it('Cancel restores the original text and closes without saving', async () => {
    await mount();
    await type('draft that gets thrown away');
    await act(async () => button('cancelTextChange').click());
    expect(latestContent).toBe('original text');
    expect(setIsEditing).toHaveBeenCalledWith(false);
    expect(handleEditMessage).not.toHaveBeenCalled();
  });

  it('typing updates the controlled content', async () => {
    await mount();
    await type('edited');
    expect(textarea().value).toBe('edited');
    expect(latestContent).toBe('edited');
  });
});

describe('NewUIMessageEditor focus and sizing', () => {
  it('focuses the textarea on open with the caret at the end', async () => {
    await mount('hello world');
    expect(document.activeElement).toBe(textarea());
    expect(textarea().selectionStart).toBe('hello world'.length);
    expect(textarea().selectionEnd).toBe('hello world'.length);
  });

  it('scrolls the footer into view only when it is off-screen', async () => {
    const scrollIntoView = vi.fn();
    (Element.prototype as any).scrollIntoView = scrollIntoView;
    try {
      const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');

      rect.mockReturnValue({ top: 10, bottom: 50 } as DOMRect);
      await mount();
      await act(async () => {
        vi.advanceTimersByTime(150);
      });
      expect(scrollIntoView).not.toHaveBeenCalled();

      await act(async () => root.unmount());
      root = createRoot(host);
      rect.mockReturnValue({ top: window.innerHeight + 100, bottom: window.innerHeight + 140 } as DOMRect);
      await mount();
      await act(async () => {
        vi.advanceTimersByTime(150);
      });
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.calls[0][0]).toMatchObject({ block: 'nearest' });
    } finally {
      delete (Element.prototype as any).scrollIntoView;
    }
  });

  it('grows the textarea to its content height (the max-h class caps it)', async () => {
    vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockReturnValue(640);
    await mount('a\n'.repeat(40));
    expect(textarea().style.height).toBe('640px');
    expect(textarea().className).toContain('max-h-[288px]');
    expect(textarea().className).toContain('overflow-y-auto');
  });
});
