// @vitest-environment jsdom
/**
 * The Home reducer folds consecutive reasoning statuses into one entry when they are appended
 * to `status`; an append to any other list field adds one entry per dispatch, whatever the value.
 */
import React from 'react';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRoot, Root } from 'react-dom/client';

import { useHomeReducer } from '@/hooks/useHomeReducer';
import { initialState } from '@/components/Home/home.state';
import { Status } from '@/types/workflow';

type Home = ReturnType<typeof useHomeReducer>;

let host: HTMLElement;
let root: Root;
let home: Home;

const Probe: React.FC = () => {
  home = useHomeReducer({ initialState });
  return null;
};

const reasoning = (message: string): Status => ({
  id: 'reasoning',
  summary: 'Thinking Details:',
  message,
  type: 'info',
  inProgress: true,
  animated: true,
});

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<Probe />);
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  document.body.innerHTML = '';
});

describe('useHomeReducer append', () => {
  it('folds two reasoning statuses appended to status into one entry', async () => {
    await act(async () => {
      home.dispatch({ type: 'append', field: 'status', value: reasoning('First, ') });
      home.dispatch({ type: 'append', field: 'status', value: reasoning('then second.') });
    });

    expect(home.state.status).toHaveLength(1);
    expect(home.state.status[0].message).toBe('First, then second.');
  });

  it('does not fold reasoning-shaped values appended to a list field other than status', async () => {
    await act(async () => {
      home.dispatch({ type: 'append', field: 'folders', value: reasoning('First, ') });
      home.dispatch({ type: 'append', field: 'folders', value: reasoning('then second.') });
    });

    expect(home.state.folders).toHaveLength(2);
    expect(home.state.folders.map((f: any) => f.message)).toEqual(['First, ', 'then second.']);
  });
});
