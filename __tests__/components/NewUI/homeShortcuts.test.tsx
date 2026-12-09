// @vitest-environment jsdom
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import Home from '@/components/Home/home';

import { expect, it, vi } from 'vitest';

vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: null, status: 'loading' }),
}));

vi.mock('next/router', () => ({
  useRouter: () => ({ query: {} }),
}));

vi.mock('react-syntax-highlighter', () => ({
  default: () => null,
  Prism: () => null,
}));

vi.mock('@/components/Chat/AttachFile', () => ({
  AttachFile: () => null,
  handleFile: vi.fn(),
}));

vi.mock('@/utils/app/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/app/storage')>()),
  storageGet: async () => null,
  storageGetStrict: async () => null,
  storageSet: async () => {},
}));

it('leaves Command+, and Control+, unhandled by the Home shell', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);

  try {
    await act(async () => {
      root.render(
        <Home
          ClientId={null}
          cognitoClientId={null}
          cognitoDomain={null}
          mixPanelToken=""
          chatEndpoint={null}
        />,
      );
    });

    for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
      const keydown = new KeyboardEvent('keydown', {
        key: ',',
        bubbles: true,
        cancelable: true,
        ...modifier,
      });
      act(() => {
        document.dispatchEvent(keydown);
      });
      expect(keydown.defaultPrevented).toBe(false);
    }
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
