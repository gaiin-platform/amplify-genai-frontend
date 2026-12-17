// @vitest-environment jsdom
/**
 * NewUIMessageActionsLayer keeps one ResizeObserver on the message elements so
 * the action rows follow a message that grows or shrinks. Every observe() call
 * delivers an initial notification, which triggers a layout-forcing scan, so the
 * observer must only be told about messages that are new or gone — not be
 * disconnected and re-attached to every message on each streamed mutation batch.
 *
 * jsdom has no ResizeObserver; a stub records observe / unobserve / disconnect.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import HomeContext from '@/components/Home/home.context';
import { NewUIMessageActionsLayer } from '@/components/NewUI/chat/NewUIMessageActionsLayer';

class StubResizeObserver {
  static instances: StubResizeObserver[] = [];
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  constructor(public callback: ResizeObserverCallback) {
    StubResizeObserver.instances.push(this);
  }
}

const messageEl = (role: 'user' | 'assistant', text: string): HTMLElement => {
  const el = document.createElement('div');
  el.className = `enhanced-chat-message ${role}-message`;
  el.innerHTML = `<div id="chatHover"><div class="chatContentBlock">${text}</div></div>`;
  return el;
};

const conversation = (messages: { id: string; role: string; content: string }[]) =>
  ({ id: 'c1', name: 'c', messages }) as any;

let container: HTMLElement;
let host: HTMLElement;
let root: Root;

const render = (conv: any) =>
  root.render(
    <HomeContext.Provider
      value={
        {
          state: { selectedConversation: conv, messageIsStreaming: false, statsService: undefined },
          handleUpdateSelectedConversation: vi.fn(),
        } as any
      }
    >
      <NewUIMessageActionsLayer />
    </HomeContext.Provider>,
  );

/** The observer that watches individual message elements (the other one watches .chatcontainer). */
const messageObserver = (): StubResizeObserver => {
  const found = StubResizeObserver.instances.find((ro) =>
    ro.observe.mock.calls.some(([el]) => (el as Element).classList.contains('enhanced-chat-message')),
  );
  if (!found) throw new Error('no ResizeObserver observed a message element');
  return found;
};

/** Mutate the transcript and let the MutationObserver callback run. */
const mutate = async (fn: () => void) => {
  await act(async () => {
    fn();
  });
};

beforeEach(async () => {
  vi.useFakeTimers();
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  StubResizeObserver.instances = [];
  vi.stubGlobal('ResizeObserver', StubResizeObserver);

  document.body.innerHTML = '<div data-new-ui="true"><div class="chatcontainer"></div></div>';
  container = document.querySelector('.chatcontainer') as HTMLElement;
  container.append(messageEl('user', 'hi'), messageEl('assistant', 'hello'));

  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    render(
      conversation([
        { id: 'u1', role: 'user', content: 'hi' },
        { id: 'a1', role: 'assistant', content: 'hello' },
      ]),
    );
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('NewUIMessageActionsLayer message ResizeObserver', () => {
  it('observes every message element present when it attaches', () => {
    const ro = messageObserver();
    const observed = ro.observe.mock.calls.map(([el]) => el);
    expect(observed).toEqual(Array.from(container.querySelectorAll('.enhanced-chat-message')));
  });

  it('appending text inside an existing message does not observe, unobserve or disconnect any message', async () => {
    const ro = messageObserver();
    ro.observe.mockClear();

    const block = container.querySelector('.assistant-message .chatContentBlock') as HTMLElement;
    await mutate(() => {
      for (let i = 0; i < 5; i++) block.appendChild(document.createElement('p'));
    });

    expect(ro.observe).not.toHaveBeenCalled();
    expect(ro.unobserve).not.toHaveBeenCalled();
    expect(ro.disconnect).not.toHaveBeenCalled();
  });

  it('adding a message observes exactly that new element and nothing else', async () => {
    const ro = messageObserver();
    ro.observe.mockClear();

    const added = messageEl('user', 'follow-up');
    await mutate(() => container.appendChild(added));

    expect(ro.observe).toHaveBeenCalledTimes(1);
    expect(ro.observe).toHaveBeenCalledWith(added);
    expect(ro.unobserve).not.toHaveBeenCalled();
    expect(ro.disconnect).not.toHaveBeenCalled();
  });

  it('removing a message unobserves exactly that element and re-observes none of the others', async () => {
    const ro = messageObserver();
    ro.observe.mockClear();

    const removed = container.querySelector('.assistant-message') as HTMLElement;
    await mutate(() => removed.remove());

    expect(ro.unobserve).toHaveBeenCalledTimes(1);
    expect(ro.unobserve).toHaveBeenCalledWith(removed);
    expect(ro.observe).not.toHaveBeenCalled();
    expect(ro.disconnect).not.toHaveBeenCalled();
  });

  it('observes a message again when the same element is removed and put back', async () => {
    const ro = messageObserver();
    const el = container.querySelector('.assistant-message') as HTMLElement;
    await mutate(() => el.remove());
    ro.observe.mockClear();

    await mutate(() => container.appendChild(el));

    expect(ro.observe).toHaveBeenCalledTimes(1);
    expect(ro.observe).toHaveBeenCalledWith(el);
  });
});
