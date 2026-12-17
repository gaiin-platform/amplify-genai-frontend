// @vitest-environment jsdom
/**
 * NewUIUserMessageMarkdownLayer reads HomeContext, so it re-renders on every
 * streamed token. Each user message is rendered through ReactMarkdown; an
 * unchanged user message must not go through that again, whether the re-render
 * comes from context or from a transcript rescan.
 *
 * react-markdown is replaced by a stub that records each render's text.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

const { markdownRenders } = vi.hoisted(() => ({ markdownRenders: [] as string[] }));

vi.mock('react-markdown', async () => {
  const React = await import('react');
  return {
    default: ({ children }: { children?: React.ReactNode }) => {
      markdownRenders.push(String(children));
      return React.createElement('p', null, children);
    },
  };
});

import HomeContext from '@/components/Home/home.context';
import { NewUIUserMessageMarkdownLayer } from '@/components/NewUI/chat/NewUIUserMessageMarkdownLayer';

const messageEl = (role: 'user' | 'assistant'): HTMLElement => {
  const el = document.createElement('div');
  el.className = `enhanced-chat-message ${role}-message`;
  el.innerHTML = '<div id="chatHover"><div id="userMessage"></div></div>';
  return el;
};

const u1 = { id: 'u1', role: 'user', content: 'first question' };
const u2 = { id: 'u2', role: 'user', content: 'second question' };
const a1 = { id: 'a1', role: 'assistant', content: 'answer' };

let container: HTMLElement;
let host: HTMLElement;
let root: Root;

const render = (messages: any[]) =>
  act(async () => {
    root.render(
      <HomeContext.Provider value={{ state: { selectedConversation: { id: 'c1', messages } } } as any}>
        <NewUIUserMessageMarkdownLayer />
      </HomeContext.Provider>,
    );
  });

/** Mutate the transcript, then let the layer's 120 ms debounced rescan run. */
const mutateAndRescan = async () => {
  await act(async () => {
    container.querySelector('.assistant-message #chatHover')!.appendChild(document.createElement('span'));
  });
  await act(async () => {
    vi.advanceTimersByTime(150);
  });
};

beforeEach(async () => {
  vi.useFakeTimers();
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  markdownRenders.length = 0;

  document.body.innerHTML = '<div data-new-ui="true"><div class="chatcontainer"></div></div>';
  container = document.querySelector('.chatcontainer') as HTMLElement;
  container.append(messageEl('user'), messageEl('assistant'), messageEl('user'));

  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await render([u1, a1, u2]);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('NewUIUserMessageMarkdownLayer re-renders', () => {
  it('renders each user message once on mount', () => {
    expect(markdownRenders).toEqual(['first question', 'second question']);
  });

  it('a context update and rescan with unchanged user messages does not render the user markdown again', async () => {
    markdownRenders.length = 0;

    // What a streamed token looks like: a new conversation object, the assistant reply grows.
    await render([u1, { ...a1, content: 'answer, longer' }, u2]);
    await mutateAndRescan();

    expect(markdownRenders).toEqual([]);
  });

  it('changing one user message re-renders only that message', async () => {
    markdownRenders.length = 0;

    await render([u1, a1, { ...u2, content: 'second question, edited' }]);
    await mutateAndRescan();

    expect(markdownRenders).toEqual(['second question, edited']);
  });
});
