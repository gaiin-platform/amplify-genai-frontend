// @vitest-environment jsdom
import React from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { noCoaAccount } from '@/types/accounts';

import HomeContext, {
  type HomeContextProps,
} from '@/components/Home/home.context';
import { NewAccountSection } from '@/components/NewUI/settings/NewAccountSection';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { request, getCosts } = vi.hoisted(() => ({
  request: vi.fn(),
  getCosts: vi.fn(),
}));
vi.mock('@/services/doRequestOp', () => ({ doRequestOp: request }));
vi.mock('@/services/adminService', () => ({
  getAdminConfigs: vi.fn().mockResolvedValue({ success: false }),
}));
vi.mock('@/services/apiKeysService', () => ({
  fetchAllApiKeys: vi.fn().mockResolvedValue({ success: true, data: [] }),
}));
vi.mock('@/services/mtdCostService', () => ({ getUserMtdCosts: getCosts }));
vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: { user: { email: 'u@example.com' } } }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  request.mockReset();
  getCosts.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('Account settings cost column', () => {
  it('shows "This month" spend only for the No COA account, never for COA accounts', async () => {
    request.mockResolvedValueOnce({
      success: true,
      version: 'v1',
      data: [{ id: 'COA-1', name: 'Research', isDefault: true }],
    });
    getCosts.mockResolvedValue({
      success: true,
      data: {
        accounts: [
          { accountInfo: `${noCoaAccount.id}#NA`, dailyCost: 1, monthlyCost: 2, totalCost: 3 },
          { accountInfo: 'COA-1#NA', dailyCost: 10, monthlyCost: 20, totalCost: 30 },
        ],
      },
    });

    await act(async () => {
      root.render(
        <HomeContext.Provider value={{ dispatch: vi.fn() } as unknown as HomeContextProps}>
          <NewAccountSection />
        </HomeContext.Provider>,
      );
    });

    const rowText = (id: string) =>
      [...host.querySelectorAll('div')].find((el) => el.textContent === id)!
        .parentElement!.parentElement!.textContent ?? '';

    const general = rowText(noCoaAccount.id);
    expect(general).toContain('This month');
    expect(general).toContain('$3.00');

    const coa = rowText('COA-1');
    expect(coa).not.toContain('This month');
    expect(coa).not.toContain('$30.00');
    expect(host.textContent!.match(/This month/g)).toHaveLength(1);
  });
});
