// src/hooks/useChatService.js
import { useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import HomeContext from '@/components/Home/home.context';
import { killRequest as killReq, MetaHandler } from '../services/chatService';
import { ChatBody, Conversation, CustomFunction, JsonSchema, Message, MessageType, newMessage } from "@/types/chat";
import { ColumnsSpec, } from "@/utils/app/csv";
import { Plugin, PluginID } from '@/types/plugin';
import json5 from "json5";
import { DefaultModels, Model } from "@/types/model";
import { newStatus } from "@/types/workflow";
import { ReservedTags } from "@/types/tags";
import { deepMerge } from "@/utils/app/state";
import toast from "react-hot-toast";
import { OutOfOrderResults } from "@/utils/app/outOfOrder";
import { createStreamUpdateCoalescer } from "@/utils/app/streamUpdateCoalescer";
import { condenseForConversationHistory, conversationWithCompressedMessages, isRemoteConversation, remoteForConversationHistory, saveConversations, upsertConversationEntry } from "@/utils/app/conversation";
import { getHook } from "@/utils/app/chathooks";
import { AttachedDocument } from "@/types/attacheddocument";
import { Prompt } from "@/types/prompt";
import { usePromptFinderService } from "@/hooks/usePromptFinderService";
import { useChatService } from "@/hooks/useChatService";
import { DEFAULT_TEMPERATURE } from "@/utils/app/const";
import { uploadConversation } from "@/services/remoteConversationService";
import { doReadMemoryOp } from '@/services/memoryService';
import {
    ExtractedFact,
    Memory,
} from '@/types/memory';
import { getSettings } from '@/utils/app/settings';
import { applyRagOptions, selectorVetoFlags } from '@/utils/app/ragOptions';
import { useStableFeatureFlags } from '@/components/NewUI/shared/useStableFeatureFlags';
import { isBasePrompt } from '@/utils/app/basePrompts';
import { getDeploymentFeatureAvailability } from '@/components/NewUI/shared/deploymentFeaturePolicy';
import { getUserWebSearchEnabled } from '@/components/NewUI/shared/userWebSearch';
import { getManualChatToolOptions } from '@/components/NewUI/shared/conversationChatTools';
import { promptForData } from '@/utils/app/llm';
import {
    buildExtractFactsPrompt,
    getRelevantMemories,
    buildMemoryContextPrompt
} from '@/utils/app/memory';
import { handleAgentRun, handleAgentRunResult, isWaitingForAgentResponse } from '@/utils/app/agent';
import { lzwCompress } from '@/utils/app/lzwCompression';
import { resolveContextString, messagesToCached } from '@/utils/app/contextConversations';
import { saveContextCache } from '@/utils/app/storage';
import { calculatePromptCostDetailed, formatCost } from '@/utils/app/costEstimation';
import { getFullTimestamp } from '@/utils/app/date';
import { getContinuationCarryOver } from '@/utils/app/mcpContinuation';
import { buildExistingArtifactsPrompt } from '@/components/NewUI/shared/autoArtifactStream';
import { addAttachedArtifactDetails, buildAttachedArtifactContext } from '@/components/NewUI/shared/savedChatContext';
import { isDocsEditorEnabled } from '@/components/NewUI/docs/docsFlag';
import { openDocContextPrompt } from '@/components/NewUI/docs/openDocRegistry';
import { getEnabledMCPToolsForLLM, handleMCPToolCall } from '@/services/mcpToolExecutor';

export type ChatRequest = {
    message: Message;
    endpoint?: string;
    deleteCount?: number;
    plugins?: Plugin[];
    /** True only for classic-UI sends, where the user plugin selector is live. */
    pluginSelectorActive?: boolean;
    existingResponse?: any;
    rootPrompt?: string | null;
    documents?: AttachedDocument[] | null;
    uri?: string | null;
    options?: { enableWebSearch?: boolean; skipRag?: boolean; [key: string]: any };
    assistantId?: string;
    prompt?: Prompt;
    conversationId?: string;
};

/**
 * Agent-run polling guards. BOTH are module-level (not useRef) on purpose.
 *
 * `useSendService()` is instantiated by MANY components at once — Chat.tsx,
 * ConversationViewShell, ConversationComposer, and every AutonomousBlock /
 * OpBlock / InvokeBlock rendered inside a streamed message. Each instance runs
 * its own copy of the `isWaitingForAgentResponse` effect below, so a per-instance
 * `useRef` guard cannot prevent N concurrent pollers for the SAME sessionId.
 *
 * That was the actual bug behind the endless `/vu-agent/get-latest-agent-state`
 * flood: the first poller consumed the agent result and finished the chat, but
 * the other pollers kept hitting the endpoint once per second for the full
 * MAX_POLL_DURATION_MS (5 min) because the backend no longer returns a `result`
 * for an already-consumed session (so `state.inProgress ?? true` stayed true).
 *
 * _activeAgentPolls    — a session currently being polled by SOME instance.
 *                        Guarantees exactly one poller per session app-wide.
 * _exhaustedAgentSessions — a session already polled to a terminal state
 *                        (success, timeout, or error). Prevents a restart when
 *                        `endTime` fails to persist (stale conversation closure,
 *                        navigation mid-poll, etc.).
 *
 * A genuinely new agent task always gets a fresh sessionId, so neither set can
 * block legitimate work.
 */
const _activeAgentPolls = new Set<string>();
const _exhaustedAgentSessions = new Set<string>();

/**
 * An agentRun with no endTime that started longer ago than this is considered
 * dead (tab closed mid-run, crash, WAF block) and is never resumed. Must be
 * comfortably larger than MAX_POLL_DURATION_MS (5 min) in utils/app/agent.ts.
 */
const STALE_AGENT_RUN_MS = 10 * 60 * 1000;

// A send outlives the component that started it: the chat view is keyed by conversation id, so
// clicking another chat or "new chat" unmounts the view (and this hook's host) while the response
// keeps streaming. A ref refreshed only on render then goes stale and still reports the old chat
// as "selected". This module-level mirror is kept current by a component that stays mounted for
// the life of the page (see useLiveHomeStateMirror) so in-flight sends can read the real state.
const liveHome: { mounted: boolean; selectedId?: string; conversations?: Conversation[] } = { mounted: false };

// `messageIsStreaming` is one global boolean, so with a response generating in chat A every other
// view (sidebar spinner, hidden message actions, stop button) behaves as if *it* were generating.
// This records which conversation(s) the in-flight send belongs to so views can tell the difference.
// Empty means "unknown" (e.g. a path that doesn't record it): callers then fall back to the global flag.
const NO_IDS: readonly string[] = [];
let streamingIds: readonly string[] = NO_IDS;
const streamingListeners = new Set<() => void>();
const publishStreamingIds = (next: readonly string[]) => {
    if (next === streamingIds || (next.length === streamingIds.length && next.every((id, i) => id === streamingIds[i]))) return;
    streamingIds = next;
    streamingListeners.forEach(l => l());
};
/** The chat the user has open right now — readable from a stream whose host view has unmounted. */
export const getLiveSelectedConversationId = (fallback?: string) => liveHome.mounted ? liveHome.selectedId : fallback;
export const getLiveConversations = () => liveHome.mounted ? liveHome.conversations : undefined;
export const markConversationStreaming = (id?: string) => {
    if (id && !streamingIds.includes(id)) publishStreamingIds([...streamingIds, id]);
};
// An artifact stream starts the moment the chat reply that requested it ends, so the reply's
// "streaming off" clear can land after the artifact recorded its chat — leaving no owner until the
// first artifact chunk. The claimed owner survives those clears until the artifact stream releases it.
let artifactStreamOwner: string | undefined;
export const claimArtifactStream = (id: string) => {
    artifactStreamOwner = id;
    markConversationStreaming(id);
};
export const releaseArtifactStream = (id: string) => {
    if (artifactStreamOwner === id) artifactStreamOwner = undefined;
};
export const clearStreamingConversations = () => publishStreamingIds(artifactStreamOwner ? [artifactStreamOwner] : NO_IDS);
export const getStreamingConversationIds = () => streamingIds;
export function useStreamingConversationIds(): readonly string[] {
    return useSyncExternalStore(
        (cb) => { streamingListeners.add(cb); return () => { streamingListeners.delete(cb); }; },
        () => streamingIds,
        () => NO_IDS,
    );
}
/** Is `conversationId` the one generating? Falls back to the global flag when the owner is unknown. */
export const isConversationStreaming = (
    messageIsStreaming: boolean | undefined,
    ids: readonly string[],
    conversationId?: string,
): boolean => !!messageIsStreaming && (ids.length === 0 || (!!conversationId && ids.includes(conversationId)));

export const CHAT_BUSY_EVENT = 'amplifyChatBusyNotice';
/**
 * True (and a "please wait" notice is raised) when a response is still being generated in a
 * DIFFERENT chat than `conversationId`. Sends are blocked then: the generating flags are global,
 * so a second concurrent send would corrupt the first one's state.
 */
export const blockIfOtherChatGenerating = (conversationId?: string): boolean => {
    if (streamingIds.length === 0 || (conversationId && streamingIds.includes(conversationId))) return false;
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CHAT_BUSY_EVENT));
    return true;
};

/** Mount once, high in the tree, to keep in-flight sends aware of the user's current selection. */
export function useLiveHomeStateMirror() {
    const { state: { selectedConversation, conversations, messageIsStreaming } } = useContext(HomeContext);
    liveHome.mounted = true;
    liveHome.selectedId = selectedConversation?.id;
    liveHome.conversations = conversations;
    useEffect(() => () => { liveHome.mounted = false; liveHome.conversations = undefined; }, []);
    // Whoever turned the global flag off (stop button, error path, …) ends every recorded send.
    useEffect(() => { if (!messageIsStreaming) clearStreamingConversations(); }, [messageIsStreaming]);
}

