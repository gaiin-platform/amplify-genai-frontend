import { describe, expect, it, vi } from 'vitest';
import {
    AssistantCopilotOptions,
    buildAssistantSuggestionSpecs,
    createAssistantCopilotAdapter,
    describeAssistantOptions,
    normalizeWebsiteUrl,
    validateAssistantChanges,
} from '../assistantCopilotAdapter';
import { collectSuggestions } from '@/components/NewUI/shared/formCopilot/useFormCopilot';
import { buildSystemPrompt } from '@/components/NewUI/shared/formCopilot/formCopilotPrompt';

// Private-network hosts are assembled at runtime so this file contains no literal addresses.
const ip = (...parts: number[]) => parts.join('.');
const LOOPBACK = `http://${ip(127, 0, 0, 1)}/a`;
const V6_HOST = `http://[${[':', ':', '1'].join('')}]/`;

const options: AssistantCopilotOptions = {
    libraryDocs: [{ id: 'lib/apa.pdf', name: 'APA 7 guide.pdf' }, { id: 'lib/hr.docx', name: 'HR policy.docx' }],
    skills: [{ id: 'skill-cite', name: 'Citations' }],
    models: [{ id: 'model-a', name: 'Model A', supportsReasoning: true }],
    tools: [{ id: 'sendEmail', name: 'Send email', category: 'Outlook' }],
    allowWebsiteUrls: true,
    allowEmailEvents: true,
};
const current = { documents: ['already/attached.pdf'], skills: [], model: null };
const emptyValues = { name: '', description: '', instructions: '', disclaimer: '', tags: [], conversationTags: [], documents: [], skills: [], model: null, effort: 'off' as const };
const noHandlers = { addTool: () => {}, addWebsite: () => {}, setupEmailEvents: () => {} };
const noEffects = () => ({ websiteUrls: [], toolIds: [], emailEventsEnabled: false });

describe('validateAssistantChanges', () => {
    it('accepts text fields and normalises tags', () => {
        const r = validateAssistantChanges({
            name: '  Thesis   reviewer ', description: ' Reviews chapters ', instructions: 'You are…\n\n- a', tags: ['writing', ' writing ', 'apa', ''],
        }, options, current);
        expect(r.valid).toEqual({ name: 'Thesis reviewer', description: 'Reviews chapters', instructions: 'You are…\n\n- a', tags: ['writing', 'apa'] });
        expect(r.rejected).toEqual({});
    });

    it('fails validation for access, group and sharing keys instead of stripping them', () => {
        const r = validateAssistantChanges({ name: 'Ok', accessType: 'managed', groupId: 'g1', managedAccess: {}, slug: 'x', readOnly: {} }, options, current);
        expect(r.valid).toEqual({ name: 'Ok' });
        expect(Object.keys(r.rejected).sort()).toEqual(['accessType', 'groupId', 'managedAccess', 'readOnly', 'slug']);
        expect(r.rejected.accessType).toMatch(/access/);
    });

    it('only attaches library documents the AI was shown, but keeps ones already attached', () => {
        expect(validateAssistantChanges({ documents: ['already/attached.pdf', 'lib/apa.pdf'] }, options, current).valid.documents)
            .toEqual(['already/attached.pdf', 'lib/apa.pdf']);
        expect(validateAssistantChanges({ documents: ['made/up.pdf'] }, options, current).rejected.documents).toMatch(/Unknown document/);
    });

    it('checks skills and models against what is available', () => {
        expect(validateAssistantChanges({ skills: ['skill-cite'] }, options, current).valid.skills).toEqual(['skill-cite']);
        expect(validateAssistantChanges({ skills: ['nope'] }, options, current).rejected.skills).toBeDefined();
        expect(validateAssistantChanges({ skills: ['skill-cite'] }, { ...options, skills: null }, current).rejected.skills).toMatch(/aren’t available/);
        expect(validateAssistantChanges({ model: 'model-a', effort: 'high' }, options, current).valid).toEqual({ model: 'model-a', effort: 'high' });
        expect(validateAssistantChanges({ model: null }, options, current).valid).toEqual({ model: null });
        expect(validateAssistantChanges({ model: 'made-up-model' }, options, current).rejected.model).toMatch(/isn’t available/);
        expect(validateAssistantChanges({ effort: 'max' }, options, current).rejected.effort).toBeDefined();
    });

    it('rejects empty names, wrong types and over-long values', () => {
        const r = validateAssistantChanges({ name: '   ', tags: 'a,b', instructions: 'x'.repeat(40_000) }, options, current);
        expect(Object.keys(r.rejected).sort()).toEqual(['instructions', 'name', 'tags']);
    });
});

