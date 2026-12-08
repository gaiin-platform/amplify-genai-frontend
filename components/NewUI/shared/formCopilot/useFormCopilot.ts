/**
 * useFormCopilot — the AI builder engine behind FormCopilotPanel.
 *
 * Sends the chat + current form snapshot, streams the reply, and writes validated
 * field values into the form while the reply arrives. The form owns its state; this
 * hook only reads `adapter.getSnapshot()` and calls `adapter.apply()`.
 *
 * Safety (see formCopilotProvenance): fields the user edits during a turn are left
 * alone, the focused field is never written, Undo restores only fields nobody has
 * touched since, and a reply cut off mid-field rolls that field back.
 *
 * Writes are flushed at most every APPLY_THROTTLE_MS, not per chunk or per frame:
 * the assistant modal is large, and re-rendering it 60×/s while the user types is
 * a real risk.
 */

import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import HomeContext from '@/components/Home/home.context';
import { DefaultModels, Model } from '@/types/model';
import { sendChatRequestWithDocuments } from '@/services/chatService';
import { parseReply, finalizeReply } from './formCopilotStream';
import { buildRequestMessages, buildSystemPrompt } from './formCopilotPrompt';
import { AiWrites, FieldValues, planApply, planRevert, sameValue } from './formCopilotProvenance';
import type { AppliedTurnSummary, CopilotMessage, FormCopilotAdapter, SuggestionItem, SuggestionStatus } from './formCopilotTypes';

export const APPLY_THROTTLE_MS = 120;
/** Output budget for one builder reply. The 2048 default would cut long instructions off. */
export const BUILDER_MAX_TOKENS = 16_000;
/** D3 (open): which admin default model the builder uses. Change here only. */
export const BUILDER_MODEL = DefaultModels.ADVANCED;

interface Turn {
    messageId: string;
    turnStart: FieldValues;
    aiWrites: AiWrites;
    userClaimed: Set<string>;
    rejected: Record<string, string>;
}

export interface UseFormCopilot {
    messages: CopilotMessage[];
    isStreaming: boolean;
    /** Fields the AI wrote in the latest turn and that still hold the AI value (for highlight). */
    recentlyChanged: Set<string>;
    send: (text: string) => void;
    stop: () => void;
    undo: (messageId: string) => void;
    /** Add or dismiss one suggestion card. Add runs the adapter's apply (the side effect). */
    resolveSuggestion: (messageId: string, kind: string, id: string, action: 'add' | 'dismiss') => void;
    /** True when AI changes are applied and not yet saved or undone. */
    hasUnsavedAiChanges: boolean;
    /** Call after the form saves so the close guard stops asking. */
    markSaved: () => void;
    available: boolean;
}

function focusedFieldName(adapter: FormCopilotAdapter): string | null {
    if (typeof document === 'undefined') return null;
    const active = document.activeElement as HTMLElement | null;
    if (!active?.id) return null;
    return adapter.fields.find((f) => f.elementId === active.id)?.name ?? null;
}

function pick(values: FieldValues, fields: string[]): FieldValues {
    const out: FieldValues = {};
    for (const f of fields) out[f] = values[f];
    return out;
}