export function useSendService() {
    const {
        state: { selectedConversation, conversations, featureFlags, folders, chatEndpoint, statsService, extractedFacts, memoryExtractionEnabled, defaultAccount, promptCostAlert },
        getDefaultModel, handleUpdateSelectedConversation,
        postProcessingCallbacks,
        dispatch: rawHomeDispatch,
    } = useContext(HomeContext);
    const stableFeatureFlags = useStableFeatureFlags();
    const deploymentAvailability = getDeploymentFeatureAvailability(stableFeatureFlags as any);


    // Reads/writes go to the live mirror when it is mounted, so a send whose host component has
    // unmounted still builds its history updates on the current list (not a stale snapshot that
    // would drop chats created or edited since).
    const localConversationsRef = useRef(conversations);
    const conversationsRef = useMemo(() => ({
        get current(): Conversation[] {
            return liveHome.mounted && liveHome.conversations ? liveHome.conversations : localConversationsRef.current;
        },
        set current(value: Conversation[]) {
            localConversationsRef.current = value;
            if (liveHome.mounted) liveHome.conversations = value;
        },
    }), []);
    const messageTimestampRef = useRef<string | undefined>(undefined);

    // Always-fresh handle on the selected conversation so the agent poller (which
    // can run for minutes) writes `endTime` back to the CURRENT conversation
    // instead of the snapshot captured when the poll started.
    const selectedConversationRef = useRef(selectedConversation);
    selectedConversationRef.current = selectedConversation;

    // A send keeps streaming into `selectedConversation` for as long as the response lasts
    // (and writes it once more when it finishes). If the user has since opened another chat
    // or started a new one, those writes would yank the view back to the conversation that
    // is generating. Drop any selection write for a conversation that is no longer the
    // selected one; the finished conversation still lands in `conversations` by id, so
    // nothing is lost.
    const homeDispatch = useCallback((action: any) => {
        if (
            action &&
            !action.type &&
            action.field === 'selectedConversation' &&
            action.value &&
            action.value.id !== (liveHome.mounted ? liveHome.selectedId : selectedConversationRef.current?.id)
        ) {
            return;
        }
        if (action && !action.type && action.field === 'messageIsStreaming' && !action.value) clearStreamingConversations();
        rawHomeDispatch(action);
    }, [rawHomeDispatch]);

    useEffect(() => {
        conversationsRef.current = conversations;
    }, [conversations]);

    const foldersRef = useRef(folders);

    useEffect(() => {
        foldersRef.current = folders;
    }, [folders]);

    const cleanupHomeState = () => {
        homeDispatch({ field: 'messageIsStreaming', value: false });
        homeDispatch({ field: 'loading', value: false });
        homeDispatch({ field: 'status', value: [] });
    }

    const {
        sendChatRequest,
        sendJsonChatRequestWithSchemaLoose,
        sendFunctionChatRequest,
        sendJsonChatRequest,
        sendJsonChatRequestWithSchema,
        sendCSVChatRequest
    } = useChatService();

    const { getPrefix } = usePromptFinderService();


    useEffect(() => {
        const awaitAgentRun = async (sessionId: string, runKey: string) => {
            // `runKey` identifies ONE run. The backend reuses the conversation id as
            // the sessionId for every agent run in a chat, so guarding on sessionId
            // alone blocked every run after the first (e.g. a connector reused on a
            // later turn). Polling still uses the real sessionId.
            // Already polled to a terminal state — never poll it again. Guards the
            // case where `endTime` failed to persist back onto the conversation.
            if (_exhaustedAgentSessions.has(runKey)) return;

            // Some other useSendService() instance is already polling this session.
            // Only one poller per session may exist app-wide, otherwise the extra
            // pollers keep hammering the endpoint after the winner consumes the
            // result (the backend then stops returning `result`, so those loops run
            // to the full 5-minute timeout).
            if (_activeAgentPolls.has(runKey)) return;
            _activeAgentPolls.add(runKey);

            try {
                markConversationStreaming(liveHome.mounted ? liveHome.selectedId : selectedConversationRef.current?.id);
                homeDispatch({ field: 'messageIsStreaming', value: true });
                const agentResult = await handleAgentRun(sessionId, (status: any) => homeDispatch({ field: "status", value: [newStatus(status)] }));
                // Re-read the conversation: the poll may have run for minutes.
                const conversation = selectedConversationRef.current ?? selectedConversation;
                if (agentResult && conversation) {
                    const lastIndex = conversation.messages.length - 1;
                    conversation.messages[lastIndex].data.state.agentLog = lzwCompress(JSON.stringify(agentResult));
                    const updatedConversation = await handleAgentRunResult(agentResult, conversation, getDefaultModel(DefaultModels.CHEAPEST), defaultAccount, homeDispatch, statsService, chatEndpoint || '');
                    handleUpdateSelectedConversation(updatedConversation);
                } else {
                    console.error("Agent run failed or timed out");
                    // Show a visible error toast so the user knows what happened.
                    // This covers both the WAF-blocked scenario and any case where
                    // the agent never responded within MAX_POLL_DURATION_MS.
                    toast.error(
                        "The assistant did not respond in time. Please try again.",
                        { duration: 8000 }
                    );
                    const updatedMessages = conversation?.messages;
                    if (updatedMessages) {
                        const lastMsgIndex = updatedMessages.length - 1;
                        updatedMessages[lastMsgIndex].content = "No response from the agent. Please try again later.";
                        if (updatedMessages[lastMsgIndex].data?.state?.agentRun) {
                            updatedMessages[lastMsgIndex].data.state.agentRun.endTime = new Date();
                        }
                        handleUpdateSelectedConversation({ ...conversation!, messages: updatedMessages });
                    }
                }
            } catch (e) {
                // Never let a throw here leave the session eligible for re-polling.
                console.error("Agent run handling failed:", e);
            } finally {
                _activeAgentPolls.delete(runKey);
                // Permanently mark as exhausted so future useEffect ticks (triggered
                // by message changes while the poll was running) cannot restart it.
                _exhaustedAgentSessions.add(runKey);
                cleanupHomeState();
            }
        }

        if (selectedConversation) {
            const agentRunData = isWaitingForAgentResponse(selectedConversation);
            if (agentRunData?.sessionId) {
                // startTime may be a Date or its serialized string; normalize so the
                // same run always yields the same key.
                const startMs = agentRunData.startTime ? new Date(agentRunData.startTime).getTime() : NaN;
                const runKey = `${agentRunData.sessionId}:${Number.isNaN(startMs) ? '' : startMs}`;
                // A conversation reloaded from storage can carry an agentRun that never
                // got an endTime (tab closed mid-run, crash, WAF block). Polling it is
                // pointless — the run is long dead — and it would burn a full 5-minute
                // poll on every page load. Only resume runs that could plausibly still
                // be alive.
                const startedAt = agentRunData.startTime ? new Date(agentRunData.startTime).getTime() : NaN;
                const isStale = !Number.isNaN(startedAt) && (Date.now() - startedAt) > STALE_AGENT_RUN_MS;
                if (isStale) {
                    _exhaustedAgentSessions.add(runKey);
                } else {
                    awaitAgentRun(agentRunData.sessionId, runKey);
                }
            }
        }
    }, [selectedConversation?.messages]);


    const handleSend = useCallback(
        async (request: ChatRequest, shouldAbort: () => boolean) => {
            return new Promise(async (resolve, reject) => {
                // Safety net for sends that don't pre-check (retry, edit, …).
                if (blockIfOtherChatGenerating(selectedConversation?.id)) { resolve(null); return; }
                if (selectedConversation) {

                    let {
                        message,
                        deleteCount,
                        plugins,
                        existingResponse,
                        rootPrompt,
                        documents,
                        uri,
                        options,
                        conversationId
                    } = request;
                    // Both New UI composers send through this service, including the
                    // hidden text-only input and first sends with attachments.
                    options = { ...getManualChatToolOptions(selectedConversation, featureFlags), ...options };
                    const allowAttachedArtifacts = stableFeatureFlags.artifacts === true && deploymentAvailability.artifacts;
                    if (allowAttachedArtifacts && message.role === 'user') {
                        message = addAttachedArtifactDetails(message, selectedConversation);
                    }
                    messageTimestampRef.current = new Date().toISOString();

                    const featureOptions = getSettings(stableFeatureFlags).featureOptions;
                    // The plugin selector is live only in the classic UI (request.pluginSelectorActive,
                    // set by Chat.tsx) and only when the admin flag shows it. The new UI keeps
                    // server-owned routing; explicit MCP/connector tools use their own fields.
                    const pluginActive = request.pluginSelectorActive === true && stableFeatureFlags.pluginsOnInput === true;
                    const pluginIds: string[] | null = pluginActive ? plugins?.map((plugin: Plugin) => plugin.id) ?? [] : null;

                    const { content, label } = getPrefix(selectedConversation, message);
                    if (content) {
                        message.content = content + " " + message.content;
                        message.label = label;
                    }

                   
                    let updatedConversation: Conversation;
                    if (deleteCount) {
                        const updatedMessages = [...(selectedConversation.messages ?? [])];
                        for (let i = 0; i < deleteCount; i++) {
                            updatedMessages.pop();
                        }
                        updatedConversation = {
                            ...selectedConversation,
                            messages: [...updatedMessages, message],
                            date: getFullTimestamp(),
                        };
                    } else {
                        updatedConversation = {
                            ...selectedConversation,
                            messages: [...(selectedConversation.messages ?? []), message],
                            date: getFullTimestamp(),
                        };
                    }

                    // 💰 PROMPT COST ALERT - Check cost before sending
                    if (selectedConversation
                        && selectedConversation?.model
                        && !options?.ragOnly
                        && promptCostAlert?.isActive) {

                        console.log('✅ Prompt cost alert IS ACTIVE - calculating cost...');

                        try {
                            // 🚀 OPTIMIZED: Calculate once with detailed breakdown, format once
                            const contextWindow = selectedConversation.model.inputContextWindow || 128000;
                            const { cost: estimatedCost, breakdown } = calculatePromptCostDetailed(
                                updatedConversation,
                                selectedConversation.model,
                                options
                            );
                            const numberOfPrompts = Math.ceil(breakdown.totalTokens / contextWindow);
                            const formattedCost = formatCost(estimatedCost);
                            const formattedThreshold = formatCost(promptCostAlert.cost);

                            console.log(`💰 Estimated prompt cost: ${formattedCost} | Threshold: ${formattedThreshold}`);

                            // Check if cost exceeds the admin-set threshold
                            if (estimatedCost > promptCostAlert.cost) {
                                console.log(`🚨 COST EXCEEDS THRESHOLD! (${formattedCost} > ${formattedThreshold}) - showing alert...`);

                                // Replace placeholders in the admin's alert message
                                let alertMessage = promptCostAlert.alertMessage ||
                                    'This prompt will cost approximately <totalCost>. Do you want to continue?';

                                // Handle both $<totalCost> (old style) and <totalCost> (new style)
                                alertMessage = alertMessage.replace(/\$<totalCost>/g, formattedCost);
                                alertMessage = alertMessage.replace(/<totalCost>/g, formattedCost);
                                alertMessage = alertMessage.replace(/<prompts>/g, numberOfPrompts.toString());

                                // Show confirmation dialog via home state
                                const confirmationPromise = new Promise<boolean>((resolveConfirm) => {
                                    homeDispatch({
                                        field: 'promptCostAlertModal',
                                        value: {
                                            isOpen: true,
                                            message: alertMessage,
                                            cost: formattedCost,
                                            prompts: numberOfPrompts,
                                            onConfirm: () => {
                                                homeDispatch({ field: 'promptCostAlertModal', value: null });
                                                resolveConfirm(true);
                                            },
                                            onDeny: () => {
                                                homeDispatch({ field: 'promptCostAlertModal', value: null });
                                                resolveConfirm(false);
                                            }
                                        }
                                    });
                                });

                                const userConfirmed = await confirmationPromise;

                                if (!userConfirmed) {
                                    // User cancelled - clean up and exit
                                    console.log('⚠️ User cancelled due to high cost');
                                    cleanupHomeState();
                                    resolve({ success: false, cancelled: true });
                                    return;
                                }

                                // User confirmed - log and proceed
                                console.log('✅ User confirmed high-cost prompt');
                            } else {
                                console.log(`✅ Cost within threshold (${formattedCost} <= ${formattedThreshold}) - proceeding without alert`);
                            }
                        } catch (error) {
                            // If cost calculation fails, log error but don't block the message
                            console.error('❌ Error calculating prompt cost:', error);
                            // Continue sending - don't block user due to calculation error
                        }
                    } else {
                        console.log('ℹ️ Prompt cost alert skipped:', {
                            reason: !promptCostAlert?.isActive ? 'Alert not active' :
                                !selectedConversation?.model ? 'No model selected' :
                                    options?.ragOnly ? 'RAG only mode' : 'Unknown'
                        });
                    }
                    // console.log("updated: ", updatedConversation.messages);

                    if (!updatedConversation.model) {
                        const defaultModel = getDefaultModel(DefaultModels.DEFAULT)
                        console.log("WARNING: MODEL IS UNDEFINED SETTING TO DEFAULT: ", defaultModel);
                        updatedConversation.model = defaultModel;
                    }

                    // First exchange of a fresh chat: give it a real name straight away so it
                    // shows up in Recents the moment the prompt is sent. The sidebar hides
                    // "New Conversation" placeholders, and cloud history rows carry no messages,
                    // so without this the chat is invisible until the response completes.
                    // An AI-generated title replaces this provisional one as soon as it is ready.
                    const isFirstExchange =
                        updatedConversation.name === 'New Conversation' &&
                        updatedConversation.messages.length === 1;
                    if (isFirstExchange) {
                        const firstPrompt = (updatedConversation.messages[0].content ?? '').replace(/\s+/g, ' ').trim();
                        updatedConversation = {
                            ...updatedConversation,
                            name: firstPrompt
                                ? (firstPrompt.length > 30 ? firstPrompt.substring(0, 30) + '...' : firstPrompt)
                                : updatedConversation.name,
                        };
                    }

                    homeDispatch({
                        field: 'selectedConversation',
                        value: updatedConversation,
                    });

                    {
                        // Make sure the history list (what the sidebar renders) has this chat now,
                        // not only after the stream ends.
                        const listed = conversationsRef.current.some(c => c.id === updatedConversation.id);
                        // Local chats are persisted (with the new prompt) on every send, and cloud chats
                        // when they are new to the list. Previously a follow-up prompt was only written
                        // when the response finished, so closing the tab mid-stream lost it.
                        if (isFirstExchange || !listed || !isRemoteConversation(updatedConversation)) {
                            const entry = condenseForConversationHistory(updatedConversation);
                            const withEntry: Conversation[] = upsertConversationEntry(conversationsRef.current, entry);
                            conversationsRef.current = withEntry;
                            homeDispatch({ field: 'conversations', value: withEntry });
                            saveConversations(withEntry);
                        }
                        // Cloud chats: save the prompt right away too. The save queue persists it locally
                        // first, serializes it with the later saves and retries on failure.
                        if (isRemoteConversation(updatedConversation)) {
                            void uploadConversation(updatedConversation, foldersRef.current);
                        }
                    }

                    if (isFirstExchange) {
                        // Generate the title in parallel with the response instead of after it.
                        // `updatedConversation` is shared with the streaming loop below, so assigning
                        // the new name here is carried into every later write of the conversation.
                        (async () => {
                            try {
                                const promptMessages = updatedConversation.messages
                                    .slice(0, 1)
                                    .map(m => ({ ...m, data: {}, configuredTools: [] }));
                                promptMessages[0].content = `Look at the following prompt: "${promptMessages[0].content}" \n\nYour task: As an AI proficient in summarization, create a short concise title for the given prompt. Ensure the title is under 30 characters.`;
                                const customName = await promptForData(
                                    chatEndpoint || '',
                                    promptMessages,
                                    getDefaultModel(DefaultModels.CHEAPEST),
                                    'Respond with only the title name and nothing else.',
                                    defaultAccount,
                                    statsService,
                                    10
                                );
                                const title = customName?.trim();
                                if (!title) return; // keep the provisional name
                                updatedConversation = { ...updatedConversation, name: title };
                                // Patch the name only; the stream owns the rest of the entry. Map-only so a
                                // chat the user deleted mid-stream is not resurrected.
                                const renamed: Conversation[] = conversationsRef.current.map(
                                    c => c.id === updatedConversation.id ? { ...c, name: title } : c
                                );
                                conversationsRef.current = renamed;
                                homeDispatch({ field: 'conversations', value: renamed });
                                saveConversations(renamed);
                                // Ignored by the guarded dispatch if the user has moved to another chat.
                                homeDispatch({ field: 'selectedConversation', value: updatedConversation });
                                if (isRemoteConversation(updatedConversation)) {
                                    uploadConversation(updatedConversation, foldersRef.current);
                                }
                            } catch (e) {
                                console.warn('Auto-rename failed:', e);
                            }
                        })();
                    }

                    homeDispatch({ field: 'loading', value: true });
                    markConversationStreaming(updatedConversation.id);
                    homeDispatch({ field: 'messageIsStreaming', value: true });

                    let isArtifactsOn = deploymentAvailability.artifacts &&
                        // Preserve provider/base-prompt limitations; routing decides whether to use it.
                        (!pluginIds || (pluginIds.includes(PluginID.ARTIFACTS) && !pluginIds.includes(PluginID.CODE_INTERPRETER))) &&
                        // turn off artifacts for base prompt templates
                        !(selectedConversation?.promptTemplate && isBasePrompt(selectedConversation.promptTemplate.id));

                    // honor assistant does not support artifact flag 
                    const astFeatureOptions = message.data?.assistant?.definition?.featureOptions;
                    const explicitArtifactIntent = options?.artifactsMode === true;
                    if (!explicitArtifactIntent && astFeatureOptions && 'IncludeArtifactsInstr' in astFeatureOptions &&
                        !astFeatureOptions.IncludeArtifactsInstr) {
                        console.log("Artifacts disabled for assistant: ", message.data?.assistant?.definition?.name);
                        isArtifactsOn = false;
                    }

                    if (explicitArtifactIntent && !deploymentAvailability.artifacts) {
                        options = { ...(options || {}) };
                        delete options.artifactsMode;
                    }
                    if (!deploymentAvailability.artifacts) isArtifactsOn = false;
                    console.log("Artifacts available: ", isArtifactsOn)
                    if (selectedConversation?.promptTemplate && isBasePrompt(selectedConversation.promptTemplate.id)) {
                        console.log("Artifacts disabled for base prompt template: ", selectedConversation.promptTemplate.name);
                    }
                    // Smart focused messages are absent from the request path.

                    const isMemoryOn = deploymentAvailability.memory && stableFeatureFlags.memory === true &&
                        (!pluginIds || pluginIds.includes(PluginID.MEMORY));
                    console.log("Memory on: ", isMemoryOn)

                    // One memory read per turn. It is independent of the MCP tool lookup and of
                    // context resolution, so it starts now and is awaited where it is needed.
                    // The same read feeds fact extraction after the response (previously a second
                    // full read). The no-op catch keeps an unawaited rejection from surfacing.
                    const memoryReadPromise: Promise<any> | null = isMemoryOn ? doReadMemoryOp({}) : null;
                    memoryReadPromise?.catch(() => {});

                    console.log("Conversation tokens: ", updatedConversation.maxTokens);

                    const removedIds = new Set(updatedConversation.removedDocumentIds || []);

                    // Filter out removed documents from all messages
                    const filteredMessages = updatedConversation.messages.map(msg => {
                        if (msg.data?.dataSources && msg.data.dataSources.length > 0) {
                            const filteredDataSources = msg.data.dataSources.filter((ds: any) => !removedIds.has(ds.id));
                            return {
                                ...msg,
                                data: {
                                    ...msg.data,
                                    dataSources: filteredDataSources
                                }
                            };
                        }
                        return msg;
                    });

                    // ── Cross-conversation context injection ──────────────────
                    // Resolve context from other conversations (local or cached cloud)
                    // and prepend as a silent user message. This never touches the
                    // displayed conversation — it only exists in the outgoing request.
                    const contextEntries = (updatedConversation.contextConversations ?? [])
                        .filter(entry => entry.conversationId !== updatedConversation.id);
                    let messagesForRequest = filteredMessages;
                    if (contextEntries.length > 0) {
                        const contextStr = await resolveContextString(
                            contextEntries,
                            conversationsRef.current,
                        );
                        if (contextStr.trim().length > 0) {
                            const contextMessage: Message = {
                                id: `ctx-inject-${Date.now()}`,
                                role: 'user',
                                content: `[Additional context from other conversations — use as background knowledge]\n\n${contextStr}\n\n[End of additional context]`,
                                type: 'context',
                                data: {},
                            };
                            messagesForRequest = [contextMessage, ...filteredMessages];
                        }
                    }
                    if (allowAttachedArtifacts) {
                        const artifactContext = buildAttachedArtifactContext(updatedConversation, updatedConversation.model.inputContextWindow);
                        if (artifactContext) {
                            messagesForRequest = [{
                                id: `artifact-context-${message.id}`,
                                role: 'user',
                                content: artifactContext,
                                type: 'context',
                                data: {},
                            }, ...messagesForRequest];
                        }
                    }
                    // ─────────────────────────────────────────────────────────

                    // Model selection remains explicit and assistant-aware. Automatic
                    // feature routing is performed once by the backend ordinary-chat
                    // router so UI and API requests cannot diverge.
                    const resolvedModel = updatedConversation.model;
                    console.log("Model in use: ", resolvedModel.name);

                    let chatBody: ChatBody = {
                        model: resolvedModel,
                        messages: messagesForRequest,
                        prompt: rootPrompt || updatedConversation.prompt || "",
                        temperature: updatedConversation.temperature || DEFAULT_TEMPERATURE,
                        maxTokens: updatedConversation.maxTokens || (Math.round(resolvedModel.outputTokenLimit / 2)),
                        conversationId
                    };

                    // Backend routing owns optional web-search selection. The classic plugin
                    // selector can only veto web search / artifacts; the user's own opt-out
                    // (Settings -> General) is applied below, after manual tool options merge.
                    const vetoes = selectorVetoFlags(pluginActive, pluginIds);
                    if (vetoes.disableWebSearch) chatBody.disableWebSearch = true;
                    // Classic selector: Artifacts is a veto, never `artifactsMode` (see selectorVetoFlags).
                    if (vetoes.disableArtifacts) chatBody.disableArtifacts = true;

                    // MCP is gated by the admin feature flag alone. The per-send `plugins`
                    // list is a snapshot some callers cache (Chat.tsx's local state is built
                    // once from the raw flags at mount), so a stale snapshot silently dropped
                    // MCP on a new conversation's first message. Which tools go out is still
                    // decided per-server by getEnabledMCPToolsForLLM. Stable flags: the raw
                    // state can briefly be a lone patch like { smartMessages } at startup.
                    const isMCPOn = stableFeatureFlags.mcp === true;
                    console.log("MCP on: ", isMCPOn);

                    let mcpTools: any[] = [];
                    if (isMCPOn) {
                        // Load MCP tools for LLM
                        try {
                            mcpTools = await getEnabledMCPToolsForLLM();
                            if (mcpTools.length > 0) {
                                // Add MCP tools to the existing tools array
                                chatBody.tools = [...(chatBody.tools || []), ...mcpTools];
                                // Flag to indicate MCP tools need client-side execution
                                chatBody.mcpEnabled = true;
                                console.log(`MCP: Added ${mcpTools.length} tools to chat body`);
                            }
                        } catch (error) {
                            console.error("Failed to load MCP tools:", error);
                        }
                    }

                    // Skills the user explicitly picked in the classic composer (SkillsToggle)
                    if (featureFlags.skills) {
                        const selectedSkills = message.data?.skills;
                        if (Array.isArray(selectedSkills) && selectedSkills.length > 0) {
                            chatBody.skills = selectedSkills;
                            chatBody.skillSelectionMode = message.data?.skillSelectionMode || 'manual';
                        }
                    }

                    console.log("Adding artifacts to chat body: ", selectedConversation.artifacts);

                    if (isArtifactsOn && selectedConversation.artifacts) {
                        console.log("Adding artifacts to chat body: ", selectedConversation.artifacts);
                        chatBody.artifacts = selectedConversation.artifacts;
                        // An edit becomes a new version only when the model reuses the artifact's exact id.
                        // It otherwise sees only the autoArtifacts blocks in history, and after a rename it
                        // tends to derive a new id from the new title, starting a separate artifact.
                        const artifactIdGuide = buildExistingArtifactsPrompt(selectedConversation.artifacts);
                        if (artifactIdGuide) {
                            chatBody.messages = [
                                { id: `artifact-ids-${Date.now()}`, role: 'system', content: artifactIdGuide, type: undefined, data: {} } as Message,
                                ...chatBody.messages,
                            ];
                        }
                    }
                    // Docs editor: the doc open next to the chat goes with the request as a
                    // system message, so the AI reads its current text (not the original
                    // attachment) and can propose edits as a ```docEdits block.
                    // Request-only, like the artifact guide above: never saved in the conversation.
                    if (isDocsEditorEnabled(stableFeatureFlags)) {
                        const openDocContext = await openDocContextPrompt(selectedConversation?.id);
                        if (openDocContext) {
                            chatBody.messages = [
                                { id: `open-doc-${Date.now()}`, role: 'system', content: openDocContext, type: undefined, data: {} } as Message,
                                ...chatBody.messages,
                            ];
                        }
                    }
                    // Automatic routing stays backend-owned. Explicit artifact
                    // requests are intent only; the backend applies deployment policy
                    // before resolving them to the artifact generator.
                    if (options?.artifactsMode === true && deploymentAvailability.artifacts) {
                        chatBody.artifactsMode = true;
                    }
                    if (options?.codeInterpreterOnly === true && deploymentAvailability.codeInterpreter) {
                        chatBody.codeInterpreterOnly = true;
                    }
                    // Reuse this conversation's code interpreter session. The backend picks the
                    // interpreter itself, so nothing else sends the saved record id back; without
                    // it every turn would start a fresh session (losing Python state and orphaning
                    // the previous one). The backend ignores it on turns that don't use the interpreter.
                    if (updatedConversation.codeInterpreterRecordId && deploymentAvailability.codeInterpreter) {
                        chatBody.codeInterpreterRecordId = updatedConversation.codeInterpreterRecordId;
                    }

                    if (selectedConversation?.projectId) {
                        // console.log("Selected Project Memory ID:", selectedConversation.projectId);
                        chatBody.projectId = selectedConversation.projectId;
                    }

                    // Handle memory operations in parallel with the main request flow
                    if (isMemoryOn) {
                        // For memory context, use a short timeout to keep the request moving
                        // if memory retrieval takes too long
                        try {
                            // Race the (already running) read against a timeout, and clear the
                            // timer either way so it does not outlive the send.
                            let memoryTimer: ReturnType<typeof setTimeout> | undefined;
                            const memoriesResponse = await Promise.race([
                                memoryReadPromise as Promise<any>,
                                new Promise<any>((_, reject) => {
                                    memoryTimer = setTimeout(() => reject(new Error('Memory fetch timeout')), 500); // 500ms timeout
                                })
                            ]).finally(() => clearTimeout(memoryTimer));
                            const allMemories = JSON.parse(memoriesResponse.body).memories || [];
                            const relevantMemories = getRelevantMemories(allMemories);
                            const memoryContext = buildMemoryContextPrompt(relevantMemories);

                            if (memoryContext) {
                                chatBody.prompt += '\n\n' + memoryContext;
                            }
                        } catch (error) {
                            // If memory fetching times out or fails, just proceed without it
                            console.log("Skipping memory context due to timeout or error:", error);
                        }
                    }


                    if (uri) {
                        chatBody.endpoint = uri;
                    }

                    if (documents && documents.length > 0) {

                        const dataSources = documents.map((doc) => {
                            if (doc.key && doc.key.indexOf("://") === -1) {
                                return { id: "s3://" + doc.key, type: doc.type, name: doc.name || "", metadata: doc.metadata || {} };
                            } else if (doc.key && doc.key.indexOf("://") > -1) {
                                return { id: doc.key, type: doc.type, name: doc.name || "", metadata: doc.metadata || {} };
                            } else {
                                return doc;
                            }
                        });

                        const filteredDataSources = dataSources.filter(doc => !removedIds.has(doc.id));

                        if (filteredDataSources.length > 0) {
                            chatBody.dataSources = filteredDataSources;
                        }
                    } else if (message.data && message.data.dataSources && message.data.dataSources.length > 0) {
                        const filteredDataSources = message.data.dataSources
                            .map((doc: any) => {
                                return { id: doc.id, type: doc.type, name: doc.name || "", metadata: doc.metadata || {} };
                            })
                            .filter((doc: any) => !removedIds.has(doc.id));

                        if (filteredDataSources.length > 0) {
                            chatBody.dataSources = filteredDataSources;
                        }
                    }


                    // RAG / document-cache options. Independent of plugin selection (see ragOptions.ts).
                    options = applyRagOptions(options, featureFlags, pluginIds);
                    if (!featureFlags.ragEnabled) console.log('skipping rag');


                    // Do not let stale plugin settings re-enable/disable the interpreter.
                    // The backend selects it only when deployment policy permits it.
                    if (!deploymentAvailability.codeInterpreter) {
                        options = { ...(options || {}), skipCodeInterpreter: true };
                        delete options.codeInterpreterOnly;
                    } else if (pluginActive && pluginIds?.includes(PluginID.CODE_INTERPRETER)) {
                        // Classic selector: Code Interpreter selected for every message.
                        chatBody.codeInterpreterRecordId = updatedConversation.codeInterpreterRecordId;
                        options = { ...(options || {}), skipRag: true, codeInterpreterOnly: true };
                        statsService.codeInterpreterInUseEvent();
                    } else if (options?.codeInterpreterOnly !== true) {
                        options = { ...(options || {}), codeInterpreterOnly: false };
                    }

                    if (selectedConversation && selectedConversation.tags) {
                        const tags = selectedConversation.tags;
                        if (tags.includes(ReservedTags.ASSISTANT_BUILDER)) {
                            // In assistants, this has the effect of
                            // disabling the use of documents so that we
                            // can just add the document to the list of documents
                            // the assistant is using.
                            options = {
                                ...(options || {}),
                                skipRag: true,
                                ragOnly: false
                            };
                        }
                    }

                    if (selectedConversation.model?.supportsReasoning) {
                        // If the assistant enforces a thinking level, use that; otherwise use the conversation setting
                        const astDefinitionData = message.data?.assistant?.definition?.data;
                        const enforcedThinking = astDefinitionData?.enforceThinkingLevel;
                        const reasoningLevel = enforcedThinking
                            ? astDefinitionData?.thinkingLevel
                            : selectedConversation.data?.reasoningLevel;

                        if (reasoningLevel === 'off') {
                            console.log("Disabling reasoning");
                            // Disable reasoning entirely
                            options = {
                                ...(options || {}),
                                disableReasoning: true
                            };
                        } else {
                            // Set reasoning level (low, medium, high)
                            options = {
                                ...(options || {}),
                                reasoningLevel: reasoningLevel
                            };
                        }
                    }

                    if (options) {
                        const mcpEnabledValue = (chatBody as any).mcpEnabled;
                        if (options.codeInterpreterOnly === true && !deploymentAvailability.codeInterpreter) {
                            options = { ...options };
                            delete options.codeInterpreterOnly;
                        }
                        Object.assign(chatBody, options);
                        if (mcpEnabledValue !== undefined) {
                            (chatBody as any).mcpEnabled = mcpEnabledValue;
                        }
                    }
                    // The user's privacy setting applies to manual and automatic search.
                    if (!getUserWebSearchEnabled()) chatBody.disableWebSearch = true;
                    if (chatBody.disableWebSearch === true || !deploymentAvailability.webSearch) {
                        delete chatBody.enableWebSearch;
                    }

                    // console.log("Chatbody:", chatBody);

                    const parseMessageType = (message: string): {
                        prefix: "chat" | "json" | "json!" | "csv" | "fn";
                        body: string;
                        options: any | null
                    } => {
                        // This regular expression will match 'someXYZ' as a prefix and capture
                        // the contents inside the parentheses.
                        const regex = /^(\w+[\!]?)\(([^)]*)\).*/;

                        const match = message.trim().match(regex);

                        // @ts-ignore
                        //console.log("Match",match[0],match[1],match[2]);

                        if (match &&
                            match.length === 3 &&
                            match[1] &&
                            (match[1] === "json"
                                || match[1] === "json!"
                                || match[1] === "csv"
                                || match[1] === "fn") &&
                            match[2]) {
                            try {
                                return {
                                    prefix: match[1],
                                    body: message.trim().slice(match[1].length),
                                    options: match[2].length > 0 ? json5.parse(match[2]) : {}
                                };
                            } catch (e) {

                            }
                        }

                        return { prefix: "chat", body: message, options: {} }; // Return null if the message does not match the expected format
                    }

                    const controller = new AbortController();
                    const handleStopGenerationEvent = () => {
                        controller.abort();
                        console.log("Kill chat event trigger, control signal aborted value: ", controller.signal.aborted);
                    }

                    window.addEventListener('killChatRequest', handleStopGenerationEvent);
                    try {

                        const { prefix, body, options } = parseMessageType(message.content);
                        let updated = { ...message, content: body };
                        chatBody.messages = [...chatBody.messages.slice(0, -1), updated];

                        if (request.endpoint) {
                            chatBody.endpoint = request.endpoint;
                        }

                        // console.log(`Prompt:`, { prefix: prefix, options, message });

                        const generateJsonLoose = (): Promise<Response> => {
                            if (options.length === 0) {
                                return sendJsonChatRequest(chatBody, controller.signal);
                            } else {
                                return sendJsonChatRequestWithSchemaLoose(chatBody, options as JsonSchema, controller.signal)
                            }
                        }

                        let outOfOrder = false;
                        let currentState: any = {};
                        let reasoningText = "";
                        let reasoningMode = false; // support gemini reasoning
                        let text = ''; // declared here so it's accessible after the stream loop

                        const metaHandler: MetaHandler = {
                            status: (meta: any) => {
                                //capture reasoning to compress and save in state at the end of the astresponse
                                if (meta.id === "reasoning") reasoningText += meta.message;
                                homeDispatch({ type: "append", field: "status", value: newStatus(meta) })
                            },
                            mode: (modeName: string) => {
                                //console.log("Chat-Mode: "+modeName);
                                outOfOrder = (modeName === "out_of_order");
                            },
                            state: (state: any) => {
                                currentState = deepMerge(currentState, state);
                                const notice = state?.modelRateLimit;
                                if (notice?.reachedLimit === true && !currentState.modelRateLimitToastShown) {
                                    toast.error(notice.message || "You have reached the rate limit for this model. Please use another model.", { duration: 8000 });
                                    currentState = { ...currentState, modelRateLimitToastShown: true };
                                }
                            },
                            shouldAbort: () => {
                                if (shouldAbort()) {
                                    controller.abort();
                                    return true;
                                }
                                return false;
                            }
                        };

                        const invokers = {
                            "fn": () => sendFunctionChatRequest(chatBody, options.functions as CustomFunction[], options.call, controller.signal, metaHandler),
                            "chat": () => sendChatRequest(chatBody, controller.signal, metaHandler),
                            "csv": () => sendCSVChatRequest(chatBody, options as ColumnsSpec, controller.signal, metaHandler),
                            "json": () => generateJsonLoose(),
                            "json!": () => sendJsonChatRequestWithSchema(chatBody, options as JsonSchema, controller.signal, metaHandler)
                        }

                        const response = existingResponse ?? await invokers[prefix]();


                        if (!response || !response.ok) {
                            cleanupHomeState();

                            // The real error message (e.g. rate-limit details) lives in the response
                            // body, not in statusText (which is often empty over HTTP/2). Read the
                            // body and surface it via a toast so it's always visible — native alert()
                            // can be suppressed by the browser and was getting missed in prod.
                            let errorMessage = "";
                            try {
                                // Clone the response to read the body (streams can only be read once)
                                    const clonedResponse = response.clone();
                                errorMessage = (await clonedResponse.text())?.trim();
                                try {
                                    const parsed = JSON.parse(errorMessage);
                                    if (parsed?.error) errorMessage = parsed.error;
                                } catch {
                                    // Legacy/plain-text error body.
                                }
                            } catch (readError) {
                                console.error("Error reading response body:", readError);
                            }

                            // Fallbacks so the user ALWAYS sees a meaningful message
                            if (!errorMessage) {
                                if (response?.status === 429) {
                                    errorMessage = "You've reached your usage rate limit. Please try again later or contact your administrator.";
                                } else if (response?.status === 503) {
                                    errorMessage = "The assistant is temporarily unavailable. Please try again.";
                                } else {
                                    errorMessage = response?.statusText || "Your request could not be completed. Please try again.";
                                }
                            }

                            toast.error(errorMessage, { duration: 8000 });
                            return;
                        }
                        const data = response.body;
                        if (!data) {
                            cleanupHomeState();
                            return;
                        }
                        homeDispatch({ field: 'loading', value: false });
                        const reader = data.getReader();
                        const decoder = new TextDecoder();
                        let done = false;
                        text = ''; // reset for this attempt (declared before the retry loop)

                        // Reset the status display
                        homeDispatch({
                            field: 'status',
                            value: [],
                        });

                        const updatedMessages: Message[] = [
                            ...updatedConversation.messages,
                            newMessage({
                                role: 'assistant',
                                content: "",
                                data: { state: currentState }
                            }),
                        ];
                        updatedConversation = {
                            ...updatedConversation,
                            messages: updatedMessages,
                        };
                        homeDispatch({
                            field: 'selectedConversation',
                            value: updatedConversation,
                        });


                        const eventOrderingMgr = new OutOfOrderResults();
                        // Streamed snapshots of the conversation go out at most once per interval. Each read
                        // loop flushes when it ends, so no pending snapshot can land after the dispatches
                        // that follow and overwrite them.
                        const streamUpdates = createStreamUpdateCoalescer<Conversation>({
                            dispatch: (conversation) => homeDispatch({ field: 'selectedConversation', value: conversation }),
                        });

                        while (!done) {
                            try {
                                if (shouldAbort()) {
                                    controller.abort();
                                    done = true;
                                    break;
                                }
                                const { value, done: doneReading } = await reader.read();
                                done = doneReading;
                                const chunkValue = decoder.decode(value);

                                if (!outOfOrder) {
                                    if (text.includes("<thought>")) reasoningMode = true;

                                    // Split by reasoning tags and process alternately
                                    const parts = chunkValue.split(/(<\/?thought>)/);

                                    for (const part of parts) {
                                        if (part === '<thought>') {
                                            reasoningMode = true;
                                        } else if (part === '</thought>') {
                                            reasoningMode = false;
                                        } else if (part) {
                                            if (reasoningMode) {
                                                reasoningText += part;
                                                homeDispatch({ type: "append", field: "status", value: newStatus({ id: "reasoning", summary: "Thinking Details:", message: part, icon: "bolt", inProgress: true, animated: true }) });
                                            } else {
                                                text += part;
                                            }
                                        }
                                    }

                                    if (text.includes("</thought>")) reasoningMode = false;
                                } else {
                                    let event = { s: "0", d: chunkValue };
                                    try {
                                        event = JSON.parse(chunkValue);
                                    } catch (e) {
                                        //console.log("Error parsing event", e);
                                    }
                                    eventOrderingMgr.addEvent(event);
                                    text = eventOrderingMgr.getText();
                                }

                                const updatedMessages: Message[] =
                                    updatedConversation.messages.map((message, index) => {
                                        if (index === updatedConversation.messages.length - 1) {
                                            let assistantMessage =
                                            {
                                                ...message,
                                                content: text,
                                                data: { ...(message.data || {}), state: currentState }
                                            };
                                            return assistantMessage
                                        }
                                        return message;
                                    });
                                updatedConversation = {
                                    ...updatedConversation,
                                    messages: updatedMessages,
                                };
                                streamUpdates.push(updatedConversation);
                            } catch (error: any) {
                                if (controller.signal.aborted) {
                                    // A stop keeps what was on screen when it was pressed: a snapshot that is still
                                    // waiting is dropped, and the conversation is saved as it was last dispatched.
                                    updatedConversation = streamUpdates.lastDispatched() ?? updatedConversation;
                                    streamUpdates.dispose();
                                } else {
                                    // Any other read error dispatches the last snapshot before the save below.
                                    streamUpdates.flush();
                                }
                                console.error(`❌ [STREAM] Error name: ${error?.name}, message: ${error?.message}`);
                                console.error(`❌ [STREAM] Error stack:`, error?.stack);

                                if (selectedConversation.isLocal) {
                                    const updatedConversations: Conversation[] = upsertConversationEntry(conversationsRef.current, conversationWithCompressedMessages(updatedConversation));
                                    homeDispatch({ field: 'conversations', value: updatedConversations });
                                    saveConversations(updatedConversations);
                                } else {
                                    uploadConversation(updatedConversation, foldersRef.current);
                                    {
                                        const remoteEntry = remoteForConversationHistory(updatedConversation);
                                        const updatedConversations: Conversation[] = upsertConversationEntry(conversationsRef.current, remoteEntry);
                                        homeDispatch({ field: 'conversations', value: updatedConversations });
                                        saveConversations(updatedConversations);
                                        saveContextCache({ conversationId: updatedConversation.id, conversationName: updatedConversation.name, messages: messagesToCached(updatedConversation.messages ?? []), fetchedAt: Date.now() });
                                    }
                                }
                                cleanupHomeState();
                                return;
                            }
                        }
                        streamUpdates.flush();

                        // Tool execution is handled by the backend for most tools
                        // For MCP tools, we handle execution client-side since MCP servers run locally

                        // Check if there are pending MCP tool calls that need client-side execution
                        if (isMCPOn && currentState.mcpToolCalls && currentState.mcpToolCalls.length > 0) {
                            console.log("[MCP] Executing tool calls client-side:", currentState.mcpToolCalls);

                            // Execute all MCP tool calls
                            const toolResults: any[] = [];
                            for (const toolCall of currentState.mcpToolCalls) {
                                try {
                                    homeDispatch({
                                        type: "append",
                                        field: "status",
                                        value: newStatus({
                                            id: `mcp_tool_${toolCall.id}`,
                                            summary: `Executing MCP Tool`,
                                            message: `Running ${toolCall.function?.name || toolCall.name}...`,
                                            icon: "plug",
                                            inProgress: true,
                                            animated: true
                                        })
                                    });

                                    const toolName = toolCall.function?.name || toolCall.name;
                                    let parsedArgs: Record<string, unknown>;
                                    if (toolCall.function?.arguments) {
                                        if (typeof toolCall.function.arguments === 'string') {
                                            try {
                                                parsedArgs = JSON.parse(toolCall.function.arguments);
                                            } catch (parseError) {
                                                throw new Error(
                                                    `Failed to parse JSON arguments for tool "${toolName}": ` +
                                                    `${parseError instanceof Error ? parseError.message : String(parseError)}`
                                                );
                                            }
                                        } else {
                                            parsedArgs = toolCall.function.arguments;
                                        }
                                    } else {
                                        parsedArgs = toolCall.arguments || {};
                                    }
                                    const { result, toolInfo } = await handleMCPToolCall(
                                        toolName,
                                        parsedArgs
                                    );

                                    toolResults.push({
                                        tool_call_id: toolCall.id,
                                        role: 'tool',
                                        name: toolCall.function?.name || toolCall.name,
                                        content: result.content,
                                        isError: result.isError,
                                        serverName: toolInfo.serverName,
                                        toolName: toolInfo.toolName,
                                        // Store full rawResult for rendering images and rich content
                                        rawResult: result.rawResult
                                    });

                                    console.log(`[MCP] Tool ${toolInfo.toolName} executed:`, result);
                                } catch (error) {
                                    console.error(`[MCP] Tool execution failed:`, error);
                                    toolResults.push({
                                        tool_call_id: toolCall.id,
                                        role: 'tool',
                                        name: toolCall.function?.name || toolCall.name,
                                        toolName: toolCall.function?.name || toolCall.name,
                                        content: `Error: ${error instanceof Error ? error.message : 'Unknown error'}`,
                                        isError: true
                                    });
                                }
                            }

                            // Store tool results in the message state for display
                            const lastMsgIndex = updatedConversation.messages.length - 1;
                            if (lastMsgIndex >= 0) {
                                updatedConversation.messages[lastMsgIndex].data = {
                                    ...updatedConversation.messages[lastMsgIndex].data,
                                    state: {
                                        ...updatedConversation.messages[lastMsgIndex].data?.state,
                                        mcpToolResults: toolResults
                                    }
                                };
                            }

                            // Continue the conversation with tool results
                            // Build messages with assistant tool_calls and tool results
                            console.log("[MCP] Continuing conversation with tool results...");

                            // Store MCP tool results in message data for rendering
                            const mcpToolResultsForDisplay = toolResults.map(tr => ({
                                toolName: tr.toolName || tr.name || 'unknown',
                                serverName: tr.serverName,
                                content: tr.rawResult?.content || [{ type: 'text', text: tr.content }],
                                isError: tr.isError
                            }));

                            // Create assistant message with tool_calls
                            const assistantToolCallMessage = newMessage({
                                role: 'assistant',
                                content: text, // Include any text the assistant wrote
                                tool_calls: currentState.mcpToolCalls.map((tc: any) => ({
                                    id: tc.id,
                                    type: 'function',
                                    function: tc.function
                                })),
                                data: {
                                    mcpToolResults: mcpToolResultsForDisplay
                                }
                            });

                            // Create tool result messages
                            const toolResultMessages = toolResults.map(tr => newMessage({
                                role: 'tool',
                                tool_call_id: tr.tool_call_id,
                                content: tr.content
                            }));

                            // Update conversation with assistant message (with tool_calls) and tool results
                            const messagesWithToolResults = [
                                ...updatedConversation.messages.slice(0, -1), // Remove the current incomplete assistant message
                                assistantToolCallMessage,
                                ...toolResultMessages
                            ];

                            updatedConversation = {
                                ...updatedConversation,
                                messages: messagesWithToolResults
                            };

                            homeDispatch({
                                field: 'selectedConversation',
                                value: updatedConversation,
                            });

                            // Make a direct API call to continue the conversation with tool results
                            // Don't use handleSend recursively - it adds unnecessary user messages
                            console.log("[MCP] Sending continuation request with tool results...");

                            // Build continuation chatBody with tool results already in messages
                            const continuationChatBody: ChatBody = {
                                model: updatedConversation.model,
                                messages: messagesWithToolResults, // Messages already include tool_calls and tool results
                                prompt: rootPrompt || updatedConversation.prompt || "",
                                temperature: updatedConversation.temperature || DEFAULT_TEMPERATURE,
                                maxTokens: updatedConversation.maxTokens || (Math.round(updatedConversation.model.outputTokenLimit / 2)),
                                conversationId,
                                // Use the same tools from the original request (already includes MCP tools)
                                tools: chatBody.tools,
                                // Repeat the selected assistant/group and data sources, otherwise the
                                // backend treats this as a default-assistant chat and drops the
                                // assistant's instructions after the first tool call.
                                ...getContinuationCarryOver(chatBody),
                                mcpEnabled: true,
                                skipRag: true,
                                skipCodeInterpreter: true
                            };


                            // Reset state for continuation
                            currentState = {};
                            text = '';

                            // Make direct API call for continuation
                            const continuationController = new AbortController();
                            const continuationMetaHandler: MetaHandler = {
                                status: (meta: any) => {
                                    if (meta.id === "reasoning") reasoningText += meta.message;
                                    homeDispatch({ type: "append", field: "status", value: newStatus(meta) })
                                },
                                mode: (modeName: string) => {
                                    outOfOrder = (modeName === "out_of_order");
                                },
                                state: (state: any) => {
                                    currentState = deepMerge(currentState, state);
                                    const notice = state?.modelRateLimit;
                                    if (notice?.reachedLimit === true && !currentState.modelRateLimitToastShown) {
                                        toast.error(notice.message || "You have reached the rate limit for this model. Please use another model.", { duration: 8000 });
                                        currentState = { ...currentState, modelRateLimitToastShown: true };
                                    }
                                },
                                shouldAbort: () => {
                                    if (shouldAbort()) {
                                        continuationController.abort();
                                        return true;
                                    }
                                    return false;
                                }
                            };

                            try {
                                const continuationResponse = await sendChatRequest(
                                    continuationChatBody,
                                    continuationController.signal,
                                    continuationMetaHandler
                                );

                                if (!continuationResponse || !continuationResponse.ok) {
                                    console.error("[MCP] Continuation request failed:", continuationResponse?.statusText);
                                    cleanupHomeState();
                                    resolve(text);
                                    return;
                                }

                                const continuationData = continuationResponse.body;
                                if (!continuationData) {
                                    cleanupHomeState();
                                    resolve(text);
                                    return;
                                }

                                const continuationReader = continuationData.getReader();
                                let continuationDone = false;
                                let continuationText = '';

                                // Add new assistant message for continuation response
                                const continuationMessages: Message[] = [
                                    ...messagesWithToolResults,
                                    newMessage({
                                        role: 'assistant',
                                        content: "",
                                        data: { state: currentState }
                                    }),
                                ];
                                updatedConversation = {
                                    ...updatedConversation,
                                    messages: continuationMessages,
                                };
                                homeDispatch({
                                    field: 'selectedConversation',
                                    value: updatedConversation,
                                });

                                while (!continuationDone) {
                                    if (shouldAbort()) {
                                        continuationController.abort();
                                        break;
                                    }
                                    const { value, done: doneReading } = await continuationReader.read();
                                    continuationDone = doneReading;
                                    const chunkValue = decoder.decode(value);
                                    continuationText += chunkValue;

                                    // Update the last message with streamed content
                                    const streamedMessages: Message[] =
                                        updatedConversation.messages.map((message, index) => {
                                            if (index === updatedConversation.messages.length - 1) {
                                                return {
                                                    ...message,
                                                    content: continuationText,
                                                    data: { ...(message.data || {}), state: currentState }
                                                };
                                            }
                                            return message;
                                        });
                                    updatedConversation = {
                                        ...updatedConversation,
                                        messages: streamedMessages,
                                    };
                                    streamUpdates.push(updatedConversation);
                                }
                                streamUpdates.flush();

                                // Loop to handle multiple rounds of MCP tool calls
                                // This allows unlimited tool call chains (e.g., install → create → execute → ...)
                                const MAX_TOOL_ITERATIONS = 10; // Safety limit
                                let toolIteration = 0;
                                let currentChatBody = continuationChatBody;
                                let currentMessages = updatedConversation.messages;

                                while (currentState.mcpToolCalls && currentState.mcpToolCalls.length > 0 && toolIteration < MAX_TOOL_ITERATIONS) {
                                    toolIteration++;
                                    console.log(`[MCP] Tool iteration ${toolIteration}: ${currentState.mcpToolCalls.length} tool calls detected`);

                                    // Clear status from previous iteration to prevent stacking
                                    homeDispatch({ field: 'status', value: [] });

                                    // Execute the tool calls
                                    const newToolResults: any[] = [];
                                    for (const toolCall of currentState.mcpToolCalls) {
                                        try {
                                            homeDispatch({
                                                type: "append",
                                                field: "status",
                                                value: newStatus({
                                                    id: `mcp_tool_${toolCall.id}`,
                                                    summary: `Executing MCP Tool`,
                                                    message: `Running ${toolCall.function?.name || toolCall.name}...`,
                                                    icon: "plug",
                                                    inProgress: true,
                                                    animated: true
                                                })
                                            });

                                            const iterToolName = toolCall.function?.name || toolCall.name;
                                            let iterParsedArgs: Record<string, unknown>;
                                            if (toolCall.function?.arguments) {
                                                if (typeof toolCall.function.arguments === 'string') {
                                                    try {
                                                        iterParsedArgs = JSON.parse(toolCall.function.arguments);
                                                    } catch (parseError) {
                                                        throw new Error(
                                                            `Failed to parse JSON arguments for tool "${iterToolName}": ` +
                                                            `${parseError instanceof Error ? parseError.message : String(parseError)}`
                                                        );
                                                    }
                                                } else {
                                                    iterParsedArgs = toolCall.function.arguments;
                                                }
                                            } else {
                                                iterParsedArgs = toolCall.arguments || {};
                                            }
                                            const { result, toolInfo } = await handleMCPToolCall(
                                                iterToolName,
                                                iterParsedArgs
                                            );

                                            newToolResults.push({
                                                tool_call_id: toolCall.id,
                                                role: 'tool',
                                                content: result.content,
                                                isError: result.isError,
                                                serverName: toolInfo.serverName,
                                                toolName: toolInfo.toolName,
                                                // Store full rawResult for rendering images and rich content
                                                rawResult: result.rawResult
                                            });

                                            console.log(`[MCP] Tool ${toolInfo.toolName} executed:`, result);
                                        } catch (error) {
                                            console.error(`[MCP] Tool execution failed:`, error);
                                            newToolResults.push({
                                                tool_call_id: toolCall.id,
                                                role: 'tool',
                                                toolName: toolCall.function?.name || toolCall.name,
                                                content: `Error: ${error instanceof Error ? error.message : 'Unknown error'}`,
                                                isError: true
                                            });
                                        }
                                    }

                                    // Build next continuation with new tool results
                                    // Store MCP tool results in message data for rendering
                                    const mcpToolResults = newToolResults.map(tr => ({
                                        toolName: tr.toolName || 'unknown',
                                        serverName: tr.serverName,
                                        content: tr.rawResult?.content || [{ type: 'text', text: tr.content }],
                                        isError: tr.isError
                                    }));

                                    const nextAssistantMessage = newMessage({
                                        role: 'assistant',
                                        content: continuationText,
                                        tool_calls: currentState.mcpToolCalls.map((tc: any) => ({
                                            id: tc.id,
                                            type: 'function',
                                            function: tc.function
                                        })),
                                        data: {
                                            mcpToolResults: mcpToolResults
                                        }
                                    });

                                    const nextToolMessages = newToolResults.map(tr => newMessage({
                                        role: 'tool',
                                        tool_call_id: tr.tool_call_id,
                                        content: tr.content
                                    }));

                                    const nextMessages = [
                                        ...currentMessages.slice(0, -1),
                                        nextAssistantMessage,
                                        ...nextToolMessages
                                    ];

                                    // Update conversation
                                    updatedConversation = {
                                        ...updatedConversation,
                                        messages: nextMessages
                                    };

                                    homeDispatch({
                                        field: 'selectedConversation',
                                        value: updatedConversation,
                                    });

                                    // Reset state for next iteration
                                    currentState = {};

                                    // Make another continuation request
                                    const nextChatBody: ChatBody = {
                                        ...currentChatBody,
                                        messages: nextMessages
                                    };

                                    console.log(`[MCP] Sending continuation request ${toolIteration + 1}...`);

                                    const nextResponse = await sendChatRequest(
                                        nextChatBody,
                                        continuationController.signal,
                                        continuationMetaHandler
                                    );

                                    if (!nextResponse || !nextResponse.ok || !nextResponse.body) {
                                        console.error("[MCP] Continuation request failed");
                                        break;
                                    }

                                    const nextReader = nextResponse.body.getReader();
                                    let nextDone = false;
                                    let nextText = '';

                                    // Add assistant message for next response
                                    const nextContinuationMessages: Message[] = [
                                        ...nextMessages,
                                        newMessage({
                                            role: 'assistant',
                                            content: "",
                                            data: { state: {} }
                                        }),
                                    ];
                                    updatedConversation = {
                                        ...updatedConversation,
                                        messages: nextContinuationMessages,
                                    };
                                    currentMessages = nextContinuationMessages;
                                    homeDispatch({
                                        field: 'selectedConversation',
                                        value: updatedConversation,
                                    });

                                    while (!nextDone) {
                                        if (shouldAbort()) {
                                            continuationController.abort();
                                            break;
                                        }
                                        const { value, done: doneReading } = await nextReader.read();
                                        nextDone = doneReading;
                                        const chunkValue = decoder.decode(value);
                                        nextText += chunkValue;

                                        const streamedMsgs: Message[] =
                                            updatedConversation.messages.map((msg, idx) => {
                                                if (idx === updatedConversation.messages.length - 1) {
                                                    return { ...msg, content: nextText, data: { ...(msg.data || {}), state: currentState } };
                                                }
                                                return msg;
                                            });
                                        updatedConversation = { ...updatedConversation, messages: streamedMsgs };
                                        currentMessages = streamedMsgs;
                                        streamUpdates.push(updatedConversation);
                                    }
                                    streamUpdates.flush();

                                    continuationText = nextText;
                                    // Loop will continue if currentState.mcpToolCalls was populated by continuationMetaHandler
                                }

                                if (toolIteration >= MAX_TOOL_ITERATIONS) {
                                    console.warn("[MCP] Maximum tool iterations reached");
                                    toast.error(
                                        'Tool execution was limited to prevent excessive iterations. Some tool operations may not have completed.',
                                        { duration: 5000 }
                                    );
                                }

                                // Save conversation
                                if (selectedConversation.isLocal) {
                                    const updatedConversations: Conversation[] = upsertConversationEntry(conversationsRef.current, conversationWithCompressedMessages(updatedConversation));
                                    homeDispatch({ field: 'conversations', value: updatedConversations });
                                    saveConversations(updatedConversations);
                                } else {
                                    uploadConversation(updatedConversation, foldersRef.current);
                                    {
                                        const remoteEntry = remoteForConversationHistory(updatedConversation);
                                        const updatedConversations: Conversation[] = upsertConversationEntry(conversationsRef.current, remoteEntry);
                                        homeDispatch({ field: 'conversations', value: updatedConversations });
                                        saveConversations(updatedConversations);
                                        saveContextCache({ conversationId: updatedConversation.id, conversationName: updatedConversation.name, messages: messagesToCached(updatedConversation.messages ?? []), fetchedAt: Date.now() });
                                    }
                                }

                                cleanupHomeState();
                                resolve(continuationText);
                            } catch (error) {
                                if (controller.signal.aborted) {
                                    streamUpdates.dispose();
                                } else {
                                    streamUpdates.flush();
                                }
                                console.error("[MCP] Continuation request failed:", error);
                                cleanupHomeState();
                                resolve(text);
                            }
                            return;
                        }

                        // Persist the AgentCore record ID returned by the backend via state.
                        // The backend emits it nested under the codeInterpreter state key:
                        // state.codeInterpreter.codeInterpreterRecordId
                        if (currentState?.codeInterpreter?.codeInterpreterRecordId) {
                            updatedConversation = {
                                ...updatedConversation,
                                codeInterpreterRecordId: currentState.codeInterpreter.codeInterpreterRecordId
                            };
                        }

                        // Populate codeInterpreterMessageData on the final assistant message so
                        // the backend can see previous file outputs in subsequent turns.
                        // The backend schema requires files nested under a "values" object:
                        // { type: "image/png", values: { file_key, presigned_url, file_size, ... } }
                        // The stream already delivers files in this shape via currentState.codeInterpreter.content.
                        const ciFiles: any[] = currentState?.codeInterpreter?.content ?? [];
                        if (ciFiles.length > 0) {
                            const recordId = updatedConversation.codeInterpreterRecordId
                                          ?? chatBody.codeInterpreterRecordId;
                            const codeInterpreterMessageData = {
                                codeInterpreterRecordId: recordId,
                                role: 'assistant',
                                textContent: text,
                                // Preserve the values wrapper — the backend schema requires it.
                                content: ciFiles.map((file: any) => ({
                                    type: file.type,
                                    values: {
                                        file_key: file.values?.file_key,
                                        presigned_url: file.values?.presigned_url,
                                        file_key_low_res: file.values?.file_key_low_res,
                                        presigned_url_low_res: file.values?.presigned_url_low_res,
                                        file_size: file.values?.file_size ?? 0,
                                    },
                                })),
                            };
                            // Attach to the last message in the conversation (the assistant reply).
                            const msgs = updatedConversation.messages;
                            const lastMsg = msgs[msgs.length - 1];
                            updatedConversation = {
                                ...updatedConversation,
                                messages: [
                                    ...msgs.slice(0, -1),
                                    { ...lastMsg, codeInterpreterMessageData },
                                ],
                            };
                        }

                        //console.log("Dispatching post procs: " + postProcessingCallbacks.length);
                        postProcessingCallbacks.forEach(callback => callback({
                            chatBody: chatBody,
                            response: text
                        }));

                        const hook = getHook(selectedConversation.tags || []);
                        if (hook) {

                            const result = hook.exec({}, selectedConversation, text);

                            let updatedText = (result && result.updatedContent) ? result.updatedContent : text;

                            const updatedMessages: Message[] =
                                updatedConversation.messages.map((message, index) => {
                                    if (index === updatedConversation.messages.length - 1) {
                                        const disclaimer = message.data.state.currentAssistantDisclaimer;
                                        let astMsg = updatedText;
                                        if (disclaimer) astMsg += "\n\n" + disclaimer;
                                        if (reasoningText) message.data.state.reasoning = lzwCompress(reasoningText);

                                        return {
                                            ...message,
                                            content: astMsg,
                                        };
                                    }
                                    return message;
                                });
                            updatedConversation = {
                                ...updatedConversation,
                                messages: updatedMessages,
                            };
                            homeDispatch({
                                field: 'selectedConversation',
                                value: updatedConversation,
                            });
                        }

                        // Auto-remove denied/invalid data sources from message history so the
                        // context manager badge and ConversationContextManager reflect reality.
                        const removedDs = currentState?.removedDataSources;
                        if (removedDs && Array.isArray(removedDs.deniedAccess) && removedDs.deniedAccess.length > 0) {
                            // Backend now sends originalId (the exact per-user S3 key the frontend stored).
                            // Collect all denied originalIds directly; fall back to name-matching if missing.
                            const deniedOriginalIds = new Set<string>();
                            const deniedNames = new Set<string>();
                            removedDs.deniedAccess.forEach((d: any) => {
                                if (d?.originalId) deniedOriginalIds.add(d.originalId);
                                else if (d?.name) deniedNames.add(d.name);
                            });

                            // Resolve any name-based fallbacks by scanning message dataSources
                            const idsToRemove = new Set<string>(deniedOriginalIds);
                            if (deniedNames.size > 0) {
                                updatedConversation.messages.forEach((msg: any) => {
                                    msg.data?.dataSources?.forEach((ds: any) => {
                                        if (ds.name && deniedNames.has(ds.name)) idsToRemove.add(ds.id);
                                    });
                                });
                            }

                            if (idsToRemove.size > 0) {
                                const existing = new Set(updatedConversation.removedDocumentIds || []);
                                idsToRemove.forEach(id => existing.add(id));

                                const cleanedMessages = updatedConversation.messages.map((msg: any) => {
                                    if (!msg.data?.dataSources?.length) return msg;
                                    const filtered = msg.data.dataSources.filter((ds: any) => !idsToRemove.has(ds.id));
                                    if (filtered.length === msg.data.dataSources.length) return msg;
                                    return { ...msg, data: { ...msg.data, dataSources: filtered } };
                                });

                                updatedConversation = {
                                    ...updatedConversation,
                                    messages: cleanedMessages,
                                    removedDocumentIds: Array.from(existing)
                                };
                                homeDispatch({ field: 'selectedConversation', value: updatedConversation });
                            }
                        }

                        if (selectedConversation.isLocal) {
                            const updatedConversations: Conversation[] = upsertConversationEntry(conversationsRef.current, conversationWithCompressedMessages(updatedConversation));
                            homeDispatch({ field: 'conversations', value: updatedConversations });
                            saveConversations(updatedConversations);
                        } else {
                            uploadConversation(updatedConversation, foldersRef.current);
                            {
                                const remoteEntry = remoteForConversationHistory(updatedConversation);
                                const updatedConversations: Conversation[] = upsertConversationEntry(conversationsRef.current, remoteEntry);
                                homeDispatch({ field: 'conversations', value: updatedConversations });
                                saveConversations(updatedConversations);
                                saveContextCache({ conversationId: updatedConversation.id, conversationName: updatedConversation.name, messages: messagesToCached(updatedConversation.messages ?? []), fetchedAt: Date.now() });
                            }
                        }

                        if (!isWaitingForAgentResponse(updatedConversation)) homeDispatch({ field: 'messageIsStreaming', value: false });

                        // Run memory extraction after main response is processed
                        if (isMemoryOn && memoryExtractionEnabled) {
                            // This runs completely independently and doesn't affect the main response flow
                            (async () => {
                                try {
                                    // get the last user message
                                    const userInput = updatedConversation.messages[updatedConversation.messages.length - 2]?.content || '';

                                    // console.log("User input: ", userInput);

                                    // Reuse this turn's read; only go back to the backend if it failed.
                                    const memoriesResponse = (memoryReadPromise
                                        ? await memoryReadPromise.catch(() => null)
                                        : null) ?? await doReadMemoryOp({});
                                    let existingMemories: Memory[] = [];

                                    try {
                                        const allMemories = JSON.parse(memoriesResponse.body).memories || [];
                                        existingMemories = getRelevantMemories(allMemories);
                                    } catch (error) {
                                        console.error("Error fetching existing memories for fact extraction:", error);
                                    }

                                    // Build and send fact extraction prompt
                                    const extractFactsPrompt = buildExtractFactsPrompt(userInput, existingMemories);

                                    // console.log("Extract facts prompt: ", extractFactsPrompt);

                                    const extractFactsResult = await promptForData(
                                        chatEndpoint || '',
                                        [], // Send empty array instead of conversation messages
                                        getDefaultModel(DefaultModels.CHEAPEST),
                                        extractFactsPrompt,
                                        defaultAccount,
                                        statsService
                                    );

                                    console.log("Extract facts result: ", extractFactsResult);

                                    if (!extractFactsResult) {
                                        console.warn('Fact extraction returned null response');
                                        return;
                                    }

                                    // Parse the response to extract facts
                                    const facts: ExtractedFact[] = [];
                                    const factBlocks = extractFactsResult.split('\n\n');

                                    for (const block of factBlocks) {
                                        if (!block.trim()) continue;

                                        const contentMatch = block.match(/FACT: (.*?)(?:\n|$)/);
                                        const taxonomyMatch = block.match(/TAXONOMY: (.*?)(?:\n|$)/);
                                        const reasoningMatch = block.match(/REASONING: ([\s\S]*?)(?:\n\n|$)/);

                                        if (contentMatch && taxonomyMatch) {
                                            facts.push({
                                                content: contentMatch[1].trim(),
                                                taxonomy_path: taxonomyMatch[1].trim(),
                                                reasoning: reasoningMatch ? reasoningMatch[1].trim() : "",
                                                conversation_id: conversationId || updatedConversation.id
                                            });
                                        }
                                    }

                                    // Filter out duplicates
                                    const existingContents = new Set(
                                        existingMemories.map((memory: Memory) => memory.content.toLowerCase().trim())
                                    );
                                    const uniqueFacts = facts.filter(fact =>
                                        !existingContents.has(fact.content.toLowerCase().trim())
                                    );

                                    // Update state with new facts
                                    homeDispatch({
                                        field: 'extractedFacts',
                                        value: [...(extractedFacts || []), ...uniqueFacts].filter(
                                            (fact, index, self) =>
                                                self.findIndex(f => f.content === fact.content) === index
                                        )
                                    });
                                } catch (error) {
                                    console.warn('Fact extraction process failed:', error);
                                }
                            })();
                        }

                        resolve(text);

                    } catch (error: any) {
                        cleanupHomeState();
                        return;
                        //reject(error);
                        // Handle any other errors, as required.
                    } finally {
                        window.removeEventListener('killChatRequest', handleStopGenerationEvent);
                    }

                    if (!isWaitingForAgentResponse(updatedConversation)) {
                        //Reset the status display
                        homeDispatch({
                            field: 'status',
                            value: [],
                        });
                    }

                }
            });
        },
        [
            conversationsRef.current,
            selectedConversation,
            featureFlags,
            stableFeatureFlags,
        ],
    );

    return {
        handleSend
    };
}
