/**
 * The member-email input grabbed focus on mount, which scrolled the Create Assistant Admin Group
 * dialog down to it (#90). Focus is now opt-out through `autoFocus`.
 */
import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import HomeContext from '@/components/Home/home.context';
import { EmailsAutoComplete } from '@/components/Emails/EmailsAutoComplete';

const render = (autoFocus?: boolean) =>
  renderToStaticMarkup(
    <HomeContext.Provider value={{ state: { amplifyUsers: {} } } as any}>
      <EmailsAutoComplete
        input=""
        setInput={() => {}}
        allEmails={[]}
        {...(autoFocus === undefined ? {} : { autoFocus })}
      />
    </HomeContext.Provider>,
  );

describe('EmailsAutoComplete autoFocus', () => {
  it('still focuses by default so other callers are unchanged', () => {
    expect(render()).toMatch(/autofocus/i);
  });

  it('does not focus when autoFocus is false', () => {
    expect(render(false)).not.toMatch(/autofocus/i);
  });
});
