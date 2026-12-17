/**
 * Inside an existing conversation the Temperature slider must show that conversation's temperature
 * (#47), not the one from the last conversation in the list.
 */
import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import HomeContext from '@/components/Home/home.context';
import { TemperatureSlider } from '@/components/Chat/Sliders/Temperature';

const render = (props: { initialTemperature?: number }) =>
  renderToStaticMarkup(
    <HomeContext.Provider
      value={{ state: { conversations: [{ id: 'old' }, { id: 'last', temperature: 0.9 }] } } as any}
    >
      <TemperatureSlider onChangeTemperature={() => {}} {...props} />
    </HomeContext.Provider>,
  );

describe('TemperatureSlider initial value', () => {
  it('uses the given conversation temperature', () => {
    const html = render({ initialTemperature: 0.3 });
    expect(html).toContain('>0.3<');
    expect(html).not.toContain('>0.9<');
  });

  it('keeps using the last conversation when no value is given', () => {
    expect(render({})).toContain('>0.9<');
  });
});
