import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ImportButton } from '@/components/NewUI/shared/ImportButton';

const render = (props: Partial<React.ComponentProps<typeof ImportButton>> = {}) =>
    renderToStaticMarkup(<ImportButton label="Import Weekly report" onClick={() => {}} {...props} />);

describe('ImportButton', () => {
    it('is a real button with the template name in its accessible name', () => {
        const html = render();
        expect(html).toMatch(/^<button /);
        expect(html).toContain('type="button"');
        expect(html).toContain('aria-label="Import Weekly report"');
        expect(html).not.toContain('disabled');
        expect(html).not.toContain('aria-busy');
    });

    it('shows a decorative icon and the word Import, not a text arrow', () => {
        const html = render();
        expect(html).toContain('<svg');
        expect(html).toContain('aria-hidden="true"');
        expect(html).toContain('Import</button>');
        expect(html).not.toContain('→');
    });

    it('is busy and disabled while its own import runs', () => {
        const html = render({ loading: true });
        expect(html).toContain('aria-busy="true"');
        expect(html).toContain('disabled');
        expect(html).toContain('animate-spin');
    });

    it('is disabled but not busy while another row imports', () => {
        const html = render({ disabled: true });
        expect(html).toContain('disabled');
        expect(html).not.toContain('aria-busy');
        expect(html).not.toContain('animate-spin');
    });

    it('has focus-visible styling', () => {
        expect(render()).toContain('focus-visible:outline');
    });
});