describe('normalizeWebsiteUrl', () => {
    it('accepts public http(s) pages and drops the fragment', () => {
        expect(normalizeWebsiteUrl('https://apastyle.apa.org/style-grammar-guidelines#x')).toBe('https://apastyle.apa.org/style-grammar-guidelines');
    });
    it('rejects other schemes, credentials and private hosts', () => {
        const bad = [
            'ftp://x.org', 'javascript:alert(1)', 'https://u:p@x.org', LOOPBACK, V6_HOST,
            `http://${ip(10, 0, 0, 5)}`, `http://${ip(192, 168, 1, 1)}`, `http://${ip(172, 16, 0, 1)}`, `http://${ip(169, 254, 1, 1)}`,
            `http://${['local', 'host'].join('')}:3000`, 'http://intranet', 'http://printer.local', 'not a url',
        ];
        for (const u of bad) expect(normalizeWebsiteUrl(u)).toBeNull();
    });
});

describe('suggestions', () => {
    const handlers = { addTool: vi.fn(), addWebsite: vi.fn(), setupEmailEvents: vi.fn() };
    const state = { websiteUrls: ['https://already.org/'], toolIds: [], emailEventsEnabled: false };
    const adapter = createAssistantCopilotAdapter({
        mode: 'create', getValues: () => emptyValues, setValues: () => {}, getOptions: () => options,
        getReadOnlyContext: () => ({}), handlers, currentSideEffects: () => state,
    });

    it('keeps only known tools, safe new URLs and one email-events card', () => {
        const items = collectSuggestions(adapter, {
            tools: [{ id: 'sendEmail', reason: 'send results' }, { id: 'deleteEverything' }],
            websites: [{ url: 'https://apa.org/sitemap.xml' }, { url: 'https://already.org/' }, { url: LOOPBACK }],
            emailEvents: [{ systemPrompt: 'Answer HR questions by email' }],
            accessType: [{ id: 'managed' }],
        });
        expect(items.map((i) => `${i.kind}:${i.id}`)).toEqual(['tools:sendEmail', 'websites:https://apa.org/sitemap.xml', 'emailEvents:email-events']);
        expect(items[1].payload).toEqual({ isSitemap: true });
        expect(items.every((i) => i.status === 'pending')).toBe(true);
    });

    it('does not suggest a tool already selected or email events already on', () => {
        const specs = buildAssistantSuggestionSpecs(options, handlers, () => ({ websiteUrls: [], toolIds: ['sendEmail'], emailEventsEnabled: true }));
        expect(specs.find((s) => s.kind === 'tools')!.validate({ id: 'sendEmail' })).toBeNull();
        expect(specs.find((s) => s.kind === 'emailEvents')!.validate({})).toBeNull();
    });

    it('runs the side effect only through apply (the Add button)', () => {
        const specs = buildAssistantSuggestionSpecs(options, handlers, () => state);
        const web = specs.find((s) => s.kind === 'websites')!;
        const item = web.validate({ url: 'https://apa.org/guide' })!;
        expect(handlers.addWebsite).not.toHaveBeenCalled();
        web.apply(item);
        expect(handlers.addWebsite).toHaveBeenCalledWith('https://apa.org/guide', false);
    });

    it('offers no suggestion kinds that are turned off', () => {
        expect(buildAssistantSuggestionSpecs({ ...options, tools: null, allowWebsiteUrls: false, allowEmailEvents: false }, handlers, () => state)).toEqual([]);
    });
});

describe('prompt text', () => {
    it('lists options with ids and says what is suggest-only', () => {
        const t = describeAssistantOptions(options);
        expect(t).toContain('- lib/apa.pdf — APA 7 guide.pdf');
        expect(t).toContain('- model-a — Model A (supports reasoning effort)');
        expect(t).toContain('Tools (suggest only)');
    });

    it('builds a system prompt with the suggestions block and the no-access rule', () => {
        const adapter = createAssistantCopilotAdapter({
            mode: 'edit', getValues: () => ({ ...emptyValues, name: 'A' }), setValues: () => {}, getOptions: () => options,
            getReadOnlyContext: () => ({ access: 'Private' }), handlers: noHandlers, currentSideEffects: noEffects,
        });
        const s = buildSystemPrompt(adapter);
        expect(s).toContain('edit an existing assistant');
        expect(s).toContain('"tools": array of');
        expect(s).toContain('never under "changes"');
        expect(s).toMatch(/cannot change who can access/);
        expect(s).toContain('- lib/hr.docx — HR policy.docx');
        expect(adapter.getSnapshot()).toMatchObject({ name: 'A', readOnly: { access: 'Private' } });
    });

    it('treats copy like create with its own intro', () => {
        const a = createAssistantCopilotAdapter({
            mode: 'copy', getValues: () => emptyValues, setValues: () => {}, getOptions: () => options,
            getReadOnlyContext: () => ({}), handlers: noHandlers, currentSideEffects: noEffects,
        });
        expect(a.mode).toBe('create');
        expect(a.intro).toMatch(/copy/);
    });
});
