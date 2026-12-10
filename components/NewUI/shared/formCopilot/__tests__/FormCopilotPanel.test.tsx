import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FormCopilotPanel } from '../FormCopilotPanel';
import { CreationModalShell } from '../../CreationModalShell';
import { createPromptCopilotAdapter } from '@/components/NewUI/views/promptCopilotAdapter';
import type { UseFormCopilot } from '../useFormCopilot';
import type { CopilotMessage } from '../formCopilotTypes';

const adapter = createPromptCopilotAdapter({
    mode: 'create',
    getValues: () => ({ name: '', description: '', content: '' }),
    setValues: () => {},
});

const copilot = (messages: CopilotMessage[] = [], extra: Partial<UseFormCopilot> = {}): UseFormCopilot => ({
    messages,
    isStreaming: false,
    recentlyChanged: new Set(),
    send: () => {},
    stop: () => {},
    undo: () => {},
    resolveSuggestion: () => {},
    hasUnsavedAiChanges: false,
    markSaved: () => {},
    available: true,
    ...extra,
});

describe('FormCopilotPanel', () => {
    it('shows the intro and starters when empty, with labelled controls', () => {
        const html = renderToStaticMarkup(<FormCopilotPanel adapter={adapter} copilot={copilot()} onClose={() => {}} />);
        expect(html).toContain('Build with AI');
        expect(html).toContain('Tell me what this prompt template should do');
        expect(html).toContain('meeting notes');
        expect(html).toContain('aria-label="Hide AI builder"');
        expect(html).toContain('aria-label="Send"');
        expect(html).toContain('role="log"');
        expect(html).toContain('for="form-copilot-input"');
    });

    it('renders applied, kept and skipped chips plus Undo', () => {
        const html = renderToStaticMarkup(<FormCopilotPanel adapter={adapter} copilot={copilot([
            { id: 'u', role: 'user', content: 'Make it' },
            { id: 'a', role: 'assistant', content: 'Done **now**.', summary: { applied: ['name', 'content'], keptUserEdit: ['description'], rejected: { content2: 'x' }, truncated: [] } },
        ])} />);
        expect(html).toContain('<strong>now</strong>');
        expect(html).toContain('Name');
        expect(html).toContain('Prompt');
        expect(html).toContain('Kept your edit: Description');
        expect(html).toContain('Skipped: Content2');
        expect(html).toContain('Undo');
    });

    it('shows Stop instead of Send while streaming and hides Undo', () => {
        const html = renderToStaticMarkup(<FormCopilotPanel adapter={adapter} copilot={copilot([
            { id: 'a', role: 'assistant', content: 'x', summary: { applied: ['name'], keptUserEdit: [], rejected: {}, truncated: [] } },
            { id: 'b', role: 'assistant', content: '', pending: true },
        ], { isStreaming: true })} />);
        expect(html).toContain('aria-label="Stop the AI reply"');
        expect(html).not.toContain('aria-label="Send"');
        expect(html).not.toContain('Undo');
        expect(html).toContain('Thinking…');
    });

    it('reports a cut-off field', () => {
        const html = renderToStaticMarkup(<FormCopilotPanel adapter={adapter} copilot={copilot([
            { id: 'a', role: 'assistant', content: 'Here', error: 'The reply was cut off before it finished.', summary: { applied: ['name'], keptUserEdit: [], rejected: {}, truncated: ['content'] } },
        ])} />);
        expect(html).toContain('Not changed: Prompt');
        expect(html).toContain('role="alert"');
    });
});

describe('CreationModalShell sidePanel', () => {
    it('renders exactly as before without the new props', () => {
        const html = renderToStaticMarkup(<CreationModalShell title="T" onClose={() => {}}><p>FORM</p></CreationModalShell>);
        expect(html).not.toContain('new-ui-creation-modal-split');
        expect(html).toContain('max-width:1100px');
        expect(html).toContain('FORM');
    });

    it('splits the body and widens the panel when a side panel is given', () => {
        const html = renderToStaticMarkup(
            <CreationModalShell title="T" onClose={() => {}} sidePanel={<div>CHAT</div>} headerActions={<button>EXTRA</button>}>
                <p>FORM</p>
            </CreationModalShell>,
        );
        expect(html).toContain('new-ui-creation-modal-split');
        expect(html).toContain('max-width:min(1480px, calc(100vw - 32px))');
        expect(html.indexOf('CHAT')).toBeLessThan(html.indexOf('FORM'));
        expect(html.indexOf('EXTRA')).toBeLessThan(html.indexOf('aria-label="Close"'));
    });
});

describe('FormCopilotPanel suggestions', () => {
    const withSpec = {
        ...adapter,
        suggestions: [{ kind: 'integrations', label: 'Suggested tool', shape: '{"id":"…"}', validate: () => null, apply: () => {} }],
    };

    it('renders a pending suggestion with Add and Dismiss', () => {
        const html = renderToStaticMarkup(<FormCopilotPanel adapter={withSpec} copilot={copilot([
            { id: 'a', role: 'assistant', content: 'Try this.', suggestions: [{ kind: 'integrations', id: 'readEmail', title: 'Read email', reason: 'You mentioned your inbox', status: 'pending' }] },
        ])} />);
        expect(html).toContain('Suggested tool');
        expect(html).toContain('Read email');
        expect(html).toContain('You mentioned your inbox');
        expect(html).toContain('>Add<');
        expect(html).toContain('>Dismiss<');
    });

    it('shows the outcome instead of buttons once resolved', () => {
        const html = renderToStaticMarkup(<FormCopilotPanel adapter={withSpec} copilot={copilot([
            { id: 'a', role: 'assistant', content: 'x', suggestions: [{ kind: 'integrations', id: 'r', title: 'R', status: 'added' }] },
        ])} />);
        expect(html).toContain('Added');
        expect(html).not.toContain('>Dismiss<');
    });
});
