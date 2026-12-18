// @vitest-environment jsdom
/**
 * Supported Models admin: sortable headers, multi-line fields, cost units and the template picker.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import InputsMap from '@/components/ReusableComponents/InputMap';
import { SupportedModelsTab, emptySupportedModel } from '@/components/Admin/AdminComponents/SupportedModels';
import { CostInput } from '@/components/Admin/AdminComponents/ModelPricingSection';
import { ModelTemplatePicker } from '@/components/Admin/AdminComponents/ModelTemplatePicker';
import { SupportedModel, SupportedModelsConfig } from '@/types/admin';

vi.mock('next-i18next', () => ({ useTranslation: () => ({ t: (s: string) => s }) }));

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const mk = (over: Partial<SupportedModel>): SupportedModel => ({ ...emptySupportedModel(), ...over });

const models: SupportedModelsConfig = {
  a: mk({ id: 'a', name: 'Alpha', provider: 'Bedrock', inputContextWindow: 9000, inputTokenCost: 0.0005, isAvailable: true, description: 'first\nsecond' }),
  b: mk({ id: 'b', name: 'Beta', provider: 'OpenAI', inputContextWindow: 100000, inputTokenCost: 0.003, isAvailable: false }),
  c: mk({ id: 'c', name: 'Gamma', provider: 'Bedrock', inputContextWindow: 128000, inputTokenCost: 0.00125, isAvailable: true }),
};

const renderTab = (m: SupportedModelsConfig = models, setAvailableModels = vi.fn()) =>
  act(() => {
    root.render(
      <SupportedModelsTab
        availableModels={m}
        setAvailableModels={setAvailableModels}
        defaultModels={{ user: 'a', advanced: 'a', cheapest: 'a', agent: 'a', embeddings: '', documentCaching: 'a' } as any}
        setDefaultModels={vi.fn()}
        ampGroups={{}}
        isAvailableCheck={(avail, click) => <button className="avail" onClick={click}>{String(avail)}</button>}
        updateUnsavedConfigs={vi.fn()}
        featureFlags={{} as any}
      />,
    );
  });

const rowNames = () =>
  Array.from(container.querySelectorAll('#supportedModelTitle')).map((e) => e.textContent?.trim());
const sortButton = (key: string) =>
  container.querySelector(`button[data-sort-key="${key}"]`) as HTMLButtonElement;
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });

describe('InputsMap multiline option', () => {
  const state = { a: 'x', b: 'y\nz' };
  const renderMap = (inputs: any[]) =>
    act(() => {
      root.render(<InputsMap id="t" inputs={inputs} state={state} inputChanged={vi.fn()} />);
    });

  it('renders a textarea only when multiline is requested, with the given rows', () => {
    renderMap([{ label: 'A', key: 'a' }, { label: 'B', key: 'b', multiline: true, rows: 8 }]);
    expect(container.querySelector('input#t-a')).not.toBeNull();
    expect(container.querySelector('textarea#t-a')).toBeNull();
    const ta = container.querySelector('textarea#t-b') as HTMLTextAreaElement;
    expect(ta).not.toBeNull();
    expect(ta.rows).toBe(8);
    expect(ta.value).toBe('y\nz'); // newlines preserved
    expect(ta.className).toContain('resize-y');
  });

  it('defaults to 4 rows and reports changes with newlines intact', () => {
    const inputChanged = vi.fn();
    act(() => {
      root.render(<InputsMap id="t" inputs={[{ label: 'B', key: 'b', multiline: true }]} state={state} inputChanged={inputChanged} />);
    });
    const ta = container.querySelector('textarea#t-b') as HTMLTextAreaElement;
    expect(ta.rows).toBe(4);
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(ta, 'line1\nline2');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(inputChanged).toHaveBeenCalledWith('b', 'line1\nline2');
  });

  it('single-line inputs are unchanged', () => {
    renderMap([{ label: 'A', key: 'a' }]);
    expect(container.querySelectorAll('textarea').length).toBe(0);
    expect(container.querySelector('input#t-a')!.className).toBe(
      'w-full border-0 px-4 py-1 dark:bg-[#40414F] bg-gray-200 dark:text-neutral-100 text-neutral-900 focus:outline-none',
    );
  });
});

describe('model table sorting', () => {
  it('defaults to name ascending and shows the indicator on Name only', () => {
    renderTab();
    expect(rowNames()).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(container.querySelector('th#Name')!.getAttribute('aria-sort')).toBe('ascending');
    expect(container.querySelectorAll('[data-sort-indicator]').length).toBe(1);
  });

  it('clicking a header sorts, clicking again reverses', () => {
    renderTab();
    click(sortButton('name'));
    expect(rowNames()).toEqual(['Gamma', 'Beta', 'Alpha']);
    expect(container.querySelector('[data-sort-indicator="desc"]')).not.toBeNull();
    click(sortButton('name'));
    expect(rowNames()).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('sorts numeric columns numerically', () => {
    renderTab();
    click(sortButton('inputContextWindow')); // 9000, 100000, 128000 (lexicographic would put 9000 last)
    expect(rowNames()).toEqual(['Alpha', 'Beta', 'Gamma']);
    click(sortButton('inputContextWindow'));
    expect(rowNames()).toEqual(['Gamma', 'Beta', 'Alpha']);
    click(sortButton('inputTokenCost'));
    expect(rowNames()).toEqual(['Alpha', 'Gamma', 'Beta']);
  });

  it('boolean column: checked first on the first click', () => {
    renderTab();
    click(sortButton('isAvailable'));
    expect(rowNames()).toEqual(['Alpha', 'Gamma', 'Beta']);
    click(sortButton('isAvailable'));
    expect(rowNames()).toEqual(['Beta', 'Alpha', 'Gamma']);
  });

  it('works together with "hide unavailable" and search', () => {
    renderTab();
    click(sortButton('provider'));
    click(sortButton('provider')); // provider descending: OpenAI first
    expect(rowNames()).toEqual(['Beta', 'Alpha', 'Gamma']);
    click(container.querySelector('button[title="Hide unavailable models"]')!);
    expect(rowNames()).toEqual(['Alpha', 'Gamma']);
    click(container.querySelector('button[title="Show all models"]')!);
    expect(rowNames()).toEqual(['Beta', 'Alpha', 'Gamma']);
  });

  it('keeps the sort when the models are updated (edit/save)', () => {
    renderTab();
    click(sortButton('inputTokenCost'));
    click(sortButton('inputTokenCost'));
    expect(rowNames()).toEqual(['Beta', 'Gamma', 'Alpha']);
    renderTab({ ...models, a: { ...models.a, inputTokenCost: 0.01 } });
    expect(rowNames()).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(container.querySelector('th[id^="Input Token Cost"]')!.getAttribute('aria-sort')).toBe('descending');
  });

  it('non-data columns are not sortable', () => {
    renderTab();
    expect(container.querySelector('th#Description button')).toBeNull();
  });
});

describe('table cost unit and long text', () => {
  it('labels the cost columns and shows values in per-1M by default', () => {
    renderTab();
    expect(container.querySelector('th[id="Input Token Cost / 1M"]')).not.toBeNull();
    const text = container.querySelector('#supportedModelsTable tbody')!.textContent!;
    expect(text).toContain('$3'); // Beta 0.003 per 1K
    expect(text).toContain('$1.25'); // Gamma 0.00125 per 1K
  });

  it('switching the unit relabels and converts the table only', () => {
    renderTab();
    const perK = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'per 1K tokens')!;
    click(perK);
    expect(container.querySelector('th[id="Input Token Cost / 1K"]')).not.toBeNull();
    expect(container.querySelector('#supportedModelsTable tbody')!.textContent).toContain('$0.003');
  });

  it('long text can be expanded in the table', () => {
    renderTab();
    const ta = () => container.querySelector('#supportedModelsTable textarea') as HTMLTextAreaElement;
    expect(ta().value).toBe('first\nsecond');
    expect(ta().rows).toBe(2);
    click(container.querySelector('button[aria-label="View full text"]')!);
    expect(ta().rows).toBe(10);
  });
});

describe('add model form', () => {
  const openForm = () => click(container.querySelector('#addModel')!);

  it('shows multi-line Description / System Prompt and the pricing section', () => {
    renderTab();
    openForm();
    const desc = container.querySelector(`textarea[id$="-description"]`) as HTMLTextAreaElement;
    const sys = container.querySelector(`textarea[id$="-systemPrompt"]`) as HTMLTextAreaElement;
    expect(desc.rows).toBe(4);
    expect(sys.rows).toBe(8);
    expect(container.querySelector('input[id$="-id"]')!.tagName).toBe('INPUT');
    expect(container.querySelector('#modelPricing')).not.toBeNull();
    expect(container.querySelector('#inputTokenCostInput')).not.toBeNull();
  });

  it('loads a template without copying id, name or availability', () => {
    renderTab();
    openForm();
    const search = container.querySelector('#modelTemplateSearch') as HTMLInputElement;
    // React's onFocus listens to focusin
    act(() => { search.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); });
    const options = Array.from(container.querySelectorAll('#modelTemplateList [role="option"]'));
    expect(options.length).toBe(3);
    click(options.find((o) => o.textContent!.includes('Gamma'))!);
    expect((container.querySelector('input[id$="-id"]') as HTMLInputElement).value).toBe('');
    expect((container.querySelector('input[id$="-name"]') as HTMLInputElement).value).toBe('');
    expect((container.querySelector('#inputTokenCostInput') as HTMLInputElement).value).toBe('1.25');
    expect(container.querySelector('#clearModelTemplate')).not.toBeNull();
  });
});

describe('CostInput', () => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  const type = (el: HTMLInputElement, text: string) =>
    act(() => {
      setter.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });

  const Harness = ({ initial, unit }: { initial: number; unit: 'perK' | 'perM' }) => {
    const [stored, setStored] = React.useState(initial);
    return (
      <>
        <CostInput id="c" stored={stored} unit={unit} onChange={setStored} />
        <output id="stored">{String(stored)}</output>
      </>
    );
  };

  it('stores exactly 0.003 when 3 is typed per 1M', () => {
    act(() => { root.render(<Harness initial={0} unit="perM" />); });
    const input = container.querySelector('#c') as HTMLInputElement;
    type(input, '3');
    expect(container.querySelector('#stored')!.textContent).toBe('0.003');
    type(input, '0.07');
    expect(container.querySelector('#stored')!.textContent).toBe('0.00007');
  });

  it('keeps intermediate typing like "0." and ignores invalid characters', () => {
    act(() => { root.render(<Harness initial={0.003} unit="perM" />); });
    const input = container.querySelector('#c') as HTMLInputElement;
    expect(input.value).toBe('3');
    type(input, '0.');
    expect(input.value).toBe('0.');
    type(input, '0.x');
    expect(input.value).toBe('0.');
  });

  it('shows the same stored value in either unit and renders suffix', () => {
    act(() => { root.render(<Harness initial={0.00125} unit="perK" />); });
    expect((container.querySelector('#c') as HTMLInputElement).value).toBe('0.00125');
    expect(container.textContent).toContain('/ 1K tokens');
    act(() => { root.render(<Harness initial={0.00125} unit="perM" />); });
    expect(container.textContent).toContain('/ 1M tokens');
  });
});

describe('ModelTemplatePicker', () => {
  it('filters as you type', () => {
    const onSelect = vi.fn();
    act(() => {
      root.render(<ModelTemplatePicker models={Object.values(models)} selectedId="" onSelect={onSelect} onClear={vi.fn()} />);
    });
    const input = container.querySelector('#modelTemplateSearch') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setter.call(input, 'open'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    const options = Array.from(container.querySelectorAll('[role="option"]'));
    expect(options.map((o) => o.textContent)).toEqual([expect.stringContaining('Beta')]);
    click(options[0]);
    expect(onSelect).toHaveBeenCalledWith('b');
  });
});
