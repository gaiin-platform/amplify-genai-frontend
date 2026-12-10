/**
 * useAssistantCopilot — wires the AI builder into NewUIAssistantCreationModal without
 * growing the modal: it loads the option lists the AI may pick from, maps the modal's
 * state to the adapter's id lists, and runs the engine.
 *
 * Option lists load when the builder panel is first opened (never on every modal open):
 *   • library documents — first page (newest first) of the user's library
 *   • skills            — getUserSkills (cached), when the skills flag is on
 *   • tools             — composite tasks resolvable against `availableApis`, which the
 *                         modal loads lazily; the hook asks the modal to load them.
 * Models come from HomeContext via the same filter ModelPicker uses.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AttachedDocument } from '@/types/attacheddocument';
import type { Model } from '@/types/model';
import type { OpDef } from '@/types/op';
import type { SkillReference } from '@/types/skill';
import { queryUserFiles } from '@/services/fileService';
import { getUserSkills } from '@/services/skillsService';
import { allCompositeFunctions, resolveOps } from '@/components/NewUI/views/assistant/toolSelectionModel';
import { COMPOSITE_FUNCTION_CATEGORIES } from '@/utils/app/compositeFunctions';
import { buildLibraryQuery, isAssistantRecord } from '@/components/NewUI/shared/libraryQuery';
import { useFormCopilot } from '@/components/NewUI/shared/formCopilot/useFormCopilot';
import {
    AssistantCopilotOptions,
    AssistantCopilotValues,
    AssistantSuggestionHandlers,
    EffortValue,
    LibraryDocOption,
    SkillOption,
    ToolOption,
    createAssistantCopilotAdapter,
} from './assistantCopilotAdapter';

const LIBRARY_PAGE = 50;

const splitTags = (s: string): string[] => s.split(',').map((t) => t.trim()).filter(Boolean);
const joinTags = (t: string[]): string => t.join(', ');

/** A source the AI may treat as a "document": not a website, not drive, not mid-upload. */
export function isLibraryDocument(ds: AttachedDocument): boolean {
    const t = ds.type ?? '';
    return !t.startsWith('website/') && !(ds.metadata as any)?.fromSitemap && !(ds as any).raw;
}

export interface AssistantCopilotState {
    name: string; setName: (v: string) => void;
    description: string; setDescription: (v: string) => void;
    instructions: string; setInstructions: (v: string) => void;
    disclaimer: string; setDisclaimer: (v: string) => void;
    tags: string; setTags: (v: string) => void;
    conversationTags: string; setConversationTags: (v: string) => void;
    dataSources: AttachedDocument[];
    /** Attach library files the AI picked (the modal's addLibraryFiles). */
    addLibraryFiles: (files: { id: string; name: string; type: string; metadata: Record<string, any> }[]) => void;
    removeDataSources: (removed: AttachedDocument[]) => void;
    selectedSkills: SkillReference[]; setSelectedSkills: (v: SkillReference[]) => void;
    enforceModel: boolean; setEnforceModel: (v: boolean) => void;
    enforcedModelId: string | undefined; setEnforcedModelId: (v: string | undefined) => void;
    effortLevel: EffortValue; setEffortLevel: (v: EffortValue) => void;
    selectedApis: OpDef[]; setSelectedApis: (fn: (prev: OpDef[]) => OpDef[]) => void;
    availableApis: OpDef[] | null;
    /** Ask the modal to load `availableApis` (it loads lazily with the Tools card). */
    requestTools: () => void;
    websiteUrls: any[];
    addWebsite: (url: string, isSitemap: boolean) => void;
    enableEmailEvents: boolean;
    setupEmailEvents: (template: { systemPrompt?: string; userPrompt?: string }) => void;
    /** Read-only context for the AI. */
    accessSummary: string;
}

export interface UseAssistantCopilotArgs {
    mode: 'create' | 'edit' | 'copy';
    /** Builder panel visible (lists load on first open). */
    active: boolean;
    state: AssistantCopilotState;
    models: Model[];
    chatEndpoint: string | null;
    flags: { skills: boolean; integrations: boolean; websiteUrls: boolean; emailEvents: boolean };
}

