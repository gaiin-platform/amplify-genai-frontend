/**
 * assistantCopilotAdapter — the AI builder's view of the assistant form. React-free.
 *
 * What the AI may do (design §7, D5 revised by review R1):
 *   • Set directly: name, description, instructions, disclaimer, tags, conversation tags.
 *   • Set directly as removable chips (covered by per-turn Undo): library documents,
 *     skills, enforced model (+ effort). Only ids from the lists it was shown.
 *   • Suggest (user presses Add): tools/integrations, website URLs, email events —
 *     these have side effects (connections, scraping, inbound email).
 *   • Never: access type, team/group, publish path, sharing, icon, workflows, drive.
 *
 * Validation uses a NEW strict schema that has no access/group keys at all, so a model
 * that emits them fails validation (review "smaller items") instead of relying on
 * `filterDraftPatch` to strip them. The older assistantDraftContract stays for its tests.
 */

import { z } from 'zod';
import type {
    FieldSpec,
    FieldValidation,
    FormCopilotAdapter,
    SuggestionItem,
    SuggestionSpec,
} from '@/components/NewUI/shared/formCopilot/formCopilotTypes';

export const ASSISTANT_NAME_MAX = 200;
export const ASSISTANT_DESCRIPTION_MAX = 2_000;
export const ASSISTANT_INSTRUCTIONS_MAX = 32_000;
export const ASSISTANT_DISCLAIMER_MAX = 2_000;
export const ASSISTANT_TAG_MAX = 100;
export const ASSISTANT_TAGS_MAX = 50;
/** Most library files the AI may attach in one turn. */
export const ASSISTANT_AI_DOCS_MAX = 20;

export type EffortValue = 'low' | 'medium' | 'high' | 'off';

// ─────────────────────────────────────────────────────────────────────────────
// Snapshot / change shapes
// ─────────────────────────────────────────────────────────────────────────────

/** What the AI reads and writes. Lists of ids; the modal maps them to its own state. */
export interface AssistantCopilotValues {
    name: string;
    description: string;
    instructions: string;
    disclaimer: string;
    tags: string[];
    conversationTags: string[];
    /** Ids of attached library documents (uploads in progress, websites and drive excluded). */
    documents: string[];
    /** Ids of selected skills. */
    skills: string[];
    /** Enforced model id, or null when the model is not enforced. */
    model: string | null;
    effort: EffortValue;
}

export const ASSISTANT_COPILOT_FIELDS: FieldSpec[] = [
    { name: 'name', label: 'Name', type: 'string', maxLength: ASSISTANT_NAME_MAX, elementId: 'ast-creation-name', help: 'Short, specific name.' },
    { name: 'description', label: 'Description', type: 'string', maxLength: ASSISTANT_DESCRIPTION_MAX, elementId: 'ast-creation-description', help: 'One or two sentences shown to people choosing the assistant.' },
    {
        name: 'instructions', label: 'Instructions', type: 'longText', maxLength: ASSISTANT_INSTRUCTIONS_MAX, elementId: 'ast-creation-instructions',
        help: 'The system prompt: role, goals, tone, steps, what to do and not do, output format.',
    },
    { name: 'disclaimer', label: 'Disclaimer', type: 'string', maxLength: ASSISTANT_DISCLAIMER_MAX, elementId: 'ast-creation-disclaimer', help: 'Optional notice shown to users above the chat. Leave empty unless asked or clearly needed.' },
    { name: 'tags', label: 'Tags', type: 'stringArray', elementId: 'ast-creation-tags', help: 'A few short lowercase keywords for finding the assistant.' },
    { name: 'conversationTags', label: 'Conversation tags', type: 'stringArray', elementId: 'ast-creation-conv-tags', help: 'Tags added to every conversation with this assistant. Only set when asked.' },
    { name: 'documents', label: 'Documents', type: 'stringArray', help: 'Ids of library documents to attach as knowledge. The FULL list you want attached (ids already attached that you keep + new ones). Only ids from "Library documents" below or already attached.' },
    { name: 'skills', label: 'Skills', type: 'stringArray', help: 'Ids of skills to enable. The FULL list. Only ids from "Skills" below or already selected.' },
    { name: 'model', label: 'Model', type: 'string', help: 'Model id to enforce for every chat with this assistant, or null to let users pick. Only ids from "Models" below. Only set when the user asks or the task clearly needs it.' },
    { name: 'effort', label: 'Reasoning effort', type: 'string', help: '"low" | "medium" | "high" | "off". Only meaningful with an enforced model that supports reasoning.' },
];

// ─────────────────────────────────────────────────────────────────────────────
// Options the AI may choose from (read at send time)
// ─────────────────────────────────────────────────────────────────────────────

