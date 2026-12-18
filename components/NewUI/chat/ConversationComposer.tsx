/**
 * ConversationComposer — spec §7 docked composer for the conversation view.
 *
 * Sits at the bottom of ConversationViewShell as an overlay on top of Chat's
 * hidden ChatInput. User interactions here wire into Chat's hidden textarea and
 * send button via DOM bridge (same mechanism as the NewHome pending-message
 * bridge). All actual send/upload/plugin logic stays in ChatInput — we're
 * purely a visual layer.
 *
 * Spec §7 geometry:
 *   width:      --dock-w  = column-w + 48px  (inner text aligns with messages)
 *   min-height: 128px
 *   background: --bg-raised
 *   border:     1px --border-subtle
 *   radius:     14px
 *   padding:    16px 24px 12px
 *   bands:      textarea (auto-grows) | toolbar (36px fixed)
 *
 * Toolbar left:   ⊕ AttachMenu  [active chips]
 * Toolbar right:  ModelPicker  mic  send/voice slot
 *
 * Attachments must finish uploading and document processing before a prompt can
 * be sent. If any attachment is still pending, Send keeps the prompt intact and
 * opens a reusable notice dialog instead of starting a deferred send.
 *
 * Two paths:
 *   PATH A:   all docs are ready → call useSendService directly
 *   PATH B:   text only → inject into ChatInput + click #sendMessage
 *
 * Failure handling:
 *   A 90-second stall timeout marks stuck uploads as status:'failed'.
 *   AttachmentCard shows a Retry button (via onRetry prop) on failed cards.
 *   Retry removes the failed card and re-uploads it via addFileToRail.
 */
import { IconArrowUp, IconPlayerStop } from '@tabler/icons-react';
import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import toast from 'react-hot-toast';

import { type ChatRequest, useSendService, blockIfOtherChatGenerating } from '@/hooks/useChatSendService';

import { setAssistant as setAssistantInMsg } from '@/utils/app/assistants';
import { COMMON_DISALLOWED_FILE_EXTENSIONS } from '@/utils/app/const';
import { getActivePlugins } from '@/utils/app/plugin';
import { getSettings } from '@/utils/app/settings';
import {
  getFileExtension,
  normalizePastedFile,
  processDragDropFiles,
  validateFile,
} from '@/utils/fileHandler';

import { DEFAULT_ASSISTANT } from '@/types/assistant';
import type { AttachedDocument } from '@/types/attacheddocument';
import { MessageType, newMessage } from '@/types/chat';
import { Plugin } from '@/types/plugin';

import HomeContext from '@/components/Home/home.context';

// For the direct-send path (pasted images with S3 keys)
import { handleFile } from '@/components/Chat/AttachFile';
import {
  AttachMenu,
  AttachMenuChips,
  type SelectedAction,
} from '@/components/NewUI/shared/AttachMenu';
import { AttachmentPreview } from '@/components/NewUI/shared/AttachmentPreview';
import { AttachmentRail, attachmentRailHeight } from '@/components/NewUI/shared/AttachmentRail';
import {
  COMPOSER_INSET,
  COMPOSER_INSET_BOTTOM,
  EDITOR_LINE_PX,
  composerCardMinHeight,
} from '@/components/NewUI/shared/composerLayout';
import { useStableFeatureFlags } from '@/components/NewUI/shared/useStableFeatureFlags';
import { useChatActionSendGate } from '@/components/NewUI/shared/useChatActionSendGate';
import {
  type EffortLevel,
  ModelPicker,
} from '@/components/NewUI/shared/ModelPicker';
import NoticeDialog from '@/components/NewUI/shared/NoticeDialog';
import {
  RichComposer,
  type RichComposerHandle,
} from '@/components/NewUI/shared/RichComposer';
import { useComposerDraft } from '@/components/NewUI/shared/useComposerDraft';
import {
  PASTE_AS_FILE_THRESHOLD,
  UIAttachment,
  buildPastedTextMessage,
  createPasteAttachment,
  createUIAttachmentFromDoc,
} from '@/components/NewUI/shared/attachmentTypes';
import {
  CONVERSATION_CONNECTOR_ACTIONS_KEY,
  getConfiguredToolsForActions,
  getConversationConnectorActions,
  withConversationConnectorActions,
} from '@/components/NewUI/shared/conversationConnectorActions';
import { useSavedChatContext } from '@/components/NewUI/shared/useSavedChatContext';
import { getConversationChatTools, toggleManualChatTool, withConversationChatTools, type ManualChatTool } from '@/components/NewUI/shared/conversationChatTools';
import {
  getAssistantConfiguredTools,
  mergeConfiguredTools,
} from '@/components/NewUI/shared/assistantConfiguredTools';
import {
  getConversationSkillSelection,
  skillSelectionOptions,
  withConversationSkillSelection,
} from '@/components/NewUI/shared/conversationSkillSelection';
import {
  type ConversationWorkflow,
  getConversationWorkflow,
  withConversationWorkflow,
  workflowMessageData,
} from '@/components/NewUI/shared/conversationWorkflow';
import {
  type LibraryFileSelection,
  createLibraryUIAttachment,
  hydrateLibraryAttachmentPreview,
  libraryFileToAttachedDocument,
} from '@/components/NewUI/shared/libraryAttachment';
import { useConversationAssistant } from '@/components/NewUI/shared/useConversationAssistant';
import { markUserInteraction } from '@/components/NewUI/shared/lastViewedChat';
import { getUserDefaultEffort } from '@/components/NewUI/shared/userDefaultEffort';
import { useOutputTokenBudget } from '@/components/NewUI/shared/useOutputTokenBudget';
import { useTrack } from '@/components/NewUI/shared/UiAnalytics';

import {
  canonicalDataSourceKey,
  extractPriorDataSources,
} from './conversationDataSources';