export function useAssistantCopilot({ mode, active, state, models, chatEndpoint, flags }: UseAssistantCopilotArgs) {
    const stateRef = useRef(state);
    stateRef.current = state;

    // ── Option lists (loaded on first open) ─────────────────────────────────
    const [libraryDocs, setLibraryDocs] = useState<LibraryDocOption[]>([]);
    const libraryMetaRef = useRef<Record<string, { name: string; type: string; metadata: Record<string, any> }>>({});
    const [skills, setSkills] = useState<SkillOption[] | null>(null);
    const loadedRef = useRef(false);

    useEffect(() => {
        if (!active || loadedRef.current) return;
        loadedRef.current = true;
        let alive = true;

        queryUserFiles(buildLibraryQuery({ pageSize: LIBRARY_PAGE }), null)
            .then((result) => {
                if (!alive || !result?.success || !result.data) return;
                const items = (result.data.items || []).filter((f: any) => !isAssistantRecord(f));
                const meta: typeof libraryMetaRef.current = {};
                const docs: LibraryDocOption[] = items.map((f: any) => {
                    meta[f.id] = {
                        name: f.name || '',
                        type: f.type || '',
                        metadata: { createdAt: f.createdAt, tags: f.tags, totalTokens: f.totalTokens, ...(f.data?.metadata ?? {}) },
                    };
                    return { id: f.id, name: f.name || f.id, type: f.type };
                });
                libraryMetaRef.current = meta;
                setLibraryDocs(docs);
            })
            .catch(() => { /* the AI just sees no library documents */ });

        if (flags.skills && chatEndpoint) {
            getUserSkills(chatEndpoint, true, { cached: true })
                .then((r) => {
                    if (!alive) return;
                    setSkills(r.success && r.data
                        ? r.data.filter((s) => s.isEnabled).map((s) => ({ id: s.id, name: s.name, description: s.description }))
                        : []);
                })
                .catch(() => { if (alive) setSkills([]); });
        }

        if (flags.integrations) stateRef.current.requestTools();
        return () => { alive = false; };
    }, [active, flags.skills, flags.integrations, chatEndpoint]);

    const tools: ToolOption[] | null = useMemo(() => {
        if (!flags.integrations || !state.availableApis) return null;
        const avail = state.availableApis;
        return COMPOSITE_FUNCTION_CATEGORIES.flatMap((cat) =>
            cat.functions
                .filter((fn) => resolveOps(fn, avail).length > 0)
                .map((fn) => ({ id: fn.id, name: fn.name, description: fn.description, category: cat.label })),
        );
    }, [flags.integrations, state.availableApis]);

    const optionsRef = useRef<AssistantCopilotOptions>({ libraryDocs: [], skills: null, models: [], tools: null, allowWebsiteUrls: false, allowEmailEvents: false });
    optionsRef.current = {
        libraryDocs,
        skills: flags.skills ? skills : null,
        models: models.map((m) => ({ id: m.id, name: m.name, supportsReasoning: m.supportsReasoning })),
        tools,
        allowWebsiteUrls: flags.websiteUrls,
        allowEmailEvents: flags.emailEvents,
    };
    const skillNamesRef = useRef<Record<string, string>>({});
    for (const s of skills ?? []) skillNamesRef.current[s.id] = s.name;

    // ── State ↔ adapter values ─────────────────────────────────────────────
    const getValues = useCallback((): AssistantCopilotValues => {
        const s = stateRef.current;
        return {
            name: s.name,
            description: s.description,
            instructions: s.instructions,
            disclaimer: s.disclaimer,
            tags: splitTags(s.tags),
            conversationTags: splitTags(s.conversationTags),
            documents: s.dataSources.filter(isLibraryDocument).map((ds) => ds.id),
            skills: s.selectedSkills.map((r) => r.skillId),
            model: s.enforceModel && s.enforcedModelId ? s.enforcedModelId : null,
            effort: s.effortLevel,
        };
    }, []);

    const setValues = useCallback((c: Partial<AssistantCopilotValues>) => {
        const s = stateRef.current;
        // Write through to the ref too, so a read right after a write (same tick) sees it.
        const next: AssistantCopilotState = { ...s };
        if (c.name !== undefined) { s.setName(c.name); next.name = c.name; }
        if (c.description !== undefined) { s.setDescription(c.description); next.description = c.description; }
        if (c.instructions !== undefined) { s.setInstructions(c.instructions); next.instructions = c.instructions; }
        if (c.disclaimer !== undefined) { s.setDisclaimer(c.disclaimer); next.disclaimer = c.disclaimer; }
        if (c.tags !== undefined) { const v = joinTags(c.tags); s.setTags(v); next.tags = v; }
        if (c.conversationTags !== undefined) { const v = joinTags(c.conversationTags); s.setConversationTags(v); next.conversationTags = v; }
        if (c.documents !== undefined) {
            const want = new Set(c.documents);
            const current = s.dataSources.filter(isLibraryDocument);
            const removed = current.filter((ds) => !want.has(ds.id));
            const have = new Set(current.map((ds) => ds.id));
            const added = c.documents.filter((id) => !have.has(id)).map((id) => {
                const m = libraryMetaRef.current[id];
                return { id, name: m?.name ?? id, type: m?.type ?? '', metadata: m?.metadata ?? {} };
            });
            if (removed.length) s.removeDataSources(removed);
            if (added.length) s.addLibraryFiles(added);
            const kept = s.dataSources.filter((ds) => !removed.includes(ds));
            next.dataSources = [...kept, ...added.map((f) => ({ id: f.id, name: f.name, raw: null, type: f.type, data: '', metadata: f.metadata } as AttachedDocument))];
        }
        if (c.skills !== undefined) {
            const byId = new Map(s.selectedSkills.map((r) => [r.skillId, r]));
            const refs: SkillReference[] = c.skills.map((id) => byId.get(id) ?? { skillId: id, isRequired: true, ...(skillNamesRef.current[id] && { name: skillNamesRef.current[id] }) });
            s.setSelectedSkills(refs);
            next.selectedSkills = refs;
        }
        if (c.model !== undefined) {
            if (c.model === null) { s.setEnforceModel(false); next.enforceModel = false; }
            else { s.setEnforceModel(true); s.setEnforcedModelId(c.model); next.enforceModel = true; next.enforcedModelId = c.model; }
        }
        if (c.effort !== undefined) { s.setEffortLevel(c.effort); next.effortLevel = c.effort; }
        stateRef.current = next;
    }, []);

    const handlers: AssistantSuggestionHandlers = useMemo(() => ({
        addTool: (toolId: string) => {
            const fn = allCompositeFunctions().find((f) => f.id === toolId);
            const avail = stateRef.current.availableApis;
            if (!fn || !avail) return;
            const ops = resolveOps(fn, avail);
            stateRef.current.setSelectedApis((prev) => {
                const have = new Set(prev.map((op) => op.name));
                const add = ops.filter((op) => !have.has(op.name));
                return add.length ? [...prev, ...add] : prev;
            });
        },
        addWebsite: (url, isSitemap) => stateRef.current.addWebsite(url, isSitemap),
        setupEmailEvents: (template) => stateRef.current.setupEmailEvents(template),
    }), []);

    const adapter = useMemo(() => createAssistantCopilotAdapter({
        mode,
        getValues,
        setValues,
        getOptions: () => optionsRef.current,
        getReadOnlyContext: () => {
            const s = stateRef.current;
            const other = s.dataSources.filter((ds) => !isLibraryDocument(ds));
            return {
                access: s.accessSummary,
                otherSources: other.slice(0, 20).map((ds) => ds.name),
                websites: s.websiteUrls.slice(0, 20).map((w: any) => w?.url ?? String(w)),
                toolsSelected: s.selectedApis.length,
                emailEventsEnabled: s.enableEmailEvents,
            };
        },
        handlers,
        currentSideEffects: () => {
            const s = stateRef.current;
            const avail = s.availableApis ?? [];
            const selected = new Set(s.selectedApis.map((op) => op.name));
            const toolIds = allCompositeFunctions()
                .filter((fn) => { const ops = resolveOps(fn, avail); return ops.length > 0 && ops.every((op) => selected.has(op.name)); })
                .map((fn) => fn.id);
            return {
                websiteUrls: s.websiteUrls.map((w: any) => w?.url ?? String(w)),
                toolIds,
                emailEventsEnabled: s.enableEmailEvents,
            };
        },
    }), [mode, getValues, setValues, handlers]);

    const copilot = useFormCopilot(adapter);
    return { adapter, copilot };
}
