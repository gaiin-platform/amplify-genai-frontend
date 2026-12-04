// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { Status } from '@/types/workflow';

// The markdown renderer pulls in syntax highlighters that do not load here.
vi.mock('@/components/Status/PromptStatusDetails', () => ({ PromptStatusDetails: () => null }));

import { PromptStatus } from '@/components/Status/PromptStatus';

const animated: Status = {
  id: 'reasoning', summary: 'Thinking Details:', message: 'Let me think.', type: 'info', inProgress: true, animated: true,
};

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const waveBars = () => Array.from(container.querySelectorAll<HTMLElement>('.bg-gradient-to-r'));

describe('PromptStatus wave animation', () => {
  it('registers no interval for an animated status and does not re-render the bars as time passes', () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    act(() => root.render(<PromptStatus status={animated} />));
    expect(setIntervalSpy).not.toHaveBeenCalled();
    const before = waveBars().map((bar) => bar.getAttribute('style'));
    act(() => vi.advanceTimersByTime(1000));
    expect(waveBars().map((bar) => bar.getAttribute('style'))).toEqual(before);
  });

  it('gives the 8 wave bars the promptStatusWave CSS animation with 8 distinct delays', () => {
    act(() => root.render(<PromptStatus status={animated} />));
    const bars = waveBars();
    expect(bars).toHaveLength(8);
    for (const bar of bars) {
      expect(bar.style.animationName || bar.getAttribute('style')).toContain('promptStatusWave');
    }
    // The serialised shorthand lists the duration, then the delay (left out when it is 0s).
    const delays = bars.map((bar) => (bar.getAttribute('style') ?? '').match(/-?[\d.]+s/g)?.[1] ?? '0s');
    expect(new Set(delays).size).toBe(8);
  });

  it('defines the promptStatusWave keyframes next to the ripple keyframes', () => {
    act(() => root.render(<PromptStatus status={animated} />));
    const css = Array.from(document.querySelectorAll('style')).map((s) => s.textContent).join('\n')
      + container.innerHTML;
    expect(css).toContain('@keyframes promptStatusRipple');
    expect(css).toContain('@keyframes promptStatusWave');
  });

  it('renders no wave bars for a status that is not animated', () => {
    act(() => root.render(<PromptStatus status={{ ...animated, animated: false }} />));
    expect(waveBars()).toHaveLength(0);
  });
});