/** Inject value into a React-controlled textarea via native setter. */
function setNativeValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value',
  )?.set;
  if (setter) {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

/**
 * How long an upload + backend processing may take before we mark it failed.
 * Must exceed handleFile's own metadata poll window (120s) so a slow but valid
 * document is not failed while the backend is still processing it.
 */
const UPLOAD_STALL_TIMEOUT_MS = 150_000;

/** Height of ConversationHeader (HEADER_H in ConversationViewShell) — the dock must not cover it. */
const COMPOSER_HEADER_H = 52;

export interface ConversationComposerProps {
  /**
   * Filled in by the composer with a "take these files" callback, so the chat
   * pane's drop zone (ConversationViewShell) can hand off dropped files without
   * the shell needing to know anything about the upload pipeline.
   */
  attachFilesRef?: React.MutableRefObject<((files: File[]) => void) | null>;
  /** Intake used by the New UI selection Reply action. */
  selectionReplyRef?: React.MutableRefObject<
    ((text: string, sourceMessageId?: string) => void) | null
  >;
}

export const ConversationComposer: React.FC<ConversationComposerProps> = ({
  attachFilesRef,
  selectionReplyRef,
}) => {
  const {
    state: {
      selectedConversation,
      availableModels,
      defaultModelId,
      chatEndpoint,
      messageIsStreaming,
      statsService,
    },
    handleUpdateConversation,
    handleUpdateSelectedConversation,
  } = useContext(HomeContext);
  // Cached-fallback flags: raw `state.featureFlags` is `{}` until /feature_flags lands (or
  // forever if it fails), which silently skipped uploads for files the ⊕ menu let users attach.
  const featureFlags = useStableFeatureFlags();
  const track = useTrack();

  // ── Direct-send service (for pasted images with S3 keys) ─────────────────
  const { handleSend: sendViaService } = useSendService();
  const sendViaServiceRef = useRef(sendViaService);
  useEffect(() => {
    sendViaServiceRef.current = sendViaService;
  }, [sendViaService]);

  // ── Local state ────────────────────────────────────────────────────────────
  /** Tracks AttachedDocument objects for pasted images (mirroring NewHome). */
  const [attachedDocs, setAttachedDocs] = useState<AttachedDocument[]>([]);
  /** True when the RichComposer has non-empty content (drives send-button visibility). */
  const [richHasContent, setRichHasContent] = useState(false);
  const [showAttachmentProcessingNotice, setShowAttachmentProcessingNotice] =
    useState(false);
  const richComposerRef = useRef<RichComposerHandle>(null);
  /** The composer's own file picker — see the AttachMenu onAddFiles comment. */
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Unsent text, kept per conversation so it survives switching chats and refresh.
  const composerDraft = useComposerDraft(richComposerRef, selectedConversation?.id);
  const composerRef = useRef<{ focus: () => void }>({
    focus: () => richComposerRef.current?.focus(),
  });

  // Model/effort — mirror what the conversation is currently using
  const [selectedModelId, setSelectedModelId] = useState<string | undefined>(
    selectedConversation?.model?.id ?? defaultModelId ?? undefined,
  );
  // Effort lives on the conversation as `data.reasoningLevel` — that is the only
  // field useChatSendService reads (:629-644) — so seed from there rather than
  // defaulting to 'medium', which made the picker misreport the effort chosen in
  // the prompt-template fill dialog.
  const [selectedEffort, setSelectedEffort] = useState<EffortLevel>(
    (selectedConversation?.data?.reasoningLevel as EffortLevel | undefined) ??
      getUserDefaultEffort() ??
      'medium',
  );

  // Keep selectedModelId in sync with conversation model changes
  useEffect(() => {
    const convModelId = selectedConversation?.model?.id;
    if (convModelId) setSelectedModelId(convModelId);
  }, [selectedConversation?.model?.id]);

  // Same for effort — the conversation is the source of truth
  useEffect(() => {
    const convEffort = selectedConversation?.data?.reasoningLevel as
      | EffortLevel
      | undefined;
    if (convEffort) setSelectedEffort(convEffort);
  }, [selectedConversation?.data?.reasoningLevel]);

  const selectedConversationRef = useRef(selectedConversation);
  selectedConversationRef.current = selectedConversation;
  const savedContext = useSavedChatContext(selectedConversation, (conversation) => {
    selectedConversationRef.current = conversation;
    handleUpdateSelectedConversation(conversation);
  });

  const selectedChatTools = getConversationChatTools(selectedConversation);
  const toggleChatTool = (tool: ManualChatTool) => {
    const conversation = selectedConversationRef.current;
    if (conversation) {
      const next = withConversationChatTools(conversation, toggleManualChatTool(getConversationChatTools(conversation), tool));
      selectedConversationRef.current = next;
      handleUpdateSelectedConversation(next);
    }
  };

  // Connector selection is stored on this conversation's data so it survives the
  // one-shot home→chat bridge and never leaks into another chat. NewHome writes the
  // destination conversation metadata before the bridge sends the first message.
  const [selectedActions, setSelectedActions] = useState<SelectedAction[]>(() =>
    getConversationConnectorActions(selectedConversation),
  );
  const [actionsDialog, setActionsDialog] = useState<'browse' | 'configure' | null>(null);
  useEffect(() => { setActionsDialog(null); }, [selectedConversation?.id]);
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>(
    () => getConversationSkillSelection(selectedConversation).skillIds,
  );
  const selectedSkillIdsRef = useRef(selectedSkillIds);
  selectedSkillIdsRef.current = selectedSkillIds;
  const updateSelectedSkillIds = useCallback(
    (skillIds: string[]) => {
      const next = getConversationSkillSelection(
        withConversationSkillSelection({}, skillIds),
      ).skillIds;
      selectedSkillIdsRef.current = next;
      setSelectedSkillIds(next);
      const conversation = selectedConversationRef.current;
      if (conversation)
        handleUpdateSelectedConversation(
          withConversationSkillSelection(conversation, next),
        );
    },
    [handleUpdateSelectedConversation],
  );
  // Workflow attached to this chat; same conversation-scoped storage as the skills.
  const [selectedWorkflow, setSelectedWorkflow] = useState<ConversationWorkflow | null>(
    () => getConversationWorkflow(selectedConversation),
  );
  const selectedWorkflowRef = useRef(selectedWorkflow);
  selectedWorkflowRef.current = selectedWorkflow;
  // A chat carries a workflow OR connector actions, never both. Attaching one detaches the other, and
  // both land in ONE conversation write: two back-to-back writes each start from the same stale
  // snapshot, so the second silently undoes the first.
  const applyToolSelection = useCallback(
    (actions: SelectedAction[], workflow: ConversationWorkflow | null) => {
      selectedActionsRef.current = actions;
      setSelectedActions(actions);
      selectedWorkflowRef.current = workflow;
      setSelectedWorkflow(workflow);
      const conversation = selectedConversationRef.current;
      if (conversation)
        handleUpdateSelectedConversation(
          withConversationWorkflow(withConversationConnectorActions(conversation, actions), workflow),
        );
    },
    [handleUpdateSelectedConversation],
  );
  const updateSelectedWorkflow = useCallback(
    (workflow: ConversationWorkflow | null) => {
      const replacesActions = !!workflow && selectedActionsRef.current.length > 0;
      applyToolSelection(replacesActions ? [] : selectedActionsRef.current, workflow);
    },
    [applyToolSelection],
  );
  useEffect(() => {
    const next = getConversationWorkflow(selectedConversationRef.current);
    selectedWorkflowRef.current = next;
    setSelectedWorkflow(next);
  }, [selectedConversation?.id, selectedConversation?.data?.nuiWorkflow]);
  const selectedActionsRef = useRef(selectedActions);
  selectedActionsRef.current = selectedActions;
  const updateSelectedActions = useCallback(
    (actions: SelectedAction[]) => {
      const replacesWorkflow = actions.length > 0 && !!selectedWorkflowRef.current;
      applyToolSelection(actions, replacesWorkflow ? null : selectedWorkflowRef.current);
    },
    [applyToolSelection],
  );

  // The shell is keyed by conversation id, but keep this explicit so a future
  // mounting change cannot leave the previous chat's actions visible or sendable.
  useEffect(() => {
    const actions = getConversationConnectorActions(
      selectedConversationRef.current,
    );
    selectedActionsRef.current = actions;
    setSelectedActions(actions);
  }, [selectedConversation?.id]);

  useEffect(() => {
    const next = getConversationSkillSelection(
      selectedConversationRef.current,
    ).skillIds;
    selectedSkillIdsRef.current = next;
    setSelectedSkillIds(next);
  }, [selectedConversation?.id, selectedConversation?.data?.nuiSkillIds]);

  // Home's first-send bridge updates conversation.data while this composer is
  // already mounted. Adopt that handoff before the shell clears its one-shot key.
  useEffect(() => {
    const actions = getConversationConnectorActions(
      selectedConversationRef.current,
    );
    selectedActionsRef.current = actions;
    setSelectedActions(actions);
  }, [selectedConversation?.data?.[CONVERSATION_CONNECTOR_ACTIONS_KEY]]);

  // ── Assistant attached to THIS conversation ───────────────────────────────
  // Resolved rather than read straight off `selectedAssistant`: home state's
  // assistant field is global and gets reset by handleNewConversation /
  // handleSelectConversation, so after the first send the chip used to vanish
  // and follow-ups were sent with no assistant. See useConversationAssistant.
  const {
    assistant: activeAssistant,
    assistantName: activeAssistantName,
    detach: detachAssistant,
  } = useConversationAssistant();

  // Output-token ceiling follows model + effective effort (incl. an assistant's
  // enforced thinking level), so high effort cannot starve the answer.
  useOutputTokenBudget(activeAssistant);

  // ── Enforced-model from assistant ─────────────────────────────────────────
  // When the active assistant declares `definition.data.model`, that model is
  // non-negotiable: override local state AND persist it onto the conversation so
  // useChatSendService actually sends with it — the default-model logic elsewhere
  // must not win over an explicit assistant-level enforcement.
  const enforcedModelId = activeAssistant?.definition?.data?.model as
    | string
    | undefined;

  useEffect(() => {
    if (!enforcedModelId) return;
    const enforced = availableModels[enforcedModelId];
    if (!enforced) return;

    setSelectedModelId(enforcedModelId);
    const conv = selectedConversationRef.current;
    if (conv && conv.model?.id !== enforcedModelId) {
      handleUpdateConversation(conv, { key: 'model', value: enforced });
    }
    // enforcedModelId is the only trigger — the ref keeps selectedConversation fresh
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enforcedModelId]);

  // ── Prior-message data sources ─────────────────────────────────────────────
  // Conversation history may be full, compressed, or an unhydrated cloud record.
  // An absent messages field is unknown, not an empty transcript; preserve the
  // last hydrated source list until the remote record is expanded.
  const priorDataSourceCacheRef = useRef<Record<string, AttachedDocument[]>>(
    {},
  );
  const priorDataSources = useMemo<AttachedDocument[]>(() => {
    const conversationId = selectedConversation?.id;
    if (!conversationId) return [];
    const extracted = extractPriorDataSources(selectedConversation);
    if (extracted.known) {
      priorDataSourceCacheRef.current[conversationId] = extracted.sources;
      return extracted.sources;
    }
    return priorDataSourceCacheRef.current[conversationId] ?? [];
  }, [selectedConversation]);

  // ── Helpers: update attachedDocs state from handleFile callbacks ──────────
  const addDocCallback = useCallback((doc: AttachedDocument) => {
    if (cancelledUploadsRef.current.has(doc.id)) return;
    setAttachedDocs((prev) => [...prev, doc]);
  }, []);
  const handleDocSetMetadata = useCallback(
    (doc: AttachedDocument, metadata: any) => {
      if (cancelledUploadsRef.current.has(doc.id)) return;
      setAttachedDocs((prev) =>
        prev.map((d) => (d.id === doc.id ? { ...d, metadata } : d)),
      );
    },
    [],
  );
  const handleDocSetAbortController = useCallback(
    (doc: AttachedDocument, abort: (() => void) | AbortController) => {
      const abortUpload = () => {
        if (typeof abort === 'function') abort();
        else abort.abort();
      };
      abortUploadsRef.current[doc.id] = abortUpload;
      if (cancelledUploadsRef.current.has(doc.id)) {
        abortUpload();
        delete abortUploadsRef.current[doc.id];
      }
    },
    [],
  );
  // ── Attachment rail state (declared here so handleSend can read uiAttachments) ──
  const [uiAttachments, setUIAttachments] = useState<UIAttachment[]>([]);
  const [previewId, setPreviewId] = useState<string | null>(null);
  // True while the text area is scrolled — shows the attachment row's divider.
  const [textScrolled, setTextScrolled] = useState(false);
  // Full (unsqueezed) height of the text area — sizes the card's squeeze floor.
  const [editorContentH, setEditorContentH] = useState(EDITOR_LINE_PX);
  const [previewOriginRect, setPreviewOriginRect] = useState<
    DOMRect | undefined
  >(undefined);
  // object-URL store for image thumbnails (revoke on remove)
  const thumbUrlsRef = useRef<Record<string, string>>({});

  /** Apply an update to one rail entry — the shape shared/libraryAttachment wants. */
  const patchUIAttachment = useCallback(
    (id: string, update: (attachment: UIAttachment) => UIAttachment) => {
      setUIAttachments((prev) =>
        prev.map((a) => (a.id === id ? update(a) : a)),
      );
    },
    [],
  );

  const rememberObjectUrl = useCallback((id: string, objectUrl: string) => {
    thumbUrlsRef.current[id] = objectUrl;
  }, []);

  /**
   * AttachMenu → "Add from library". These files are already in S3, so they get
   * an AttachedDocument that already carries a `key` and a rail card that is
   * `ready` on arrival — pushing them through addFileToRail would upload a
   * duplicate copy of something the user already owns.
   *
   * Duplicates are filtered against the render-time rail rather than inside the
   * state updater, which must stay pure (NEW_UI_GUIDE §15).
   */
  const attachLibraryFiles = useCallback(
    (files: LibraryFileSelection[]) => {
      const alreadyAttached = new Set([
        ...attachedDocs.map((d) => d.id),
        ...uiAttachments.map((a) => a.id),
      ]);
      const docs = files
        .map(libraryFileToAttachedDocument)
        .filter(
          (doc): doc is AttachedDocument =>
            !!doc && !alreadyAttached.has(doc.id),
        );
      if (!docs.length) return;

      setAttachedDocs((prev) => [...prev, ...docs]);
      setUIAttachments((prev) => [
        ...prev,
        ...docs.map(createLibraryUIAttachment),
      ]);
      docs.forEach((doc) => {
        void hydrateLibraryAttachmentPreview(doc, {
          patch: patchUIAttachment,
          onObjectUrl: rememberObjectUrl,
        });
      });
    },
    [attachedDocs, uiAttachments, patchUIAttachment, rememberObjectUrl],
  );

  // Library files handed over from the Library view ("Attach to new chat") are
  // already uploaded and only need hydrating into this conversation's rail; they
  // must not be uploaded again. Same intake as the ⊕ menu's library panel.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const pendingRaw = sessionStorage.getItem('amplify_pending_library_doc');
    if (!pendingRaw) return;

    let pendingDocument: AttachedDocument;
    try {
      pendingDocument = JSON.parse(pendingRaw) as AttachedDocument;
    } catch {
      sessionStorage.removeItem('amplify_pending_library_doc');
      return;
    }
    if (!pendingDocument?.id || !pendingDocument.key) return;

    sessionStorage.removeItem('amplify_pending_library_doc');
    const document = pendingDocument;
    setAttachedDocs([document]);
    setUIAttachments([createLibraryUIAttachment(document)]);

    // No `cancelled` guard on the patches — reactStrictMode double-invokes this
    // effect (effect → cleanup → effect), the second run finds the sessionStorage
    // key gone and returns, and a cancelled check would then discard the only
    // response and leave the card spinning forever (NEW_UI_GUIDE §16). The
    // cleanup exists solely for object-URL memory management.
    void hydrateLibraryAttachmentPreview(document, {
      patch: patchUIAttachment,
      onObjectUrl: rememberObjectUrl,
    });

    return () => {
      const objectUrl = thumbUrlsRef.current[document.id];
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        delete thumbUrlsRef.current[document.id];
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedConversation?.id]);

  // ── Stall-timeout tracking ─────────────────────────────────────────────────
  // Timer IDs keyed by doc id. Cleared on success; fires after UPLOAD_STALL_TIMEOUT_MS
  // to mark stuck uploads as 'failed' so the Retry button appears.
  const uploadTimeoutsRef = useRef<
    Record<string, ReturnType<typeof setTimeout>>
  >({});
  // Original File objects keyed by doc id — needed to re-upload on Retry.
  const originalFilesRef = useRef<Record<string, File>>({});
  // Abort callbacks are supplied by handleFile after its S3 upload starts.
  const abortUploadsRef = useRef<Record<string, () => void>>({});
  // A tombstone covers the race where removal happens before onSetAbortController.
  const cancelledUploadsRef = useRef<Set<string>>(new Set());
  const sentinelToDocRef = useRef<Record<string, string>>({});

  // ── handleDocSetKey ─────────────────────────────────────────────────────────
  // handleFile reports the S3 key as soon as the presigned URL is issued —
  // BEFORE the PUT finishes and before backend processing produces metadata.
  // So the key is recorded here, but the attachment is NOT ready yet; readiness
  // is signalled only by onUploadProgress(100) (see handleDocUploadProgress).
  const handleDocSetKey = useCallback((doc: AttachedDocument, key: string) => {
    if (cancelledUploadsRef.current.has(doc.id)) return;
    setAttachedDocs((prev) =>
      prev.map((d) => (d.id === doc.id ? { ...d, key } : d)),
    );
  }, []);

  // ── handleDocUploadProgress ─────────────────────────────────────────────────
  // < 100: upload/processing still in flight (handleFile caps these at 95).
  // = 100: S3 upload finished AND the metadata poll succeeded (or uploads are
  //        disabled) — the only completion signal handleFile emits. Marks the
  //        card ready and clears the stall timer.
  const handleDocUploadProgress = useCallback(
    (doc: AttachedDocument, progress: number) => {
      if (cancelledUploadsRef.current.has(doc.id)) return;

      if (progress < 100) {
        setUIAttachments((prev) =>
          prev.map((a) =>
            a.id === doc.id
              ? {
                  ...a,
                  status: 'uploading' as const,
                  stage: 'uploading' as const,
                  progress: Math.min(1, progress / 100),
                }
              : a,
          ),
        );
        return;
      }

      if (uploadTimeoutsRef.current[doc.id]) {
        clearTimeout(uploadTimeoutsRef.current[doc.id]);
        delete uploadTimeoutsRef.current[doc.id];
      }
      // handleFile mutates its document in place, so `doc` now carries the key
      // and the processed metadata.
      setAttachedDocs((prev) =>
        prev.map((d) =>
          d.id === doc.id
            ? {
                ...d,
                key: doc.key ?? d.key,
                metadata: doc.metadata ?? d.metadata,
              }
            : d,
        ),
      );
      setUIAttachments((prev) =>
        prev.map((a) =>
          a.id === doc.id ? { ...a, status: 'ready' as const, progress: 1 } : a,
        ),
      );
    },
    [],
  );

  // The PUT finished; the backend is processing the file. Still not sendable: only
  // onUploadProgress(100) marks a card ready.
  const handleDocUploadStage = useCallback(
    (doc: AttachedDocument, stage: 'processing') => {
      if (cancelledUploadsRef.current.has(doc.id)) return;
      setUIAttachments((prev) =>
        prev.map((a) =>
          a.id === doc.id && a.status === 'uploading'
            ? { ...a, stage, progress: undefined }
            : a,
        ),
      );
    },
    [],
  );

  // ── Send — bridge into Chat's hidden ChatInput ────────────────────────────
  //
  // Two paths:
  //   A) attachedDocs have ready S3 keys → call useSendService directly with docs
  //   B) no docs with keys → inject text + click #sendMessage (existing path)
  //
  const sendWithActions = useCallback((selectedActions: SelectedAction[]): boolean => {
    // Read text from the RichComposer before clearing
    const msgText = richComposerRef.current?.getValue() ?? '';
    const hasText = msgText.trim().length > 0;
    // Any kind of attachment can be mid-upload now that documents (not just
    // pasted images) land in the rail — filtering by kind here would let a
    // still-uploading PDF be silently dropped from the send.
    const notReadyAttachments = uiAttachments.filter(
      (a) => a.status !== 'ready',
    );
    // A key arrives before processing finishes, so "has a key" alone is not
    // "ready": exclude docs whose card is still uploading or has failed.
    const notReadyIds = new Set(
      uiAttachments.filter((a) => a.status !== 'ready').map((a) => a.id),
    );
    const docsWithKeys = attachedDocs.filter(
      (d) => !!d.key && !notReadyIds.has(d.id),
    );
    const pastedAttachmentsEarly = uiAttachments.filter(
      (a) => a.kind === 'paste',
    );
    const hasContentToSend =
      hasText || docsWithKeys.length > 0 || pastedAttachmentsEarly.length > 0;

    if (!hasContentToSend && notReadyAttachments.length === 0) return true;
    if (messageIsStreaming) return false;
    const contextBlock = savedContext.getBlockReason();
    if (contextBlock) {
      toast.error(contextBlock);
      return false;
    }
    // Another chat is still answering: keep the draft and ask the user to wait.
    if (blockIfOtherChatGenerating(selectedConversation?.id)) return false;
    if (notReadyAttachments.length > 0) {
      setShowAttachmentProcessingNotice(true);
      return false;
    }

    // ── Shared model + conversation prep ────────────────────────────────────
    //
    // Two writes, and the order matters: `handleUpdateConversation` rebuilds the
    // conversation from the base object it is HANDED (`{...completeConversation,
    // [key]: value}`), so passing the same stale `selectedConversation` to both
    // makes the second dispatch win with a copy that never saw the first — the
    // model write would be reverted by the data write. Thread the intermediate
    // object through instead.
    let convBase = selectedConversation;
    if (
      convBase &&
      selectedModelId &&
      availableModels[selectedModelId] &&
      convBase.model?.id !== selectedModelId
    ) {
      handleUpdateConversation(convBase, {
        key: 'model',
        value: availableModels[selectedModelId],
      });
      convBase = { ...convBase, model: availableModels[selectedModelId] };
    }

    const pastedAttachments = uiAttachments.filter((a) => a.kind === 'paste');
    track('Message Sent', {
      'Source': 'conversation',
      'Is New Conversation': false,
      'Model Id': selectedModelId || convBase?.model?.id || 'default',
      'Effort': selectedEffort,
      'Message Characters': msgText.length,
      'Attachment Count': docsWithKeys.length + pastedAttachments.length,
      'Has Pasted Text': pastedAttachments.length > 0,
      'Connector Action Count': selectedActions.length,
      'Skill Count': selectedSkillIdsRef.current.length,
      'Has Workflow': !!selectedWorkflowRef.current,
      'Has Assistant': !!activeAssistant,
    });
    const pastedMessage = buildPastedTextMessage(msgText, pastedAttachments);
    // Clear only after all attachments are ready and the send can proceed.
    richComposerRef.current?.clear();
    composerDraft.discard();
    setRichHasContent(false);

    // configuredTools = the assistant's own tools + the connector actions picked in
    // this chat. The backend never reads definition.tools, so an assistant's tools
    // only run if they ride on the message (ChatInput does the same on PATH B).
    const configuredTools = mergeConfiguredTools(
      getAssistantConfiguredTools(activeAssistant),
      selectedActions.length > 0
        ? getConfiguredToolsForActions(selectedActions)
        : undefined,
    );

    // Merge current-turn docs with prior-message dataSources (dedup by key) so
    // the model retains access to previously uploaded files on every follow-up.
    const currentKeySet = new Set(
      docsWithKeys
        .map((d) => d.key)
        .filter(Boolean)
        .map((key) => canonicalDataSourceKey(key as string)),
    );
    const mergedDocs = [
      ...docsWithKeys,
      ...priorDataSources.filter(
        (p) => p.key && !currentKeySet.has(canonicalDataSourceKey(p.key)),
      ),
    ];

    // ── PATH A: docs attached OR connector actions selected ───────────────────
    if (
      (mergedDocs.length > 0 ||
        pastedAttachments.length > 0 ||
        selectedActions.length > 0 ||
        savedContext.artifactChips.length > 0 ||
        savedContext.conversationEntries.length > 0 ||
        !!selectedWorkflowRef.current ||
        selectedSkillIdsRef.current.length > 0) &&
      selectedConversation
    ) {
      // Clear local doc + attachment state (priorDataSources live in conv messages, not UI state)
      const docsToSend = mergedDocs;
      setAttachedDocs([]);
      setUIAttachments([]);
      Object.values(thumbUrlsRef.current).forEach((u) =>
        URL.revokeObjectURL(u),
      );
      thumbUrlsRef.current = {};

      // Build the message
      let msg = newMessage({
        role: 'user',
        content: pastedMessage.content || msgText || ' ', // at least one space so the message is non-empty
        label: pastedMessage.label || undefined,
        type: MessageType.PROMPT,
        data: {
          ...pastedMessage.data,
          // The backend picks the workflow up from the last message's data.
          ...workflowMessageData(selectedWorkflowRef.current),
          ...(docsWithKeys.length > 0
            ? {
                dataSources: docsWithKeys.map((d) => ({
                  id: d.key!.includes('://') ? d.key! : `s3://${d.key!}`,
                  type: d.type,
                  name: d.name || '',
                  metadata: d.metadata || {},
                })),
              }
            : {}),
        },
        ...(configuredTools ? { configuredTools } : {}),
        ...(selectedSkillIdsRef.current.length > 0
          ? {
              data: {
                ...pastedMessage.data,
                ...workflowMessageData(selectedWorkflowRef.current),
                skills: selectedSkillIdsRef.current,
                skillSelectionMode: 'manual',
                ...(docsWithKeys.length > 0
                  ? {
                      dataSources: docsWithKeys.map((d) => ({
                        id: d.key!.includes('://') ? d.key! : `s3://${d.key!}`,
                        type: d.type,
                        name: d.name || '',
                        metadata: d.metadata || {},
                      })),
                    }
                  : {}),
              },
            }
          : {}),
      });
      msg = setAssistantInMsg(msg, activeAssistant ?? DEFAULT_ASSISTANT);

      let assistantOptions: Record<string, unknown> | undefined;
      if (activeAssistant) {
        assistantOptions = {
          assistantName: activeAssistant.definition?.name,
          assistantId: activeAssistant.definition?.assistantId,
          groupId: activeAssistant.definition?.groupId,
          groupType: selectedConversation.groupType,
          ...(activeAssistant.definition?.data?.amplifyHelper === true
            ? { amplifyHelper: true }
            : {}),
        };
      }

      const settings =
        typeof window !== 'undefined' ? getSettings(featureFlags) : null;
      const plugins = settings ? getActivePlugins(settings, featureFlags) : [];

      const request: ChatRequest = {
        message: msg,
        deleteCount: 0,
        documents: docsToSend,
        plugins,
        conversationId: selectedConversation.id,
        ...(assistantOptions || selectedSkillIdsRef.current.length > 0
          ? {
              options: {
                ...(assistantOptions ?? {}),
                ...(selectedSkillIdsRef.current.length > 0
                  ? {
                      skills: selectedSkillIdsRef.current,
                      skillSelectionMode: 'manual',
                    }
                  : {}),
              },
            }
          : {}),
      };

      sendViaServiceRef.current(
        request,
        () => false /* ConversationComposer has no stopRef */,
      );
      return true;
    }

    // ── PATH B: text-only — DOM bridge into ChatInput ────────────────────────
    const hiddenTextarea = document.getElementById(
      'messageChatInputText',
    ) as HTMLTextAreaElement | null;
    const hiddenSend = document.getElementById(
      'sendMessage',
    ) as HTMLButtonElement | null;
    if (!hiddenTextarea || !hiddenSend) return false;

    setTimeout(() => {
      setNativeValue(hiddenTextarea, msgText);
      setTimeout(() => {
        hiddenSend.click();
      }, 60);
    }, 30);
    return true;
  }, [
    attachedDocs,
    uiAttachments,
    messageIsStreaming,
    selectedConversation,
    activeAssistant,
    selectedModelId,
    availableModels,
    savedContext,
    featureFlags,
    handleUpdateConversation,
    priorDataSources,
    selectedEffort,
    track,
    composerDraft,
  ]);
  const handleSend = useChatActionSendGate(selectedActions, selectedConversation?.id, () => richComposerRef.current?.getValue(), sendWithActions);

  // ── Stop generation ───────────────────────────────────────────────────────
  const handleStop = () => {
    const stopBtn = document.getElementById(
      'stopGenerating',
    ) as HTMLButtonElement | null;
    stopBtn?.click();
  };

  // ── Model change ──────────────────────────────────────────────────────────
  const handleModelChange = (modelId: string) => {
    track('Model Changed', { 'Source': 'conversation', 'Model Id': modelId });
    setSelectedModelId(modelId);
    if (selectedConversation && availableModels[modelId]) {
      handleUpdateConversation(selectedConversation, {
        key: 'model',
        value: availableModels[modelId],
      });
    }
  };

  // ── Effort change ─────────────────────────────────────────────────────────
  // Must be persisted onto the conversation, exactly like the model: the picker's
  // local state is invisible to useChatSendService, which only reads
  // `selectedConversation.data?.reasoningLevel`. Without this write the effort
  // control is decorative and the backend applies its own default.
  const handleEffortChange = (effort: EffortLevel) => {
    track('Effort Changed', { 'Source': 'conversation', 'Effort': effort });
    setSelectedEffort(effort);
    if (selectedConversation) {
      handleUpdateConversation(selectedConversation, {
        key: 'data',
        value: { ...selectedConversation.data, reasoningLevel: effort },
      });
    }
  };

  // ── Attachment rail ────────────────────────────────────────────────────────
  // (uiAttachments, previewId, previewOriginRect, thumbUrlsRef declared above
  //  so handleSend can reference uiAttachments without a forward-reference error)

  const handleEditPastedAttachment = (id: string) => {
    const attachment = uiAttachments.find(
      (item) =>
        item.id === id && item.kind === 'paste' && !item.sourceMessageId,
    );
    if (typeof attachment?.fullText !== 'string') return;
    richComposerRef.current?.appendText(attachment.fullText);
    handleRemoveAttachment(id);
  };

  const handleRemoveAttachment = (id: string) => {
    const realId = sentinelToDocRef.current[id] ?? id;
    cancelledUploadsRef.current.add(id);
    cancelledUploadsRef.current.add(realId);

    // Abort the S3 upload and readiness polling. The callback may arrive later,
    // so the tombstone above also handles the pre-callback race.
    abortUploadsRef.current[id]?.();
    if (realId !== id) abortUploadsRef.current[realId]?.();
    delete abortUploadsRef.current[id];
    delete abortUploadsRef.current[realId];

    if (thumbUrlsRef.current[id]) {
      URL.revokeObjectURL(thumbUrlsRef.current[id]);
      delete thumbUrlsRef.current[id];
    }
    if (thumbUrlsRef.current[realId]) {
      URL.revokeObjectURL(thumbUrlsRef.current[realId]);
      delete thumbUrlsRef.current[realId];
    }
    // Clear stall timers for either placeholder or real document id.
    for (const timerId of [id, realId]) {
      if (uploadTimeoutsRef.current[timerId]) {
        clearTimeout(uploadTimeoutsRef.current[timerId]);
        delete uploadTimeoutsRef.current[timerId];
      }
    }

    setUIAttachments((prev) =>
      prev.filter((a) => a.id !== id && a.id !== realId),
    );
    setAttachedDocs((prev) =>
      prev.filter((d) => d.id !== id && d.id !== realId),
    );
  };

  /**
   * Add a File to the rail — image, document, spreadsheet, anything.
   *
   * Images additionally get an object-URL thumbnail; everything else renders as
   * AttachmentCard's file variant (name + extension badge). Both kinds ride the
   * same upload pipeline and are sent identically, because handleSend only cares
   * that a doc ended up with an S3 key.
   *
   * Two things happen simultaneously:
   *   1. An object-URL thumbnail is created and a UIAttachment card is shown
   *      immediately (same as before).
   *   2. handleFile is called to start the S3 upload. The wrappedAttach
   *      callback links the generated doc.id to the UIAttachment id so that
   *      progress updates and the final doc.key can be tracked. Once
   *      handleDocSetKey fires, the UIAttachment is marked 'ready' and
   *      handleSend's PATH A (or the deferred auto-fire) sends it with the message.
   *
   * A UPLOAD_STALL_TIMEOUT_MS stall-timer is started once wrappedAttach fires.
   * If onSetKey never arrives (network error, etc.) the timer marks the
   * UIAttachment as 'failed' so the Retry button appears on the card.
   *
   * If featureFlags.uploadDocuments is false, the upload step is skipped and
   * the doc has no key — the image will not be sent to the backend, which
   * is intentional (same limitation as the old UI).
   */
  const addFileToRail = useCallback(
    (file: File) => {
      try {
        const mime = file.type.toLowerCase();
        const isImage = mime.startsWith('image/');
        const isPdf = mime === 'application/pdf' || /\.pdf$/i.test(file.name);
        const url = isImage || isPdf ? URL.createObjectURL(file) : undefined;

        // Use a sentinel value; the real id comes from handleFile's uuidv4.
        // The wrappedAttach callback below overwrites the UIAttachment once
        // the real id is known (by replacing the sentinel entry).
        // The random suffix matters: dropping several files at once would
        // otherwise mint the same Date.now() sentinel for all of them.
        const sentinelId = `att-pending-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2, 7)}`;
        if (url) thumbUrlsRef.current[sentinelId] = url;
        originalFilesRef.current[sentinelId] = file;

        // Show placeholder card immediately. createUIAttachmentFromDoc derives
        // kind/ext/mime/previewState, so an image and a PDF stay consistent with
        // how the same file is rendered after a round-trip through the service.
        setUIAttachments((prev) => [
          ...prev,
          {
            ...createUIAttachmentFromDoc(
              {
                id: sentinelId,
                name: file.name || 'pasted-image.png',
                type: mime,
                raw: '',
                data: null,
                size: file.size,
              } as AttachedDocument,
              0,
              url,
            ),
            status: featureFlags.uploadDocuments
              ? ('uploading' as const)
              : ('ready' as const),
          },
        ]);

        // When handleFile calls onAttach, replace the sentinel id with the
        // real doc.id so all subsequent callbacks (setKey, progress) find it.
        let intercepted = false;
        const wrappedAttach = (doc: AttachedDocument) => {
          if (cancelledUploadsRef.current.has(sentinelId)) {
            cancelledUploadsRef.current.add(doc.id);
          }
          sentinelToDocRef.current[sentinelId] = doc.id;
          if (!intercepted) {
            intercepted = true;
            // Transfer thumb URL + original file ref from sentinel to real doc id
            if (url) thumbUrlsRef.current[doc.id] = url;
            delete thumbUrlsRef.current[sentinelId];
            originalFilesRef.current[doc.id] = file;
            delete originalFilesRef.current[sentinelId];

            // Replace the sentinel UIAttachment with the real one
            setUIAttachments((prev) =>
              prev.map((a) =>
                a.id === sentinelId
                  ? {
                      ...a,
                      id: doc.id,
                      status: featureFlags.uploadDocuments
                        ? ('uploading' as const)
                        : ('ready' as const),
                    }
                  : a,
              ),
            );

            // Start stall-timeout so failed uploads get surfaced.
            // Only relevant when uploads are actually enabled.
            if (featureFlags.uploadDocuments) {
              if (uploadTimeoutsRef.current[sentinelId]) {
                clearTimeout(uploadTimeoutsRef.current[sentinelId]);
                delete uploadTimeoutsRef.current[sentinelId];
              }
              uploadTimeoutsRef.current[doc.id] = setTimeout(() => {
                delete uploadTimeoutsRef.current[doc.id];
                // Stop the S3 upload / metadata polling for the timed-out doc and
                // ignore any late callbacks — Retry starts a fresh upload.
                cancelledUploadsRef.current.add(doc.id);
                abortUploadsRef.current[doc.id]?.();
                delete abortUploadsRef.current[doc.id];
                setAttachedDocs((prev) => prev.filter((d) => d.id !== doc.id));
                // Mark as failed with an actionable error message
                setUIAttachments((prev) =>
                  prev.map((a) =>
                    a.id === doc.id && a.status === 'uploading'
                      ? {
                          ...a,
                          status: 'failed' as const,
                          error: 'Upload timed out. Tap Retry.',
                        }
                      : a,
                  ),
                );
              }, UPLOAD_STALL_TIMEOUT_MS);
            }
          }
          addDocCallback(doc);
        };

        const handleAbort = (
          doc: AttachedDocument,
          abort: (() => void) | AbortController,
        ) => {
          const resolvedId = sentinelToDocRef.current[sentinelId] ?? doc.id;
          handleDocSetAbortController({ ...doc, id: resolvedId }, abort);
        };

        // handleFile reports a failed upload/processing here so the card flips to
        // 'failed' (with Retry) right away instead of waiting for the stall timeout.
        const handleUploadFailed = (
          doc: AttachedDocument | undefined,
          message: string,
        ) => {
          const id = doc?.id ?? sentinelToDocRef.current[sentinelId] ?? sentinelId;
          if (
            cancelledUploadsRef.current.has(id) ||
            cancelledUploadsRef.current.has(sentinelId)
          )
            return;
          [id, sentinelId].forEach((timerId) => {
            if (uploadTimeoutsRef.current[timerId]) {
              clearTimeout(uploadTimeoutsRef.current[timerId]);
              delete uploadTimeoutsRef.current[timerId];
            }
          });
          delete abortUploadsRef.current[id];
          setAttachedDocs((prev) => prev.filter((d) => d.id !== id));
          setUIAttachments((prev) =>
            prev.map((a) =>
              a.id === id && a.status === 'uploading'
                ? { ...a, status: 'failed' as const, error: message }
                : a,
            ),
          );
        };

        handleFile(
          file,
          wrappedAttach,
          handleDocUploadProgress,
          handleDocSetKey,
          handleDocSetMetadata,
          handleAbort,
          featureFlags.uploadDocuments ?? false,
          undefined, // groupId
          false, // chat uploads are never RAG'd
          {}, // extra props
          [], // tags
          undefined, // onSensitivityBlock (falls back to alert)
          handleUploadFailed,
          handleDocUploadStage,
        );
      } catch {
        // silently ignore — user sees no card but the file isn't lost
      }
    },
    [
      addDocCallback,
      handleDocSetKey,
      handleDocSetMetadata,
      handleDocSetAbortController,
      handleDocUploadProgress,
      handleDocUploadStage,
      featureFlags.uploadDocuments,
    ],
  );

  // ── handleRetryAttachment ─────────────────────────────────────────────────
  // Removes the failed card and re-submits the original file via addFileToRail.
  const handleRetryAttachment = useCallback(
    (id: string) => {
      const file = originalFilesRef.current[id];
      if (!file) return;
      handleRemoveAttachment(id);
      addFileToRail(file);
    },
    // Both callbacks read refs rather than captured upload state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [addFileToRail],
  );

  /**
   * Intake for a batch of files the user chose or dropped.
   *
   * Validation lives here rather than in addFileToRail because paste-of-an-image
   * can't produce a disallowed extension, while a file picker and a drop can.
   * A .zip is expanded by the shared processor, which attaches each member file
   * individually — those arrive through wrappedAttachFromDoc, which mints their
   * cards, since there is no local File to build a card from up front.
   */
  const attachFiles = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      if (!featureFlags.uploadDocuments) return;

      files.forEach((file) => {
        if (getFileExtension(file.name) === 'zip') {
          processDragDropFiles([file], {
            disallowedExtensions: COMMON_DISALLOWED_FILE_EXTENSIONS,
            onAttach: (doc: AttachedDocument) => {
              if (cancelledUploadsRef.current.has(doc.id)) return;
              setUIAttachments((prev) => [
                ...prev,
                createUIAttachmentFromDoc(doc, 0),
              ]);
              addDocCallback(doc);
            },
            onUploadProgress: handleDocUploadProgress,
            onSetKey: handleDocSetKey,
            onSetMetadata: handleDocSetMetadata,
            onSetAbortController: handleDocSetAbortController,
            statsService,
            featureFlags,
            uploadDocuments: featureFlags.uploadDocuments,
            groupId: undefined,
            props: {},
          });
          return;
        }

        const validation = validateFile(file, {
          disallowedExtensions: COMMON_DISALLOWED_FILE_EXTENSIONS,
        });
        if (!validation.isValid) {
          toast.error(
            validation.errorMessage || `${file.name} can't be attached.`,
          );
          return;
        }
        statsService.attachFileEvent(file, featureFlags.uploadDocuments);
        addFileToRail(file);
      });
    },
    [
      addDocCallback,
      addFileToRail,
      featureFlags,
      handleDocSetKey,
      handleDocSetMetadata,
      handleDocSetAbortController,
      handleDocUploadProgress,
      statsService,
    ],
  );

  // Publish the intake so ConversationViewShell's pane-wide drop zone can use it.
  useEffect(() => {
    if (!attachFilesRef) return;
    attachFilesRef.current = attachFiles;
    return () => {
      attachFilesRef.current = null;
    };
  }, [attachFilesRef, attachFiles]);

  // The shell normally remounts per conversation. Clean up any in-flight upload
  // work if that lifecycle contract changes or the composer is unmounted.
  useEffect(() => {
    const cancelledUploads = cancelledUploadsRef.current;
    return () => {
      Object.values(abortUploadsRef.current).forEach((abort) => abort());
      Object.values(uploadTimeoutsRef.current).forEach((timer) =>
        clearTimeout(timer),
      );
      Object.values(thumbUrlsRef.current).forEach((url) =>
        URL.revokeObjectURL(url),
      );
      abortUploadsRef.current = {};
      uploadTimeoutsRef.current = {};
      thumbUrlsRef.current = {};
      cancelledUploads.clear();
    };
  }, []);

  const addSelectionReply = useCallback(
    (text: string, sourceMessageId?: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      setUIAttachments((prev) => [
        ...prev,
        createPasteAttachment(trimmed, sourceMessageId),
      ]);
      requestAnimationFrame(() => richComposerRef.current?.focus());
    },
    [],
  );

  useEffect(() => {
    if (!selectionReplyRef) return;
    selectionReplyRef.current = addSelectionReply;
    return () => {
      selectionReplyRef.current = null;
    };
  }, [selectionReplyRef, addSelectionReply]);

  // Keep Send available for pending attachments so the user can see why it is blocked.
  const hasContent = richHasContent || uiAttachments.length > 0;
  const canSend = !messageIsStreaming && hasContent;
  const savedContextBlock = savedContext.getBlockReason();

  return (
    <div
      className="new-ui-composer-dock"
      style={{
        position: 'absolute',
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: 25,
        padding: '0 24px 20px',
        background:
          'linear-gradient(to bottom, transparent, var(--bg-app) 32px)',
        pointerEvents: 'none',
        // Cap the dock to the shell (which already excludes the announcement
        // banner) minus the 52px conversation header, so a tall composer grows
        // up to — never past — the header. Overflow is absorbed by the rail and
        // text area below; the toolbar stays visible.
        maxHeight: `calc(100% - ${COMPOSER_HEADER_H}px)`,
        // Safety net: in a very short window the (never-squeezed) attachment row +
        // 3-line text area + toolbar can exceed the cap; scroll instead of clipping.
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Centered dock column — matches --dock-w (column-w + 2 × 24px pad) */}
      <div
        style={{
          maxWidth: 'calc(min(74ch, calc(100% - 48px)) + 48px)',
          width: '100%',
          margin: '0 auto',
          pointerEvents: 'auto',
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
        }}
      >
        {/* Composer card — 3-band grid: rail | textarea | toolbar */}
        <div
          className="new-ui-composer-card"
          style={{
            background: 'var(--bg-composer)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 14,
            // One inset for the card's content: top, left and right.
            padding: `${COMPOSER_INSET}px ${COMPOSER_INSET}px ${COMPOSER_INSET_BOTTOM}px`,
            // Flex column (was a 3-row grid): rail and text area can shrink
            // under the dock's max-height; the toolbar never does.
            display: 'flex',
            flexDirection: 'column',
            flex: '0 1 auto',
            gap: 0,
            // With attachments: chrome + full-height attachment row + up to 3
            // text lines + toolbar, so the parts can never be squeezed into
            // overlapping. The text part is min(3 lines, the text's own height),
            // so a short draft leaves no empty space.
            minHeight:
              uiAttachments.length > 0
                ? composerCardMinHeight(attachmentRailHeight(uiAttachments), editorContentH)
                : 88,
            transition: 'border-color 0.15s',
          }}
          onClick={() => richComposerRef.current?.focus()}
        >
          {/* Hidden picker driven by AttachMenu → "Add files". Shares the exact
              intake used by drag-and-drop so both produce the same cards. */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              if (e.target.files?.length)
                attachFiles(Array.from(e.target.files));
              e.target.value = '';
            }}
          />

          {/* ── Band 1: Attachment rail (collapses to 0 when empty) ── */}
          <AttachmentRail
            showDivider={textScrolled}
            attachments={uiAttachments}
            onRemove={handleRemoveAttachment}
            onEdit={handleEditPastedAttachment}
            onRetry={handleRetryAttachment}
            onPreview={(id, rect) => {
              setPreviewId(id);
              setPreviewOriginRect(rect);
            }}
          />

          {/* ── Band 2: Rich composer (contentEditable; supports ``` code blocks) ── */}
          <RichComposer
            ref={richComposerRef}
            onSend={() => handleSend()}
            onChange={(value) => {
              composerDraft.onChange();
              if (value.trim().length > 0) markUserInteraction(); // typing stops the last-chat restore
              setRichHasContent(value.trim().length > 0);
            }}
            onLargePaste={(pastedText) => {
              setUIAttachments((prev) => [
                ...prev,
                createPasteAttachment(pastedText),
              ]);
            }}
            onImagePaste={(file) => {
              // Pasted files often arrive with no name or a wrong/empty type.
              void normalizePastedFile(file).then(addFileToRail);
            }}
            placeholder="Write a message…"
            hasExternalContent={uiAttachments.some((a) => a.status === 'ready')}
            editorClassName="max-h-[288px] overflow-y-auto"
            minVisibleLines={uiAttachments.length > 0 ? 3 : undefined}
            onContentHeightChange={setEditorContentH}
            onScrolledChange={setTextScrolled}
          />

          {/* ── Band 3: Toolbar (36px) ── */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              height: 36,
              flexShrink: 0,
              marginTop: 10,
            }}
          >
            {/* Left: attach + chips */}
            <div className="flex min-w-[30px] items-center gap-2">
              <AttachMenu
                savedContext={messageIsStreaming ? undefined : savedContext}
                isNewChat={false}
                onAddFiles={() => {
                  // Use the composer's own input, not ChatInput's hidden
                  // `#__attachFile`: files attached there land in ChatInput's
                  // state, which produces no card in this UI and is dropped by
                  // handleSend PATH A whenever the composer holds its own docs.
                  fileInputRef.current?.click();
                }}
                onAddFromLibrary={attachLibraryFiles}
                attachedLibraryIds={attachedDocs.map((d) => d.id)}
                onAddIntegrationFile={(file) => attachFiles([file])}
                selectedActions={selectedActions}
                onActionsChange={updateSelectedActions}
                selectedChatTools={selectedChatTools}
                onToggleChatTool={toggleChatTool}
                actionsDialog={actionsDialog}
                onActionsDialogChange={setActionsDialog}
                selectedSkillIds={selectedSkillIds}
                onSkillIdsChange={updateSelectedSkillIds}
                selectedWorkflow={selectedWorkflow}
                onWorkflowChange={updateSelectedWorkflow}
                chatEndpoint={chatEndpoint ?? undefined}
                composerRef={composerRef}
              />
              <div className="flex min-w-0 items-center gap-2 overflow-x-auto [scrollbar-width:thin]">
                <AttachMenuChips
                  savedContext={savedContext}
                  savedContextReadOnly={messageIsStreaming}
                  assistantName={activeAssistantName}
                  onRemoveAssistant={detachAssistant}
                  selectedActions={selectedActions}
                  onRemoveActions={() => updateSelectedActions([])}
                  onConfigureActions={() => setActionsDialog('configure')}
                  selectedChatTools={selectedChatTools}
                  onToggleChatTool={toggleChatTool}
                  selectedSkillIds={selectedSkillIds}
                  onRemoveSkills={() => updateSelectedSkillIds([])}
                  selectedWorkflow={selectedWorkflow}
                  onRemoveWorkflow={() => updateSelectedWorkflow(null)}
                />
              </div>
            </div>

            {/* Right: send/stop + model picker at the composer edge */}
            <div className="flex min-w-0 shrink items-center gap-2">
              <ModelPicker
                selectedModelId={selectedModelId}
                selectedEffort={selectedEffort}
                onModelChange={handleModelChange}
                onEffortChange={handleEffortChange}
                isNewChat={false}
                composerRef={composerRef}
                enforcedByAssistant={!!enforcedModelId}
              />

              {(messageIsStreaming || canSend) && (
                <div className="relative h-[32px] w-[32px] shrink-0">
                  {/* Stop — when streaming */}
                  <button
                    type="button"
                    className="absolute inset-0 flex items-center justify-center rounded-[8px] transition-all duration-[120ms]"
                    style={{
                      background: 'var(--bg-active)',
                      color: 'var(--text-primary)',
                      opacity: messageIsStreaming ? 1 : 0,
                      pointerEvents: messageIsStreaming ? 'auto' : 'none',
                    }}
                    onClick={handleStop}
                    title="Stop generating"
                    aria-label="Stop generating"
                  >
                    <IconPlayerStop size={16} />
                  </button>

                  {/* Send — idle + has content */}
                  <button
                    type="button"
                    disabled={!!savedContextBlock}
                    className="absolute inset-0 flex items-center justify-center rounded-[8px] transition-all duration-[120ms]"
                    style={{
                      background: 'var(--accent)',
                      color: 'var(--accent-fg)',
                      opacity: !messageIsStreaming && canSend ? (savedContextBlock ? 0.5 : 1) : 0,
                      pointerEvents:
                        !messageIsStreaming && canSend ? 'auto' : 'none',
                      cursor: 'pointer',
                    }}
                    onClick={() => handleSend()}
                    title={savedContextBlock || 'Send (Enter)'}
                    aria-label="Send message"
                  >
                    <IconArrowUp size={18} strokeWidth={2.5} />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Disclaimer — spec §8 */}
        <p
          style={{
            textAlign: 'center',
            fontSize: 11.5,
            color: 'var(--text-muted)',
            marginTop: 8,
            lineHeight: 1.4,
          }}
        >
          Amplify can make mistakes. Verify important information.
        </p>
      </div>

      <NoticeDialog
        open={showAttachmentProcessingNotice}
        title="Document still processing"
        message="Please wait for the document to finish processing before sending."
        onClose={() => setShowAttachmentProcessingNotice(false)}
      />

      {/* Attachment preview overlay */}
      {previewId && (
        <AttachmentPreview
          attachments={uiAttachments}
          initialIndex={uiAttachments.findIndex((a) => a.id === previewId)}
          originRect={previewOriginRect}
          onClose={() => {
            setPreviewId(null);
            setPreviewOriginRect(undefined);
          }}
        />
      )}
    </div>
  );
};

export default ConversationComposer;