export interface LibraryDocOption { id: string; name: string; type?: string }
export interface SkillOption { id: string; name: string; description?: string }
export interface ModelOption { id: string; name: string; supportsReasoning?: boolean }
export interface ToolOption { id: string; name: string; description?: string; category?: string }

export interface AssistantCopilotOptions {
    /** Recent library documents (already uploaded; attaching them has no side effect). */
    libraryDocs: LibraryDocOption[];
    /** null = skills feature off or not loaded yet. */
    skills: SkillOption[] | null;
    models: ModelOption[];
    /** null = integrations off / not loaded yet. Composite tool tasks (e.g. "Send email"). */
    tools: ToolOption[] | null;
    allowWebsiteUrls: boolean;
    allowEmailEvents: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// Validation
// ─────────────────────────────────────────────────────────────────────────────

const tagList = z.array(z.string().max(ASSISTANT_TAG_MAX)).max(ASSISTANT_TAGS_MAX);

/** Strict: no accessType / managedAccess / groupId / slug / emails keys exist here. */
export const AssistantBuilderChangesSchema = z.object({
    name: z.string().max(ASSISTANT_NAME_MAX),
    description: z.string().max(ASSISTANT_DESCRIPTION_MAX),
    instructions: z.string().max(ASSISTANT_INSTRUCTIONS_MAX),
    disclaimer: z.string().max(ASSISTANT_DISCLAIMER_MAX),
    tags: tagList,
    conversationTags: tagList,
    documents: z.array(z.string().min(1).max(1024)).max(200),
    skills: z.array(z.string().min(1).max(256)).max(50),
    model: z.string().min(1).max(256).nullable(),
    effort: z.enum(['low', 'medium', 'high', 'off']),
}).partial().strict();

const FIELD_NAMES = new Set(ASSISTANT_COPILOT_FIELDS.map((f) => f.name));

const normalizeTags = (v: string[]): string[] =>
    Array.from(new Set(v.map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean)));

/**
 * Per-field validation so one bad field never blocks the others.
 * Ids already on the assistant (`current`) may always stay; new ids must come
 * from the options the AI was shown.
 */
export function validateAssistantChanges(
    changes: Record<string, unknown>,
    options: AssistantCopilotOptions,
    current: Pick<AssistantCopilotValues, 'documents' | 'skills' | 'model'>,
): FieldValidation {
    const valid: Record<string, unknown> = {};
    const rejected: Record<string, string> = {};

    for (const [key, value] of Object.entries(changes)) {
        if (!FIELD_NAMES.has(key)) {
            rejected[key] = /access|group|slug|share|publish|email|readonly/i.test(key)
                ? 'The AI builder can’t change access, sharing or read-only settings.'
                : 'Not a field the AI can change.';
            continue;
        }
        const r = AssistantBuilderChangesSchema.safeParse({ [key]: value });
        if (!r.success) { rejected[key] = r.error.issues[0]?.message ?? 'Invalid value.'; continue; }
        const v = (r.data as Record<string, unknown>)[key];

        switch (key) {
            case 'name': {
                const n = (v as string).replace(/\s+/g, ' ').trim();
                if (!n) { rejected[key] = 'Name cannot be empty.'; continue; }
                valid[key] = n;
                break;
            }
            case 'description':
            case 'disclaimer':
                valid[key] = (v as string).trim();
                break;
            case 'instructions':
            case 'effort':
                valid[key] = v;
                break;
            case 'tags':
            case 'conversationTags':
                valid[key] = normalizeTags(v as string[]);
                break;
            case 'documents': {
                const allowed = new Set([...options.libraryDocs.map((d) => d.id), ...current.documents]);
                const ids = Array.from(new Set(v as string[]));
                const unknown = ids.filter((id) => !allowed.has(id));
                const added = ids.filter((id) => !current.documents.includes(id));
                if (unknown.length) { rejected[key] = `Unknown document id(s): ${unknown.slice(0, 3).join(', ')}`; continue; }
                if (added.length > ASSISTANT_AI_DOCS_MAX) { rejected[key] = `At most ${ASSISTANT_AI_DOCS_MAX} documents can be added at once.`; continue; }
                valid[key] = ids;
                break;
            }
            case 'skills': {
                if (!options.skills) { rejected[key] = 'Skills aren’t available here.'; continue; }
                const allowed = new Set([...options.skills.map((s) => s.id), ...current.skills]);
                const ids = Array.from(new Set(v as string[]));
                const unknown = ids.filter((id) => !allowed.has(id));
                if (unknown.length) { rejected[key] = `Unknown skill id(s): ${unknown.slice(0, 3).join(', ')}`; continue; }
                valid[key] = ids;
                break;
            }
            case 'model': {
                if (v !== null && v !== current.model && !options.models.some((m) => m.id === v)) {
                    rejected[key] = `Model "${v}" isn’t available.`;
                    continue;
                }
                valid[key] = v;
                break;
            }
        }
    }
    return { valid, rejected };
}

