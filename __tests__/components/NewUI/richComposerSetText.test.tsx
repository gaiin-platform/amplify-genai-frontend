// @vitest-environment jsdom
/**
 * RichComposer.setText restores a saved markdown string into the editor. It must build the
 * DOM from text nodes only (a stored string is never parsed as HTML) and turn ``` fences
 * back into code blocks, the same shape domToMarkdown reads.
 *
 * jsdom has no innerText, which getValue relies on, so a minimal stand-in is installed.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { RichComposer, type RichComposerHandle } from '@/components/NewUI/shared/RichComposer';

const textOf = (node: Node): string => {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (node.nodeName === 'BR') return '\n';
  return Array.from(node.childNodes).map(textOf).join('');
};

let host: HTMLElement;
let root: Root;
let handle: RichComposerHandle;
let onChange: Mock<(value: string) => void>;
let onSend: Mock<(markdown: string) => void>;

const editor = () => host.querySelector('[role="textbox"]') as HTMLElement;

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(HTMLElement.prototype, 'innerText', {
    configurable: true,
    get() {
      return textOf(this);
    },
  });
  onChange = vi.fn<(value: string) => void>();
  onSend = vi.fn<(markdown: string) => void>();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <RichComposer
        ref={(h) => {
          if (h) handle = h;
        }}
        onSend={onSend}
        onChange={onChange}
      />,
    );
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  document.body.innerHTML = '';
  delete (HTMLElement.prototype as any).innerText;
});

const setText = async (text: string) => {
  await act(async () => {
    handle.setText(text);
  });
};

describe('RichComposer.setText', () => {
  it('restores plain multi-line text and fires onChange so has-content state updates', async () => {
    await setText('first line\nsecond line\n\nfourth');
    expect(handle.getValue()).toBe('first line\nsecond line\n\nfourth');
    // onChange carries the editor's plain textContent (what the composers use for "has content").
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toContain('first line');
  });

  it('hides the placeholder (has-content state) after restoring', async () => {
    expect(host.textContent).toContain('Ask anything');
    await setText('hello');
    expect(host.textContent).not.toContain('Ask anything');
  });

  it('turns a fenced section back into a code block and round-trips through getValue', async () => {
    const md = 'before\n```\nconst a = 1;\n  indented();\n```\nafter';
    await setText(md);
    const blocks = editor().querySelectorAll('.rich-code-block');
    expect(blocks).toHaveLength(1);
    expect((blocks[0].textContent ?? '').replace(/​/g, '')).toBe('const a = 1;\n  indented();');
    expect(handle.getValue()).toBe(md);
  });

  it('restores several code blocks and a block that is last (a trailing empty line is added)', async () => {
    const md = '```\none\n```\nmiddle\n```\ntwo\n```';
    await setText(md);
    expect(editor().querySelectorAll('.rich-code-block')).toHaveLength(2);
    expect(handle.getValue()).toBe(md);
    expect(editor().lastElementChild?.classList.contains('rich-code-block')).toBe(false);
  });

  it('keeps an unclosed fence as plain text', async () => {
    await setText('```\nnever closed');
    expect(editor().querySelectorAll('.rich-code-block')).toHaveLength(0);
    expect(handle.getValue()).toBe('```\nnever closed');
  });

  it('keeps markup inert: nothing is parsed as HTML', async () => {
    const evil = '<img src=x onerror=alert(1)>\n<script>window.__pwned = 1</script>\n```\n<b onclick="x()">bold</b>\n```';
    await setText(evil);
    expect(editor().querySelector('img')).toBeNull();
    expect(editor().querySelector('script')).toBeNull();
    expect(editor().querySelector('b')).toBeNull();
    expect(editor().querySelectorAll('[onerror],[onclick]')).toHaveLength(0);
    expect((window as any).__pwned).toBeUndefined();
    expect(handle.getValue()).toBe(evil);
  });

  it('replaces whatever was in the editor', async () => {
    await setText('old');
    await setText('new');
    expect(handle.getValue()).toBe('new');
  });

  it('never sends', async () => {
    await setText('draft text');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('setText of an empty string empties the editor', async () => {
    await setText('something');
    await setText('');
    expect(handle.getValue()).toBe('');
    expect(onChange).toHaveBeenLastCalledWith('');
  });
});
