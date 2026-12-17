// @vitest-environment jsdom
/**
 * The explicit "Log out" button deletes the user's unsent-prompt drafts first, and signs out
 * only after that finished (or timed out inside the helper). The new-UI account menu is the
 * one rendered here.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

const calls = vi.hoisted(() => ({ order: [] as string[], release: null as null | (() => void) }));

vi.mock('next-auth/react', () => ({
  signOut: vi.fn(() => {
    calls.order.push('signOut');
  }),
}));
vi.mock('@/utils/app/composerDrafts', () => ({
  clearDraftsBeforeSignOut: vi.fn((email: string) => {
    calls.order.push(`clear:${email}`);
    return new Promise<void>((resolve) => {
      calls.release = resolve;
    });
  }),
}));
vi.mock('@/components/NewUI/UIPreferenceBanner', () => ({ setUIPreference: vi.fn() }));
vi.mock('@/utils/whiteLabel/themeService', () => ({ ThemeService: { setTheme: vi.fn() } }));
vi.mock('@/components/NewUI/shared/useUiSwitchPolicy', () => ({
  useUiSwitchPolicy: () => ({ canSwitchToClassic: false, canSwitchToNew: false }),
}));
vi.mock('@/components/NewUI/shared/useStableFeatureFlags', () => ({ useStableFeatureFlags: () => ({}) }));

import HomeContext from '@/components/Home/home.context';
import { AccountMenu } from '@/components/NewUI/sidebar/AccountMenu';
import { signOut } from 'next-auth/react';

let host: HTMLElement;
let root: Root;

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  calls.order = [];
  calls.release = null;
  vi.mocked(signOut).mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <HomeContext.Provider
        value={{ state: { lightMode: 'dark', statsService: {}, userDocumentationUrl: '' }, dispatch: vi.fn() } as any}
      >
        <AccountMenu name="Alice" email="alice@example.com" />
      </HomeContext.Provider>,
    );
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  document.body.innerHTML = '';
});

describe('AccountMenu Log out', () => {
  it('clears this user\'s drafts first and signs out after that completes', async () => {
    await act(async () => {
      (host.querySelector('[aria-haspopup="menu"]') as HTMLElement).click();
    });
    const logout = Array.from(host.querySelectorAll('[role="menuitem"]')).find((el) =>
      /log out/i.test(el.textContent ?? ''),
    ) as HTMLElement;
    expect(logout).toBeTruthy();

    await act(async () => {
      logout.click();
    });
    expect(calls.order).toEqual(['clear:alice@example.com']);
    expect(signOut).not.toHaveBeenCalled();

    await act(async () => {
      calls.release!();
    });
    expect(calls.order).toEqual(['clear:alice@example.com', 'signOut']);
  });
});
