// @vitest-environment jsdom
/**
 * ThemedSelect replaces the native <select> for Custom Instructions (#328). The open list is
 * regular DOM, so the dark-mode classes apply to it.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { ThemedSelect, nextActiveIndex } from '@/components/ReusableComponents/ThemedSelect';

const options = [
  { value: 'default', label: 'Default' },
  { value: 'a', label: 'Skeptic' },
  { value: 'b', label: 'Tutor' },
];

let container: HTMLElement;
let root: Root;
let onChange: Mock<(value: string) => void>;

const render = (value = 'default') =>
  act(() => {
    root.render(<ThemedSelect id="sel" value={value} options={options} onChange={onChange} />);
  });

const button = () => container.querySelector('#sel') as HTMLButtonElement;
const items = () => Array.from(container.querySelectorAll('[role="option"]')) as HTMLElement[];
const key = (k: string) =>
  act(() => {
    button().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  });

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  onChange = vi.fn<(value: string) => void>();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('ThemedSelect', () => {
  it('is closed at first, showing the selected label and no native select', () => {
    render('a');
    expect(button().textContent).toContain('Skeptic');
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('select')).toBeNull();
    expect(items()).toHaveLength(0);
  });

  it('opens a themed option list with every option and marks the selected one', () => {
    render('a');
    act(() => button().click());
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(items().map((i) => i.textContent)).toEqual(['Default', 'Skeptic', 'Tutor']);
    expect(items()[1].getAttribute('aria-selected')).toBe('true');
    // dark-mode text/background classes exist on the list that the native popup could not take
    const list = container.querySelector('[role="listbox"]') as HTMLElement;
    expect(list.className).toContain('dark:bg-');
    expect(items()[0].className).toContain('dark:text-white');
  });

  it('selects with a click and closes', () => {
    render();
    act(() => button().click());
    act(() => items()[2].click());
    expect(onChange).toHaveBeenCalledWith('b');
    expect(items()).toHaveLength(0);
  });

  it('supports keyboard selection and Escape', () => {
    render();
    key('ArrowDown'); // opens on the current option
    expect(items()).toHaveLength(3);
    key('ArrowDown');
    key('Enter');
    expect(onChange).toHaveBeenCalledWith('a');

    render();
    key('Enter');
    expect(items()).toHaveLength(3);
    key('Escape');
    expect(items()).toHaveLength(0);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('closes when clicking outside', () => {
    render();
    act(() => button().click());
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(items()).toHaveLength(0);
  });
});

describe('nextActiveIndex', () => {
  it('clamps at both ends and supports Home/End', () => {
    expect(nextActiveIndex(0, 3, 'ArrowUp')).toBe(0);
    expect(nextActiveIndex(2, 3, 'ArrowDown')).toBe(2);
    expect(nextActiveIndex(1, 3, 'ArrowDown')).toBe(2);
    expect(nextActiveIndex(2, 3, 'Home')).toBe(0);
    expect(nextActiveIndex(0, 3, 'End')).toBe(2);
    expect(nextActiveIndex(0, 0, 'ArrowDown')).toBe(-1);
  });
});