export function useFormCopilot(adapter: FormCopilotAdapter): UseFormCopilot {
    const { state: { chatEndpoint, defaultAccount }, getDefaultModel } = useContext(HomeContext);

    const [messages, setMessages] = useState<CopilotMessage[]>([]);
    const [isStreaming, setIsStreaming] = useState(false);
    const [recentlyChanged, setRecentlyChanged] = useState<Set<string>>(new Set());
    const [hasUnsavedAiChanges, setHasUnsavedAiChanges] = useState(false);

    // Latest adapter without re-creating callbacks every render.
    const adapterRef = useRef(adapter);
    adapterRef.current = adapter;
    const messagesRef = useRef(messages);
    messagesRef.current = messages;

    const turnsRef = useRef<Map<string, Turn>>(new Map());
    const abortRef = useRef<AbortController | null>(null);
    const seqRef = useRef(0);
    /** Snapshot after the last AI turn, to tell the model which fields the user edited by hand. */
    const afterLastTurnRef = useRef<FieldValues | null>(null);
    const mountedRef = useRef(true);

    // Re-armed in the effect body so StrictMode's double effect run keeps it true
    // (NEW_UI_GUIDE §5 rules 15–16). The cleanup ends any in-flight reply.
    useEffect(() => {
        mountedRef.current = true;
        const seq = seqRef;
        const abort = abortRef;
        return () => {
            mountedRef.current = false;
            seq.current++;
            abort.current?.abort();
        };
    }, []);

    const fieldNames = useCallback(() => adapterRef.current.fields.map((f) => f.name), []);

    const updateMessage = useCallback((id: string, patch: Partial<CopilotMessage>) => {
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
    }, []);

    /** Validate + write whatever the AI proposes now. Returns the fields written. */
    const flush = useCallback((turn: Turn, proposedRaw: FieldValues, partial: boolean) => {
        const a = adapterRef.current;
        if (Object.keys(proposedRaw).length === 0) return;
        const { valid, rejected } = partial && a.validatePartial ? a.validatePartial(proposedRaw) : a.validate(proposedRaw);
        // Mid-stream rejections may clear up as more text arrives; only the final pass records them.
        if (!partial) Object.assign(turn.rejected, rejected);
        else for (const k of Object.keys(valid)) delete turn.rejected[k];
        const plan = planApply({
            proposed: valid,
            turnStart: turn.turnStart,
            aiWrites: turn.aiWrites,
            current: a.getSnapshot(),
            userClaimed: turn.userClaimed,
            focusedField: focusedFieldName(a),
        });
        plan.newlyClaimed.forEach((f) => turn.userClaimed.add(f));
        const names = Object.keys(plan.toApply);
        if (names.length === 0) return;
        for (const n of names) (turn.aiWrites[n] ??= []).push(plan.toApply[n]);
        a.apply(plan.toApply);
        setRecentlyChanged(new Set(Object.keys(turn.aiWrites)));
        setHasUnsavedAiChanges(true);
    }, []);

    const stop = useCallback(() => {
        abortRef.current?.abort();
    }, []);

    const send = useCallback((textRaw: string) => {
        const text = textRaw.trim();
        if (!text) return;
        const a = adapterRef.current;
        if (!chatEndpoint) {
            setMessages((prev) => [...prev, { id: uuidv4(), role: 'assistant', content: '', error: 'The AI builder isn’t available right now.' }]);
            return;
        }
        abortRef.current?.abort();
        const seq = ++seqRef.current;
        const controller = new AbortController();
        abortRef.current = controller;

        const fields = fieldNames();
        const startValues = pick(a.getSnapshot(), fields);
        const userEdited = afterLastTurnRef.current
            ? fields.filter((f) => !sameValue(afterLastTurnRef.current![f], startValues[f]))
            : [];

        const userMsg: CopilotMessage = { id: uuidv4(), role: 'user', content: text };
        const replyId = uuidv4();
        const history = [...messagesRef.current.filter((m) => !m.pending), userMsg];
        const requestMessages = buildRequestMessages(history, a, userEdited);

        const turn: Turn = { messageId: replyId, turnStart: startValues, aiWrites: {}, userClaimed: new Set(), rejected: {} };
        turnsRef.current.set(replyId, turn);

        setMessages([...history, { id: replyId, role: 'assistant', content: '', pending: true }]);
        setIsStreaming(true);
        setRecentlyChanged(new Set());

        const live = () => mountedRef.current && seq === seqRef.current;

        void (async () => {
            let text = '';
            let lastFlush = 0;
            let pendingTimer: ReturnType<typeof setTimeout> | null = null;

            const liveProposed = (): FieldValues => {
                const p = parseReply(text);
                const out: FieldValues = {};
                for (const k of Array.from(p.completeJsonFields)) out[k] = p.json.changes[k];
                // Long text grows while it streams; short JSON strings only once closed.
                for (const [k, f] of Object.entries(p.longFields)) if (f.value) out[k] = f.value;
                return out;
            };
            const doFlush = () => {
                pendingTimer = null;
                lastFlush = Date.now();
                if (!live()) return;
                updateMessage(replyId, { content: parseReply(text).prose });
                flush(turn, liveProposed(), true);
            };
            const scheduleFlush = () => {
                if (pendingTimer) return;
                const wait = Math.max(0, APPLY_THROTTLE_MS - (Date.now() - lastFlush));
                pendingTimer = setTimeout(doFlush, wait);
            };

            let error: string | undefined;
            try {
                const model: Model = getDefaultModel(BUILDER_MODEL);
                const response = await sendChatRequestWithDocuments(chatEndpoint, {
                    model,
                    messages: requestMessages as any,
                    prompt: buildSystemPrompt(a),
                    temperature: 0.4,
                    maxTokens: BUILDER_MAX_TOKENS,
                    skipRag: true,
                    skipCodeInterpreter: true,
                    enableWebSearch: false,
                    disableWebSearch: true,
                    disableArtifacts: true,
                    disableCodeInterpreter: true,
                    disableReasoning: true,
                    accountId: defaultAccount?.id,
                    rateLimit: defaultAccount?.rateLimit,
                } as any, controller.signal);

                if (!response.ok) {
                    const body = await response.text().catch(() => '');
                    throw new Error(body || `Request failed (${response.status}).`);
                }
                const reader = response.body?.getReader();
                if (!reader) throw new Error('No response from the AI.');
                const decoder = new TextDecoder();
                try {
                    for (;;) {
                        const { value, done } = await reader.read();
                        if (done || !live()) break;
                        text += decoder.decode(value, { stream: true });
                        scheduleFlush();
                    }
                } finally {
                    reader.releaseLock();
                }
            } catch (e: any) {
                if (!controller.signal.aborted) error = e?.message || 'Something went wrong. Please try again.';
            } finally {
                if (pendingTimer) clearTimeout(pendingTimer);
            }

            if (!live()) return;

            // Final pass: canonical values, then roll back anything left half-written.
            const final = finalizeReply(text);
            flush(turn, final.changes, false);
            // A long field that streamed in but failed final validation must not stay half-applied.
            const failedFinal = Object.keys(turn.rejected).filter((f) => f in turn.aiWrites);
            if (failedFinal.length > 0) {
                const { restore } = planRevert({ fields: failedFinal, turnStart: turn.turnStart, aiWrites: turn.aiWrites, current: adapterRef.current.getSnapshot() });
                if (Object.keys(restore).length > 0) adapterRef.current.apply(restore);
                failedFinal.forEach((f) => delete turn.aiWrites[f]);
            }
            const stopped = controller.signal.aborted;
            const truncatedFields = final.truncated || stopped ? final.incompleteFields.filter((f) => f in turn.aiWrites) : [];
            if (truncatedFields.length > 0) {
                const { restore } = planRevert({ fields: truncatedFields, turnStart: turn.turnStart, aiWrites: turn.aiWrites, current: adapterRef.current.getSnapshot() });
                if (Object.keys(restore).length > 0) adapterRef.current.apply(restore);
                truncatedFields.forEach((f) => delete turn.aiWrites[f]);
            }

            const current = adapterRef.current.getSnapshot();
            const applied = Object.keys(turn.aiWrites).filter((f) => !turn.userClaimed.has(f));
            const summary: AppliedTurnSummary = {
                applied,
                keptUserEdit: Array.from(turn.userClaimed),
                rejected: turn.rejected,
                truncated: truncatedFields,
            };
            const truncNote = final.truncated && !stopped ? 'The reply was cut off before it finished.' : undefined;
            const suggestions = collectSuggestions(adapterRef.current, final.suggestions);
            updateMessage(replyId, {
                content: final.prose,
                pending: false,
                summary,
                error: error ?? truncNote,
                ...(suggestions.length > 0 && { suggestions }),
            });
            setRecentlyChanged(new Set(applied.filter((f) => (turn.aiWrites[f] ?? []).some((v) => sameValue(current[f], v)))));
            if (applied.length === 0 && !hasAppliedAnywhere(turnsRef.current, turn.messageId)) setHasUnsavedAiChanges(false);
            afterLastTurnRef.current = pick(current, fieldNames());
            setIsStreaming(false);
            if (abortRef.current === controller) abortRef.current = null;
        })();
    }, [chatEndpoint, defaultAccount, getDefaultModel, fieldNames, flush, updateMessage]);

    const undo = useCallback((messageId: string) => {
        const turn = turnsRef.current.get(messageId);
        if (!turn) return;
        const a = adapterRef.current;
        const { restore } = planRevert({
            fields: Object.keys(turn.aiWrites),
            turnStart: turn.turnStart,
            aiWrites: turn.aiWrites,
            current: a.getSnapshot(),
        });
        if (Object.keys(restore).length > 0) a.apply(restore);
        turn.aiWrites = {};
        updateMessage(messageId, { undone: true });
        setRecentlyChanged(new Set());
        if (!hasAppliedAnywhere(turnsRef.current)) setHasUnsavedAiChanges(false);
        // The model should see the restored values as the new baseline.
        afterLastTurnRef.current = pick(a.getSnapshot(), fieldNames());
    }, [fieldNames, updateMessage]);

    const resolveSuggestion = useCallback((messageId: string, kind: string, id: string, action: 'add' | 'dismiss') => {
        const msg = messagesRef.current.find((m) => m.id === messageId);
        const item = msg?.suggestions?.find((s) => s.kind === kind && s.id === id);
        if (!item || item.status !== 'pending') return;
        if (action === 'add') {
            const spec = adapterRef.current.suggestions?.find((s) => s.kind === kind);
            if (!spec) return;
            spec.apply(item);
            setHasUnsavedAiChanges(true);
        }
        const status: SuggestionStatus = action === 'add' ? 'added' : 'dismissed';
        setMessages((prev) => prev.map((m) => (m.id !== messageId ? m : {
            ...m,
            suggestions: m.suggestions?.map((s) => (s.kind === kind && s.id === id ? { ...s, status } : s)),
        })));
    }, []);

    const markSaved = useCallback(() => setHasUnsavedAiChanges(false), []);

    return {
        messages,
        isStreaming,
        recentlyChanged,
        send,
        stop,
        undo,
        resolveSuggestion,
        hasUnsavedAiChanges,
        markSaved,
        available: Boolean(chatEndpoint),
    };
}

/** Validate the reply's "suggestions" against the adapter's specs; drop anything unknown. */
export function collectSuggestions(
    adapter: FormCopilotAdapter,
    raw: Record<string, unknown>,
): Array<SuggestionItem & { status: SuggestionStatus }> {
    const out: Array<SuggestionItem & { status: SuggestionStatus }> = [];
    const seen = new Set<string>();
    for (const spec of adapter.suggestions ?? []) {
        const list = raw[spec.kind];
        if (!Array.isArray(list)) continue;
        for (const entry of list.slice(0, 10)) {
            const item = spec.validate(entry);
            if (!item) continue;
            const key = `${spec.kind}:${item.id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ ...item, kind: spec.kind, status: 'pending' });
        }
    }
    return out;
}

function hasAppliedAnywhere(turns: Map<string, Turn>, exceptPending?: string): boolean {
    for (const [id, t] of Array.from(turns.entries())) {
        if (id === exceptPending) continue;
        if (Object.keys(t.aiWrites).length > 0) return true;
    }
    return false;
}