// ─────────────────────────────────────────────────────────────────────────────
// Suggestions (side effects → user presses Add)
// ─────────────────────────────────────────────────────────────────────────────

export interface AssistantSuggestionHandlers {
    addTool: (toolId: string) => void;
    addWebsite: (url: string, isSitemap: boolean) => void;
    setupEmailEvents: (template: { systemPrompt?: string; userPrompt?: string }) => void;
}

export interface AssistantSideEffectState {
    websiteUrls: string[];
    toolIds: string[];
    emailEventsEnabled: boolean;
}

const reasonOf = (raw: Record<string, unknown>): string | undefined =>
    typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim().slice(0, 300) : undefined;

const LOOPBACK_NAME = ['local', 'host'].join('');
const PRIVATE_V4 = /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/;
const PRIVATE_172 = /^172\.(1[6-9]|2\d|3[01])\./;

/** http(s) only, no credentials, no loopback / private / single-label hosts. */
export function normalizeWebsiteUrl(raw: string): string | null {
    let u: URL;
    try { u = new URL(raw.trim()); } catch { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (host === LOOPBACK_NAME || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) return null;
    if (PRIVATE_V4.test(host) || PRIVATE_172.test(host) || host.startsWith('[')) return null;
    u.hash = '';
    return u.toString();
}

export function buildAssistantSuggestionSpecs(
    options: AssistantCopilotOptions,
    handlers: AssistantSuggestionHandlers,
    current: () => AssistantSideEffectState,
): SuggestionSpec[] {
    const specs: SuggestionSpec[] = [];

    if (options.tools) {
        const tools = options.tools;
        specs.push({
            kind: 'tools',
            label: 'Suggested tool',
            shape: '{"id":"<tool id from Tools below>","reason":"why"}',
            validate: (raw) => {
                if (!raw || typeof raw !== 'object') return null;
                const r = raw as Record<string, unknown>;
                const tool = tools.find((t) => t.id === r.id);
                if (!tool || current().toolIds.includes(tool.id)) return null;
                return { kind: 'tools', id: tool.id, title: tool.name, detail: tool.category, reason: reasonOf(r) };
            },
            apply: (item) => handlers.addTool(item.id),
        });
    }

    if (options.allowWebsiteUrls) {
        specs.push({
            kind: 'websites',
            label: 'Suggested website',
            shape: '{"url":"https://…","sitemap":false,"reason":"why"}',
            validate: (raw) => {
                if (!raw || typeof raw !== 'object') return null;
                const r = raw as Record<string, unknown>;
                if (typeof r.url !== 'string') return null;
                const url = normalizeWebsiteUrl(r.url);
                if (!url || current().websiteUrls.includes(url)) return null;
                const isSitemap = r.sitemap === true || /sitemap[^/]*\.xml$/i.test(new URL(url).pathname);
                return {
                    kind: 'websites', id: url, title: url,
                    detail: isSitemap ? 'Sitemap: its pages are scanned when you save' : 'The page is scanned when you save',
                    reason: reasonOf(r), payload: { isSitemap },
                };
            },
            apply: (item: SuggestionItem) => handlers.addWebsite(item.id, Boolean((item.payload as { isSitemap?: boolean })?.isSitemap)),
        });
    }

    if (options.allowEmailEvents) {
        specs.push({
            kind: 'emailEvents',
            label: 'Suggested: email events',
            shape: '{"systemPrompt":"how to handle incoming email","userPrompt":"optional","reason":"why"}',
            validate: (raw) => {
                if (!raw || typeof raw !== 'object' || current().emailEventsEnabled) return null;
                const r = raw as Record<string, unknown>;
                const systemPrompt = typeof r.systemPrompt === 'string' ? r.systemPrompt.slice(0, 4_096) : undefined;
                const userPrompt = typeof r.userPrompt === 'string' ? r.userPrompt.slice(0, 4_096) : undefined;
                return {
                    kind: 'emailEvents', id: 'email-events', title: 'Let this assistant receive email',
                    detail: 'Turns on email events with this template. Check the address in the Email Events section before saving.',
                    reason: reasonOf(r), payload: { systemPrompt, userPrompt },
                };
            },
            apply: (item) => handlers.setupEmailEvents((item.payload ?? {}) as { systemPrompt?: string; userPrompt?: string }),
        });
    }

    return specs;
}

// ─────────────────────────────────────────────────────────────────────────────
// Prompt text
// ─────────────────────────────────────────────────────────────────────────────

const LIST_CAP = 40;

function listBlock<T>(title: string, items: T[] | null, line: (t: T) => string, empty: string): string {
    if (items === null) return `${title}: not available.`;
    if (items.length === 0) return `${title}: ${empty}`;
    const shown = items.slice(0, LIST_CAP).map(line);
    const more = items.length > LIST_CAP ? [`…and ${items.length - LIST_CAP} more (not shown).`] : [];
    return [`${title}:`, ...shown, ...more].join('\n');
}

const clip = (s: string | undefined, n: number) => (s && s.length > n ? `${s.slice(0, n)}…` : s ?? '');

export function describeAssistantOptions(o: AssistantCopilotOptions): string {
    return [
        'Options you may use (ids must match exactly):',
        listBlock('Library documents (most recent first)', o.libraryDocs, (d) => `- ${d.id} — ${d.name}`, 'none in the user’s library.'),
        listBlock('Skills', o.skills, (s) => `- ${s.id} — ${s.name}${s.description ? `: ${clip(s.description, 120)}` : ''}`, 'none available.'),
        listBlock('Models', o.models, (m) => `- ${m.id} — ${m.name}${m.supportsReasoning ? ' (supports reasoning effort)' : ''}`, 'none.'),
        listBlock('Tools (suggest only)', o.tools, (t) => `- ${t.id} — ${t.name}${t.category ? ` [${t.category}]` : ''}${t.description ? `: ${clip(t.description, 100)}` : ''}`, 'none connected.'),
        `Website sources (suggest only): ${o.allowWebsiteUrls ? 'allowed' : 'not available'}.`,
        `Email events (suggest only): ${o.allowEmailEvents ? 'allowed' : 'not available'}.`,
    ].join('\n\n');
}

export const ASSISTANT_COPILOT_INSTRUCTIONS = [
    'About assistants:',
    '- "instructions" is the system prompt the assistant follows in every chat. Write it in the second person ("You are…"), with clear sections when it helps. Do not paste document contents into it; attach documents instead.',
    '- Only attach documents the user mentions or that clearly match the purpose. "documents" and "skills" are FULL lists: keep the ids already attached unless the user asks to remove them.',
    '- Leave "model" alone unless the user asks for a specific model. Set "effort" only together with a model that supports reasoning.',
    '- You cannot change who can access the assistant, sharing, publishing, the team/group, the icon, or workflows. If asked, tell the user which section of the form to use.',
    '- If the user wants a document that is not listed, ask them to add it with "Data Sources" in the form (upload or library).',
    '- "readOnly" in the form values is context only; never put its keys in "changes".',
].join('\n');

// ─────────────────────────────────────────────────────────────────────────────
// Adapter
// ─────────────────────────────────────────────────────────────────────────────

export interface AssistantAdapterDeps {
    mode: 'create' | 'edit' | 'copy';
    getValues: () => AssistantCopilotValues;
    setValues: (changes: Partial<AssistantCopilotValues>) => void;
    getOptions: () => AssistantCopilotOptions;
    /** Read-only context the AI may see but never change (access, other sources…). */
    getReadOnlyContext: () => Record<string, unknown>;
    handlers: AssistantSuggestionHandlers;
    currentSideEffects: () => AssistantSideEffectState;
}

export function createAssistantCopilotAdapter(deps: AssistantAdapterDeps): FormCopilotAdapter {
    return {
        kind: 'assistant',
        mode: deps.mode === 'edit' ? 'edit' : 'create',
        objectLabel: 'assistant',
        fields: ASSISTANT_COPILOT_FIELDS,
        getSnapshot: () => ({ ...deps.getValues(), readOnly: deps.getReadOnlyContext() }),
        validate: (changes) => validateAssistantChanges(changes, deps.getOptions(), deps.getValues()),
        apply: (changes) => deps.setValues(changes as Partial<AssistantCopilotValues>),
        extraInstructions: ASSISTANT_COPILOT_INSTRUCTIONS,
        describeContext: () => describeAssistantOptions(deps.getOptions()),
        get suggestions() {
            return buildAssistantSuggestionSpecs(deps.getOptions(), deps.handlers, deps.currentSideEffects);
        },
        intro: deps.mode === 'copy'
            ? 'This is a copy of another assistant. Tell me what to change, or describe a new purpose.'
            : undefined,
        starters: deps.mode === 'edit'
            ? ['Tighten the instructions and make them easier to follow', 'Suggest better tags and a clearer description']
            : [
                'A writing tutor that gives feedback on student essays without rewriting them',
                'An assistant that answers questions about our policies from my documents',
            ],
    };
}
