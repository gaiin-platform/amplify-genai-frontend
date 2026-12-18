/**
 * NewHome — landing page shown when page='chat' and the conversation has 0 messages.
 *
 * Composer toolbar (left cluster):
 *   [AttachMenu ⊕]  [active chips…]
 *
 * Composer toolbar (right cluster):
 *   [ModelPicker]  [🎙 when empty | ↑ when content]
 *
 * AttachMenu: spec-compliant ⊕ menu (attach-menu-spec.md)
 *   - Group 1: Add files or photos, Add from library
 *   - Group 2: Skills ›, Connectors ›
 *   - Group 3: Web search toggle
 *   - Active chips shown in toolbar for on toggles
 *
 * ModelPicker: spec v2 compliant (model-picker-spec2.md)
 *   - Trigger shows "[Model] [Effort] ⌄"
 *   - Expanded state: Opus/Sonnet/Haiku + Effort › + More models ›
 *
 * Send button: 32×32, radius 8px, --accent bg, white glyph var(--accent-fg)
 */
import React, { useContext, useRef, useState, useCallback, useEffect } from 'react';
import { AmplifyLogo } from '@/components/NewUI/shared/AmplifyLogo';
import {
  IconArrowUp,
} from '@tabler/icons-react';
import toast from 'react-hot-toast';
import HomeContext from '@/components/Home/home.context';
import { blockIfOtherChatGenerating } from '@/hooks/useChatSendService';
import { RichComposer, type RichComposerHandle } from '@/components/NewUI/shared/RichComposer';
import { useComposerDraft } from '@/components/NewUI/shared/useComposerDraft';
import { NEW_CHAT_SLOT } from '@/utils/app/composerDrafts';
import { markUserInteraction } from '@/components/NewUI/shared/lastViewedChat';
import { handleFile } from '@/components/Chat/AttachFile';
import { FileDropOverlay, useFileDropTarget } from '@/components/NewUI/shared/FileDropZone';
import { getFileExtension, normalizePastedFile, processDragDropFiles, validateFile } from '@/utils/fileHandler';
import { COMMON_DISALLOWED_FILE_EXTENSIONS, DEFAULT_SYSTEM_PROMPT, DEFAULT_TEMPERATURE } from '@/utils/app/const';
import { buildPromptWithInstruction } from '@/components/NewUI/shared/customInstructions';
import { AttachedDocument } from '@/types/attacheddocument';
import { ModelPicker, type EffortLevel } from '@/components/NewUI/shared/ModelPicker';
import { AttachMenu, AttachMenuChips, type SelectedAction } from '@/components/NewUI/shared/AttachMenu';
import { AttachmentRail, attachmentRailHeight } from '@/components/NewUI/shared/AttachmentRail';
import {
  COMPOSER_INSET,
  COMPOSER_INSET_BOTTOM,
  EDITOR_LINE_PX,
  composerCardMinHeight,
} from '@/components/NewUI/shared/composerLayout';
import { AttachmentPreview } from '@/components/NewUI/shared/AttachmentPreview';
import {
  HalloweenBackdrop,
  HalloweenGreeting,
  HALLOWEEN_PLACEHOLDER,
  isHalloweenSeason,
} from '@/components/NewUI/home/HalloweenHero';
import { useStableFeatureFlags } from '@/components/NewUI/shared/useStableFeatureFlags';
import { releaseBatSwarm } from '@/components/NewUI/home/batSwarm';
import {
  getHalloweenPartEnabled,
  USER_HALLOWEEN_EFFECTS_CHANGED_EVENT,
} from '@/components/NewUI/shared/userHalloweenEffects';
import { activeSeasonalTheme } from '@/components/NewUI/home/seasonalTheme';
import {
  ThanksgivingBackdrop,
  ThanksgivingGreeting,
  THANKSGIVING_PLACEHOLDER,
} from '@/components/NewUI/home/ThanksgivingHero';
import { releaseLeafGust } from '@/components/NewUI/home/leafGust';
import { SeasonalControls } from '@/components/NewUI/home/SeasonalControls';
import { CHRISTMAS_CONTROLS, HALLOWEEN_CONTROLS, THANKSGIVING_CONTROLS } from '@/components/NewUI/home/seasonalControlsConfig';
import {
  getThanksgivingPartEnabled,
  USER_THANKSGIVING_EFFECTS_CHANGED_EVENT,
} from '@/components/NewUI/shared/userThanksgivingEffects';
import {
  ChristmasBackdrop,
  ChristmasGreeting,
  CHRISTMAS_PLACEHOLDER,
} from '@/components/NewUI/home/ChristmasHero';
import { releaseSnowball } from '@/components/NewUI/home/snowball';
import {
  getChristmasPartEnabled,
  USER_CHRISTMAS_EFFECTS_CHANGED_EVENT,
} from '@/components/NewUI/shared/userChristmasEffects';
import {
  UIAttachment,
  createUIAttachmentFromDoc,
  createPasteAttachment,
  buildPastedTextMessage,
} from '@/components/NewUI/shared/attachmentTypes';
import {
  createLibraryUIAttachment,
  hydrateLibraryAttachmentPreview,
  libraryFileToAttachedDocument,
  type LibraryFileSelection,
} from '@/components/NewUI/shared/libraryAttachment';
import { newMessage, MessageType, type Message } from '@/types/chat';
import { DEFAULT_ASSISTANT } from '@/types/assistant';
import { setAssistant as setAssistantInMsg } from '@/utils/app/assistants';
import { isRealAssistant } from '@/components/NewUI/shared/useConversationAssistant';
import { getUserDefaultModelId, USER_DEFAULT_MODEL_CHANGED_EVENT } from '@/components/NewUI/shared/userDefaultModel';
import { getUserDefaultEffort, USER_DEFAULT_EFFORT_CHANGED_EVENT } from '@/components/NewUI/shared/userDefaultEffort';
import { maxTokensForRequest } from '@/components/NewUI/shared/outputTokenBudget';
import { CONVERSATION_CONNECTOR_ACTIONS_KEY, NEW_CHAT_ACTIONS_KEY } from '@/components/NewUI/shared/conversationConnectorActions';
import { getConversationChatTools, toggleManualChatTool, withConversationChatTools, type ManualChatTool } from '@/components/NewUI/shared/conversationChatTools';
import { useChatActionSendGate } from '@/components/NewUI/shared/useChatActionSendGate';
import { useSavedChatContext } from '@/components/NewUI/shared/useSavedChatContext';
import {
  CONVERSATION_WORKFLOW_KEY,
  type ConversationWorkflow,
  getConversationWorkflow,
  withConversationWorkflow,
} from '@/components/NewUI/shared/conversationWorkflow';
import {
  getConversationSkillSelection,
  withConversationSkillSelection,
} from '@/components/NewUI/shared/conversationSkillSelection';
import { consumeAmplifyHelperPrefill } from '@/components/NewUI/shared/amplifyHelperPrefill';

/** Min gap kept above the heading/composer and below the composer (px). */
const PANE_EDGE_MARGIN = 24;
/** The heading returns only when it would fit with this much room to spare (px) — prevents flicker at the boundary. */
const HEADING_HYSTERESIS = 40;
/** Used before the heading has been measured (40px logo + 32px gap). */
const HEADING_FALLBACK_H = 72;

export const NewHome: React.FC = () => {
  const {
    state: {
      availableModels, defaultModelId, selectedAssistant,
      statsService, selectedConversation, page, chatEndpoint,
    },
    handleNewConversation,
    handleUpdateSelectedConversation,
    dispatch,
  } = useContext(HomeContext);

  // Active assistant (non-default) for chip display and for handing off to the
  // conversation this landing page is about to create.
  const activeAssistant = isRealAssistant(selectedAssistant) ? selectedAssistant : null;
  const activeAssistantName = activeAssistant?.definition?.name;

  // Enforced model from the active assistant (if any). Takes priority over
  // user default and admin default — the assistant's requirement wins.
  const enforcedModelId = activeAssistant?.definition?.data?.model as string | undefined;

  const composerRef = useRef<RichComposerHandle>(null);
  // Unsent text of the new-chat box: one shared slot (a blank chat's id changes on every load).
  const composerDraft = useComposerDraft(composerRef, NEW_CHAT_SLOT);
  // Seasonal themes — each gated by its own feature flag (`halloween` / `thanksgiving`),
  // off unless an admin enables it (see seasonalTheme.ts). Users can opt out in
  // Settings → General (or via the corner pill).
  const stableFlags = useStableFeatureFlags();
  // Upload gating must agree with the ⊕ menu (stable flags), not raw `{}`-until-loaded state.
  const featureFlags = stableFlags;
  const halloweenFlag = isHalloweenSeason(stableFlags);
  const [isHalloween, setIsHalloween] = useState(false);
  const [batSwarmOn, setBatSwarmOn] = useState(false);
  useEffect(() => {
    const sync = () => {
      setIsHalloween(halloweenFlag && getHalloweenPartEnabled('theme'));
      setBatSwarmOn(getHalloweenPartEnabled('swarm'));
    };
    sync();
    window.addEventListener(USER_HALLOWEEN_EFFECTS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(USER_HALLOWEEN_EFFECTS_CHANGED_EVENT, sync);
  }, [halloweenFlag]);
  // Thanksgiving — same pattern, gated by the `thanksgiving` feature flag.
  const thanksgivingFlag = activeSeasonalTheme(stableFlags) === 'thanksgiving';
  const [isThanksgiving, setIsThanksgiving] = useState(false);
  const [leafGustOn, setLeafGustOn] = useState(false);
  useEffect(() => {
    const sync = () => {
      setIsThanksgiving(thanksgivingFlag && getThanksgivingPartEnabled('theme'));
      setLeafGustOn(getThanksgivingPartEnabled('gust'));
    };
    sync();
    window.addEventListener(USER_THANKSGIVING_EFFECTS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(USER_THANKSGIVING_EFFECTS_CHANGED_EVENT, sync);
  }, [thanksgivingFlag]);
  // Christmas — same pattern, gated by the `christmas` feature flag.
  const christmasFlag = activeSeasonalTheme(stableFlags) === 'christmas';
  const [isChristmas, setIsChristmas] = useState(false);
  const [snowballOn, setSnowballOn] = useState(false);
  useEffect(() => {
    const sync = () => {
      setIsChristmas(christmasFlag && getChristmasPartEnabled('theme'));
      setSnowballOn(getChristmasPartEnabled('snow'));
    };
    sync();
    window.addEventListener(USER_CHRISTMAS_EFFECTS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(USER_CHRISTMAS_EFFECTS_CHANGED_EVENT, sync);
  }, [christmasFlag]);
  // Themes with their own greeting centre it in the pane (balanced top/bottom spacers) instead of
  // using the default fixed 26vh offset, which parks the group in the upper third.
  const centerGreeting = isThanksgiving || isChristmas;
  const [hasContent, setHasContent] = useState(false);

  useEffect(() => {
    const question = consumeAmplifyHelperPrefill();
    if (question) composerRef.current?.appendText(question);
  }, []);
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>(() => getConversationSkillSelection(selectedConversation).skillIds);
  const selectedSkillIdsRef = useRef(selectedSkillIds);
  selectedSkillIdsRef.current = selectedSkillIds;

  useEffect(() => {
    const next = getConversationSkillSelection(selectedConversation).skillIds;
    selectedSkillIdsRef.current = next;
    setSelectedSkillIds(next);
  }, [selectedConversation?.id, selectedConversation?.data?.nuiSkillIds]);

  // Workflow attached to the first message; carried into the chat on conversation.data.
  const [selectedWorkflow, setSelectedWorkflow] = useState<ConversationWorkflow | null>(() => getConversationWorkflow(selectedConversation));
  const selectedWorkflowRef = useRef(selectedWorkflow);
  selectedWorkflowRef.current = selectedWorkflow;
  useEffect(() => {
    const next = getConversationWorkflow(selectedConversation);
    selectedWorkflowRef.current = next;
    setSelectedWorkflow(next);
  }, [selectedConversation?.id, selectedConversation?.data?.nuiWorkflow]);
  const updateSelectedSkillIds = useCallback((skillIds: string[]) => {
    const next = getConversationSkillSelection(withConversationSkillSelection({}, skillIds)).skillIds;
    selectedSkillIdsRef.current = next;
    setSelectedSkillIds(next);
    if (selectedConversation) {
      handleUpdateSelectedConversation(withConversationSkillSelection(selectedConversation, next));
    }
  }, [handleUpdateSelectedConversation, selectedConversation]);

  // ── Model + effort ────────────────────────────────────────────────────────
  // Priority (highest → lowest):
  //   1. Assistant-enforced model (definition.data.model)
  //   2. User's personal default
  //   3. Admin's default model
  const [selectedModelId, setSelectedModelId] = useState<string | undefined>(() => {
    if (enforcedModelId) return enforcedModelId;
    const userDefault = getUserDefaultModelId();
    return userDefault || defaultModelId || undefined;
  });
  const [selectedEffort, setSelectedEffort] = useState<EffortLevel>(
    () => getUserDefaultEffort() ?? 'medium',
  );

  // When the attached assistant changes (or gains/loses enforcement), sync the
  // model selection. A non-enforcing assistant (or no assistant) falls back to
  // the user/admin defaults.
  useEffect(() => {
    if (enforcedModelId) {
      setSelectedModelId(enforcedModelId);
      return;
    }
    // No enforcement — apply user/admin default if nothing is set
    if (!selectedModelId) {
      const userDefault = getUserDefaultModelId();
      if (userDefault) setSelectedModelId(userDefault);
      else if (defaultModelId) setSelectedModelId(defaultModelId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enforcedModelId]);

  useEffect(() => {
    // Only apply admin/user defaults when there is no assistant enforcement
    if (enforcedModelId) return;
    if (!selectedModelId) {
      const userDefault = getUserDefaultModelId();
      if (userDefault) setSelectedModelId(userDefault);
      else if (defaultModelId) setSelectedModelId(defaultModelId);
    }
  }, [defaultModelId, enforcedModelId]);

  // The pickers above are seeded once on mount, but NewHome stays mounted behind
  // Settings (and server prefs can land after mount). Follow the personal default
  // when it changes so the user needn't refresh. An enforcing assistant still wins.
  const defaultModelIdRef = useRef(defaultModelId);
  defaultModelIdRef.current = defaultModelId;
  const enforcedModelIdRef = useRef(enforcedModelId);
  enforcedModelIdRef.current = enforcedModelId;
  useEffect(() => {
    const onModel = () => {
      if (enforcedModelIdRef.current) return;
      setSelectedModelId(getUserDefaultModelId() || defaultModelIdRef.current || undefined);
    };
    const onEffort = () => setSelectedEffort(getUserDefaultEffort() ?? 'medium');
    window.addEventListener(USER_DEFAULT_MODEL_CHANGED_EVENT, onModel);
    window.addEventListener(USER_DEFAULT_EFFORT_CHANGED_EVENT, onEffort);
    return () => {
      window.removeEventListener(USER_DEFAULT_MODEL_CHANGED_EVENT, onModel);
      window.removeEventListener(USER_DEFAULT_EFFORT_CHANGED_EVENT, onEffort);
    };
  }, []);

  // New UI attaches explicit connectors separately; ordinary-chat optional tools
  // are selected by the backend router, not by user-facing plugins.
  // ── Attachment ────────────────────────────────────────────────────────────
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Heading collapse (tall-input handling) ───────────────────────────────
  // Layout is pure CSS: the top spacer shrinks first (group shifts up), then the
  // composer card shrinks and its text area scrolls. The one thing CSS can't do
  // is "hide the heading once the input would otherwise have to scroll, and
  // bring it back with hysteresis", so `fitHeading` makes that single decision
  // from a few measurements. It runs on size changes (pane = window resize or
  // banner shown/dismissed; card; toolbar) and on every edit/attachment change
  // — not in a loop. The decision uses natural (unshrunk) heights only, so
  // hiding the heading can't feed back into the measurement.
  const paneRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const headingInnerRef = useRef<HTMLDivElement>(null);
  const [headingCollapsed, setHeadingCollapsed] = useState(false);
  // True while the text area is scrolled — shows the attachment row's divider.
  const [textScrolled, setTextScrolled] = useState(false);
  // Full (unsqueezed) height of the text area — sizes the card's squeeze floor.
  const [editorContentH, setEditorContentH] = useState(EDITOR_LINE_PX);
  const fitRaf = useRef(0);

  const fitHeading = useCallback(() => {
    const pane = paneRef.current;
    const card = cardRef.current;
    const toolbar = toolbarRef.current;
    const editor = card?.querySelector<HTMLElement>('[role="textbox"]');
    if (!pane || !card || !toolbar || !editor) return;
    const rail = card.querySelector<HTMLElement>('[data-attachment-rail]');
    const cs = getComputedStyle(card);
    const px = (v: string) => parseFloat(v) || 0;
    const chrome =
      px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth);
    const railH = rail ? px(rail.style.height) : 0; // target height (rail animates to it)
    const toolbarH = toolbar.offsetHeight + px(getComputedStyle(toolbar).marginTop);
    // scrollHeight = full content height, whether or not the editor is currently squeezed.
    const naturalCard = chrome + railH + editor.scrollHeight + toolbarH;
    const headingH = headingInnerRef.current?.offsetHeight ?? HEADING_FALLBACK_H;
    const needWithHeading = PANE_EDGE_MARGIN + headingH + naturalCard + PANE_EDGE_MARGIN;
    const available = pane.clientHeight;
    setHeadingCollapsed((collapsed) =>
      collapsed
        ? !(needWithHeading + HEADING_HYSTERESIS <= available) // show again only with slack
        : needWithHeading > available, // hide as soon as it wouldn't fit
    );
  }, []);

  const scheduleFitHeading = useCallback(() => {
    if (fitRaf.current) return;
    fitRaf.current = requestAnimationFrame(() => {
      fitRaf.current = 0;
      fitHeading();
    });
  }, [fitHeading]);

  useEffect(() => {
    scheduleFitHeading();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(scheduleFitHeading);
    [paneRef.current, cardRef.current, toolbarRef.current].forEach((el) => el && ro.observe(el));
    return () => {
      ro.disconnect();
      if (fitRaf.current) cancelAnimationFrame(fitRaf.current);
      fitRaf.current = 0;
    };
  }, [scheduleFitHeading]);
  // UIAttachments: visual representations of docs/pastes in the rail
  const [uiAttachments, setUIAttachments] = useState<UIAttachment[]>([]);

  // Attachments change the rail's target height; re-fit now and again once its
  // 220ms height animation has settled (the card may be squeezed, so its own
  // size isn't guaranteed to change and trigger the observer).
  const attachmentCount = uiAttachments.length;
  useEffect(() => {
    scheduleFitHeading();
    const t = setTimeout(scheduleFitHeading, 300);
    return () => clearTimeout(t);
  }, [attachmentCount, scheduleFitHeading]);
  // thumbUrl object-URLs to revoke on remove/send
  const thumbUrlsRef = useRef<Record<string, string>>({});
  // Original File per doc id, so a failed upload can be retried.
  const originalFilesRef = useRef<Record<string, File>>({});
  // Backing AttachedDocuments (for send payload)
  const [attachedDocs, setAttachedDocs] = useState<AttachedDocument[]>([]);

  // Preview overlay state
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewOriginRect, setPreviewOriginRect] = useState<DOMRect | undefined>(undefined);

  /**
   * Generate a thumbnail object-URL for an image File BEFORE calling handleFile,
   * because handleFile sets doc.raw = "" and we lose access to the File object.
   */
  const makethumbUrl = (file: File): string | undefined => {
    const mime = file.type.toLowerCase();
    if (!mime.startsWith('image/') && mime !== 'application/pdf' && !/\.pdf$/i.test(file.name)) return undefined;
    try {
      const url = URL.createObjectURL(file);
      return url;
    } catch {
      return undefined;
    }
  };

  // addDocument is called by handleFile after it has processed the file.
  // We look up the pre-generated thumbUrl from thumbUrlsRef.
  const addDocument = useCallback((doc: AttachedDocument) => {
    const thumbUrl = thumbUrlsRef.current[doc.id];
    setAttachedDocs((prev) => [...prev, doc]);
    setUIAttachments((prev) => [...prev, createUIAttachmentFromDoc(doc, 0, thumbUrl)]);
  }, []);

  const handleUploadProgress = useCallback((doc: AttachedDocument, progress: number) => {
    const fraction = progress / 100;
    setUIAttachments((prev) =>
      prev.map((a) =>
        a.id === doc.id
          ? { ...a, progress: fraction, status: fraction >= 1 ? 'ready' : 'uploading', stage: 'uploading' as const }
          : a,
      ),
    );
  }, []);

  // The PUT finished; the backend is processing the file. Readiness still comes from progress 100.
  const handleUploadStage = useCallback((doc: AttachedDocument, stage: 'processing') => {
    setUIAttachments((prev) =>
      prev.map((a) => (a.id === doc.id && a.status === 'uploading' ? { ...a, stage, progress: undefined } : a)),
    );
  }, []);

  const handleSetKey = useCallback((doc: AttachedDocument, key: string) => {
    setAttachedDocs((prev) => prev.map((d) => (d.id === doc.id ? { ...d, key } : d)));
  }, []);

  const handleSetMetadata = useCallback((doc: AttachedDocument, metadata: any) => {
    setAttachedDocs((prev) => prev.map((d) => (d.id === doc.id ? { ...d, metadata } : d)));
  }, []);

  // handleFile calls this when an upload/processing step fails for good. Without it
  // the card would sit at "uploading" forever and its S3 key — set before the PUT
  // finishes — would still look sendable.
  const handleUploadFailed = useCallback((doc: AttachedDocument | undefined, message: string) => {
    if (!doc) return;
    setAttachedDocs((prev) => prev.filter((d) => d.id !== doc.id));
    setUIAttachments((prev) =>
      prev.map((a) => (a.id === doc.id ? { ...a, status: 'failed' as const, error: message } : a)),
    );
  }, []);

  const handleRemoveAttachment = (id: string) => {
    // Revoke any object-URL we created
    if (thumbUrlsRef.current[id]) {
      URL.revokeObjectURL(thumbUrlsRef.current[id]);
      delete thumbUrlsRef.current[id];
    }
    setUIAttachments((prev) => prev.filter((a) => a.id !== id));
    setAttachedDocs((prev) => prev.filter((d) => d.id !== id));
  };

  const handleEditPastedAttachment = (id: string) => {
    const attachment = uiAttachments.find(
      (item) => item.id === id && item.kind === 'paste' && !item.sourceMessageId,
    );
    if (typeof attachment?.fullText !== 'string') return;
    composerRef.current?.appendText(attachment.fullText);
    handleRemoveAttachment(id);
  };

  /** Apply an update to one rail entry — the shape shared/libraryAttachment wants. */
  const patchUIAttachment = useCallback(
    (id: string, update: (attachment: UIAttachment) => UIAttachment) => {
      setUIAttachments((prev) => prev.map((a) => (a.id === id ? update(a) : a)));
    },
    [],
  );

  const rememberObjectUrl = useCallback((id: string, objectUrl: string) => {
    thumbUrlsRef.current[id] = objectUrl;
  }, []);

  /**
   * AttachMenu → "Add from library". These files already live in S3, so they get
   * an AttachedDocument that already carries a `key` and a `ready` rail card —
   * routing them through addFileToRail would upload a duplicate copy.
   *
   * Duplicates are filtered against the render-time rail, not inside the state
   * updater, which must stay pure (NEW_UI_GUIDE §15).
   */
  const attachLibraryFiles = useCallback(
    (files: LibraryFileSelection[]) => {
      const alreadyAttached = new Set([
        ...attachedDocs.map((d) => d.id),
        ...uiAttachments.map((a) => a.id),
      ]);
      const docs = files
        .map(libraryFileToAttachedDocument)
        .filter((doc): doc is AttachedDocument => !!doc && !alreadyAttached.has(doc.id));
      if (!docs.length) return;

      setAttachedDocs((prev) => [...prev, ...docs]);
      setUIAttachments((prev) => [...prev, ...docs.map(createLibraryUIAttachment)]);
      docs.forEach((doc) => {
        void hydrateLibraryAttachmentPreview(doc, {
          patch: patchUIAttachment,
          onObjectUrl: rememberObjectUrl,
        });
      });
    },
    [attachedDocs, uiAttachments, patchUIAttachment, rememberObjectUrl],
  );

  // ── Hydrate pending library document ──────────────────────────────────────
  // When the user clicks "Attach to new chat" in the library, the selected
  // file's AttachedDocument is stored under 'amplify_pending_library_doc' in
  // sessionStorage and handleNewConversation() is called. The new conversation
  // has 0 messages, so NewHome is rendered (and ConversationViewShell is
  // mounted but hidden). React fires sibling effects in JSX order: NewHome
  // appears before ConversationViewShell, so this effect runs first and
  // claims the pending doc before ConversationComposer's own effect can. The
  // key is removed immediately so ConversationComposer finds nothing and
  // returns. With the doc in NewHome's attachedDocs, handleSend stores it in
  // amplify_pending_docs, and ConversationViewShell.tryInject PATH A picks it
  // up and sends it with the user's first message.
  //
  // IMPORTANT: createUIAttachmentFromDoc computes previewState='unsupported'
  // for library docs because doc.data=null (no local bytes).
  // createLibraryUIAttachment overrides that to 'pending' and
  // hydrateLibraryAttachmentPreview resolves it — the same path used by the
  // library preview panel.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const raw = sessionStorage.getItem('amplify_pending_library_doc');
    if (!raw) return;

    let doc: AttachedDocument;
    try {
      doc = JSON.parse(raw) as AttachedDocument;
      if (!doc?.id || !doc.key) return;
    } catch {
      sessionStorage.removeItem('amplify_pending_library_doc');
      return;
    }

    sessionStorage.removeItem('amplify_pending_library_doc');
    setAttachedDocs([doc]);

    // Show the card immediately with a 'pending' spinner while the preview
    // data is fetched; the card face updates once the download resolves.
    setUIAttachments([createLibraryUIAttachment(doc)]);

    // NOTE: we intentionally do NOT gate state updates on a `cancelled` flag
    // here.  React 18's reactStrictMode (enabled in next.config.js) double-
    // invokes effects in development: it runs effect → cleanup → effect again.
    // The cleanup sets cancelled=true and the second run finds the sessionStorage
    // key already gone and returns early.  When the async fetch from the first
    // run finally completes, a cancelled check would bail out and leave the
    // attachment card showing the spinner forever.
    //
    // Instead, we always apply the state update (React 18 silently ignores
    // setState on genuinely unmounted components) and use the cleanup function
    // solely for object-URL memory management.
    void hydrateLibraryAttachmentPreview(doc, {
      patch: patchUIAttachment,
      onObjectUrl: rememberObjectUrl,
    });

    return () => {
      // Only use the cleanup for object-URL memory management.
      // In Strict Mode dev the cleanup fires between effect double-invocations
      // while the component is still alive; at that point the fetch is usually
      // still in-flight so thumbUrlsRef.current[doc.id] is empty and nothing
      // is revoked.  The URL stored by the completed fetch will be cleaned up
      // when the component genuinely unmounts (user sends first message).
      const objectUrl = thumbUrlsRef.current[doc.id];
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        delete thumbUrlsRef.current[doc.id];
      }
    };
    // Empty deps: run once per mount. NewHome re-mounts on each page
    // transition (library → landing), so a fresh effect runs each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Core helper: generate thumbUrl, stash it, then hand the file to handleFile.
   * Called from both the file-input handler and the image-paste handler.
   */
  const addFileToRail = useCallback((file: File) => {
    // We need a stable id to link the thumbUrl → addDocument callback.
    // handleFile generates its own uuid; we can't know it in advance.
    // So we generate the thumbUrl lazily inside addDocument via thumbUrlsRef,
    // keyed by a "pending" entry we match by filename+size when addDocument fires.
    // Simpler approach: wrap addDocument to intercept the first call for this file.
    let intercepted = false;
    const wrappedAdd = (doc: AttachedDocument) => {
      if (!intercepted) {
        intercepted = true;
        const thumbUrl = makethumbUrl(file);
        if (thumbUrl) thumbUrlsRef.current[doc.id] = thumbUrl;
        originalFilesRef.current[doc.id] = file; // kept so a failed upload can be retried
      }
      addDocument(doc);
    };
    handleFile(
      file, wrappedAdd, handleUploadProgress, handleSetKey, handleSetMetadata,
      () => {}, featureFlags.uploadDocuments ?? false, undefined, false, {}, [],
      undefined, handleUploadFailed, handleUploadStage,
    );
  }, [addDocument, handleUploadProgress, handleSetKey, handleSetMetadata, handleUploadFailed, handleUploadStage, featureFlags.uploadDocuments]);

  /** Retry a failed upload: drop the failed card and re-submit the original file. */
  const handleRetryAttachment = (id: string) => {
    const file = originalFilesRef.current[id];
    if (!file) return;
    delete originalFilesRef.current[id];
    handleRemoveAttachment(id);
    addFileToRail(file);
  };

  /**
   * Intake for a batch of files, from the picker or from a drop onto the pane.
   * Validates first so an unsupported file is refused with a reason instead of
   * silently failing during upload; .zip is expanded into its member files.
   */
  const intakeFiles = useCallback((files: File[]) => {
    files.forEach((file) => {
      if (getFileExtension(file.name) === 'zip') {
        processDragDropFiles([file], {
          disallowedExtensions: COMMON_DISALLOWED_FILE_EXTENSIONS,
          onAttach: addDocument,
          onUploadProgress: handleUploadProgress,
          onSetKey: handleSetKey,
          onSetMetadata: handleSetMetadata,
          onSetAbortController: () => {},
          statsService,
          featureFlags,
          uploadDocuments: featureFlags.uploadDocuments ?? false,
          groupId: undefined,
          props: {},
        });
        return;
      }
      const validation = validateFile(file, {
        disallowedExtensions: COMMON_DISALLOWED_FILE_EXTENSIONS,
      });
      if (!validation.isValid) {
        toast.error(validation.errorMessage || `${file.name} can't be attached.`);
        return;
      }
      statsService.attachFileEvent(file, featureFlags.uploadDocuments ?? false);
      addFileToRail(file);
    });
  }, [addDocument, addFileToRail, featureFlags, handleSetKey, handleSetMetadata,
      handleUploadProgress, statsService]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files?.length) return;
    intakeFiles(Array.from(e.target.files));
    e.target.value = '';
  };

  const { active: isFileDragOver, dropHandlers } = useFileDropTarget({
    onFiles: intakeFiles,
    disabled: !featureFlags.uploadDocuments,
  });

  // Large-paste → attachment card (spec §6)
  const handleLargePaste = useCallback((text: string) => {
    const pasteAttachment = createPasteAttachment(text);
    setUIAttachments((prev) => [...prev, pasteAttachment]);
    // Pastes don't have a backing doc — we'll send the fullText via sessionStorage
  }, []);

  const [selectedActions, setSelectedActions] = useState<SelectedAction[]>([]);
  const savedContext = useSavedChatContext(page === 'chat' ? selectedConversation : null, handleUpdateSelectedConversation);
  const [actionsDialog, setActionsDialog] = useState<'browse' | 'configure' | null>(null);
  useEffect(() => {
    if (page === 'chat' && sessionStorage.getItem(NEW_CHAT_ACTIONS_KEY)) {
      sessionStorage.removeItem(NEW_CHAT_ACTIONS_KEY);
      setActionsDialog('browse');
    }
  }, [page, selectedConversation?.id]);
  const [draftChatTools, setDraftChatTools] = useState<ManualChatTool[]>([]);
  const draftConversation = page === 'chat' ? selectedConversation : null;
  const selectedChatTools = draftConversation ? getConversationChatTools(draftConversation) : draftChatTools;
  const toggleChatTool = (tool: ManualChatTool) => {
    if (draftConversation) {
      handleUpdateSelectedConversation(withConversationChatTools(draftConversation, toggleManualChatTool(selectedChatTools, tool)));
    } else {
      setDraftChatTools((current) => toggleManualChatTool(current, tool));
    }
  };
  const selectedActionsRef = useRef(selectedActions);
  selectedActionsRef.current = selectedActions;
  // A chat carries a workflow OR connector actions, never both: attaching one detaches the other.
  // (Home keeps the actions in state until send, so only the workflow touches the conversation here.)
  const updateSelectedWorkflow = useCallback((workflow: ConversationWorkflow | null) => {
    if (workflow && selectedActionsRef.current.length > 0) {
      selectedActionsRef.current = [];
      setSelectedActions([]);
    }
    selectedWorkflowRef.current = workflow;
    setSelectedWorkflow(workflow);
    if (selectedConversation) handleUpdateSelectedConversation(withConversationWorkflow(selectedConversation, workflow));
  }, [handleUpdateSelectedConversation, selectedConversation]);
  const updateSelectedActions = useCallback((actions: SelectedAction[]) => {
    selectedActionsRef.current = actions;
    setSelectedActions(actions);
    if (actions.length > 0 && selectedWorkflowRef.current) {
      updateSelectedWorkflow(null);
    }
  }, [updateSelectedWorkflow]);


  // ── Send ──────────────────────────────────────────────────────────────────
  const sendWithActions = (selectedActions: SelectedAction[], markdown = '') => {
    const trimmed = markdown.trim();
    const readyAttachments = uiAttachments.filter((a) => a.status !== 'failed');
    if (!trimmed && readyAttachments.length === 0) return;
    const contextBlock = savedContext.getBlockReason();
    if (contextBlock) {
      toast.error(contextBlock);
      return false;
    }
    // Enter calls this directly, bypassing the Send button's canSend gate. An
    // attachment's S3 key exists before its upload finishes, so sending now would
    // reference a file that isn't in S3 yet (the backend then hits NoSuchKey and
    // the model never sees the image). Hold the draft instead.
    if (uiAttachments.some((a) => a.status === 'uploading')) {
      toast.error('Please wait for attachments to finish uploading.');
      return false; // RichComposer keeps the draft only on an explicit false
    }
    if (uiAttachments.some((a) => a.status === 'failed')) {
      toast.error('An attachment failed to upload. Retry or remove it to send.');
      return false;
    }
    // Another chat is still answering: keep the draft and ask the user to wait.
    if (blockIfOtherChatGenerating(selectedConversation?.id)) return false; // RichComposer keeps the draft only on an explicit false
    // Halloween: bats burst from the composer and sweep over the transition to
    // the chat view. Fire-and-forget on document.body — never delays the send.
    if (isHalloween && batSwarmOn) releaseBatSwarm();
    // Thanksgiving: a gust of leaves (and a hurrying turkey) sweeps over the same transition.
    if (isThanksgiving && leafGustOn) releaseLeafGust();
    // Christmas: a snowball is thrown at the screen and slides down it over the same transition.
    if (isChristmas && snowballOn) releaseSnowball();
    const pastedAttachments = readyAttachments.filter((a) => a.kind === 'paste');
    const pastedMessage = buildPastedTextMessage(trimmed, pastedAttachments);
    // Docs whose S3 upload finished (doc.key set by handleFile's onSetKey).
    // Same filter ConversationViewShell's PATH A applies, so both sides agree
    // on whether this send travels with documents.
    const docsWithKeys = attachedDocs.filter((d) => !!d.key);
    statsService.trackEvent('Message Sent', {
      'Source': 'landing',
      'Is New Conversation': true,
      'Model Id': selectedModelId || 'default',
      'Effort': selectedEffort,
      'Message Characters': trimmed.length,
      'Attachment Count': readyAttachments.length,
      'Has Pasted Text': pastedAttachments.length > 0,
      'Connector Action Count': selectedActions.length,
      'Has Assistant': !!activeAssistant,
    });
    if (typeof window !== 'undefined') {
      if (trimmed) sessionStorage.setItem('amplify_pending_message', trimmed);
      if (attachedDocs.length > 0)
        sessionStorage.setItem('amplify_pending_docs', JSON.stringify(attachedDocs));
      if (selectedModelId)
        sessionStorage.setItem('amplify_pending_model_id', selectedModelId);
      // NOTE: effort is NOT bridged through sessionStorage. Nothing reads such a
      // key — the only channel is `conversation.data.reasoningLevel`, set in the
      // handleNewConversation call below. (`amplify_pending_model_id` is likewise
      // only consumed as a hint; the model itself travels in that same call.)
      if (selectedActions.length > 0) {
        sessionStorage.setItem('amplify_pending_actions', JSON.stringify(selectedActions));
      } else {
        sessionStorage.removeItem('amplify_pending_actions');
      }
    }
    // ── Optimistic first message (Phase 66 + sidebar-immediate fix) ────────
    //
    // BUG 1: sending a prompt WITH an attachment as the very first message left
    // the chat view blank for ~1s before the prompt appeared.
    //
    // ROOT CAUSE: Chat.tsx renders the transcript ONLY when
    // selectedConversation.messages.length > 0; at 0 messages it renders the
    // old empty-conversation panel (#overflowScroll), which the new UI hides
    // (conversation-view.css "Phase 38 Bug 2"). So for as long as the new
    // conversation has no messages, the chat area is *genuinely empty* — the
    // blank window is exactly the gap between this view switch and the user
    // message landing in state. Text-only sends go through
    // ConversationViewShell PATH B, which waits for ChatInput's DOM and then
    // clicks send, so Chat is already mounted and the message lands almost
    // with the switch. Attachment sends take PATH A, which fires
    // useSendService().handleSend() from the shell's *mount* effect — the
    // message can only land a full render of the freshly-keyed Chat tree
    // later, and that render is what the user sees as a blank chat.
    //
    // FIX: put the user message into the conversation at creation time, in the
    // same batched update as the view switch, so Chat's first commit already
    // paints the prompt and its attachment cards. The shell then sends this
    // exact message with deleteCount:1 (pop + re-append the same id), so the
    // transcript never shows a duplicate and never blanks.
    //
    // BUG 2: the new conversation did not appear in the sidebar until the first
    // message was processed by Chat.tsx (~160ms delay for text-only sends). The
    // sidebar filters out blank placeholder conversations
    // (isBlankPlaceholderConversation), so a conversation with messages:[] is
    // hidden until the bridge injects the message. With the optimistic message
    // seeded here, messages.length > 0 immediately → the conversation appears
    // in the sidebar as soon as the prompt is sent.
    //
    // Extended to ALL sends (text-only included). Text-only sends now go
    // through ConversationViewShell PATH A (deleteCount:1) just like attachment
    // sends, because `optimistic` is set. PATH B is still available as the
    // fallback for sends that somehow lack an optimistic message.
    let optimisticMessage: Message | null = null;
    if (typeof window !== 'undefined' && (trimmed || docsWithKeys.length > 0 || pastedAttachments.length > 0)) {
      const seeded: Message = newMessage({
        role: 'user',
        content: pastedMessage.content || ' ',
        label: pastedMessage.label || undefined,
        type: MessageType.PROMPT,
        data: {
          ...pastedMessage.data,
          dataSources: docsWithKeys.map((d) => ({
            id: d.key!.includes('://') ? d.key! : `s3://${d.key!}`,
            type: d.type,
            name: d.name || '',
            metadata: d.metadata || {},
          })),
        },
      });
      // Stamp the active assistant onto the seeded message. The shell re-applies
      // it before sending, but the copy that lands in state at creation time is
      // also what `useConversationAssistant` derives the chip from — without this
      // the brand-new conversation looks assistant-less for one render.
      optimisticMessage = activeAssistant
        ? setAssistantInMsg(seeded, activeAssistant)
        : seeded;
      // The shell matches this id against the last message in state to know the
      // prompt is already rendered and must be sent with deleteCount:1.
      sessionStorage.setItem('amplify_pending_message_id', seeded.id);
    } else if (typeof window !== 'undefined') {
      // No seeded message this time — make sure an id left over from an
      // abandoned send can never be matched against a later conversation.
      sessionStorage.removeItem('amplify_pending_message_id');
    }
    // Bug fix (Phase 27): belt-and-suspenders guard — tells home.tsx a send is
    // already in flight for the about-to-be-created conversation so it doesn't
    // flash NewHome/landing page during the creation window.  The optimistic
    // message now seeds `messages.length > 0` immediately for all send paths,
    // which prevents the flash on its own; this event is kept as a failsafe.
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('amplifyNewConversationSendPending'));
    }
    // ── Reuse pre-created conversation when on the chat page ─────────────────
    //
    // When the user picks an assistant from the gallery (or clicks New Chat in
    // the sidebar), home.tsx creates a blank conversation and navigates to
    // page='chat'. NewHome is shown because messages.length === 0. If we called
    // handleNewConversation here we would create a SECOND conversation and the
    // first one (the "Chat with …" entry) would be left orphaned in the sidebar.
    //
    // Instead, skip handleNewConversation and let the ConversationViewShell that
    // is already mounted (but hidden) for the existing conversation pick up the
    // sessionStorage keys written above — its tryInject bridge fires ≤150ms
    // later and routes the message via PATH A (attachments) or PATH B (text).
    //
    // Only applies when page='chat'. On page='home' there is no pre-created
    // conversation and we always need to create one.
    if (page === 'chat' && selectedConversation) {
      // ── Build the fully-updated conversation in one pass ─────────────────
      //
      // WHY NOT handleUpdateConversation (the obvious choice):
      // handleUpdateConversation is async — it awaits getCompleteConversation(),
      // which returns `selectedConversation` from the HOME.TSX CLOSURE (i.e. the
      // stale object with the admin's default model), not from convBase.  Every
      // call dispatches `{ ...OLD_CONV, [key]: value }`, so the last async
      // dispatch (data or prompt) overwrites the model update with gpt-5.6 Luna.
      //
      // handleUpdateSelectedConversation is SYNCHRONOUS and uses the conversation
      // object we hand it directly — one call, no stale closure, no race.
      let convBase = selectedConversation;

      // Name: reset to sentinel so Chat.tsx's auto-rename fires after the first
      // AI reply (it only triggers on the exact string 'New Conversation').
      if (convBase.name !== 'New Conversation') {
        convBase = { ...convBase, name: 'New Conversation' };
      }

      // Model: apply the user's landing-page selection.
      if (selectedModelId && availableModels[selectedModelId] && convBase.model?.id !== selectedModelId) {
        convBase = { ...convBase, model: availableModels[selectedModelId] };
      }

      // Effort: write to data.reasoningLevel — the only field useChatSendService
      // reads (§31). Preserve other conversation metadata. The connector selection
      // is conversation-scoped too, so the already-mounted composer can retain it
      // after the one-shot pending-message bridge is cleared.
      convBase = {
        ...convBase,
        data: {
          ...convBase.data,
          reasoningLevel: selectedEffort,
          [CONVERSATION_CONNECTOR_ACTIONS_KEY]: selectedActions,
          nuiSkillIds: selectedSkillIdsRef.current,
          nuiSkillSelectionMode: 'manual',
          ...(selectedWorkflowRef.current ? { [CONVERSATION_WORKFLOW_KEY]: selectedWorkflowRef.current } : {}),
        },
      };
      // A workflow detached on the landing page must not linger on the stored conversation.
      if (!selectedWorkflowRef.current) delete (convBase.data as Record<string, unknown>)[CONVERSATION_WORKFLOW_KEY];

      // Output-token ceiling for the first send: useChatSendService falls back to
      // half the model limit when the conversation has none, and the composer's
      // sync (useOutputTokenBudget) can land after that first send starts.
      const firstTurnMaxTokens = maxTokensForRequest({
        model: convBase.model,
        conversationEffort: selectedEffort,
        assistantData: activeAssistant?.definition?.data,
        availableModels,
      });
      if (firstTurnMaxTokens !== undefined) {
        convBase = { ...convBase, maxTokens: firstTurnMaxTokens };
      }
      // No temperature control exists in the new UI: start from the default, not the last chat's.
      convBase = { ...convBase, temperature: DEFAULT_TEMPERATURE };

      // System prompt: apply any active custom instruction.
      const customPrompt = buildPromptWithInstruction(DEFAULT_SYSTEM_PROMPT);
      if (convBase.prompt !== customPrompt) {
        convBase = { ...convBase, prompt: customPrompt };
      }

      // Optimistic first message: seed the transcript so Chat.tsx paints the
      // prompt immediately (§66), and ConversationViewShell PATH A sends it with
      // deleteCount:1 so the transcript never shows a duplicate.
      if (optimisticMessage) {
        convBase = { ...convBase, messages: [optimisticMessage] };
      }

      // One synchronous call: persists to localStorage/server AND dispatches
      // { field: 'selectedConversation', value: convBase } atomically.
      // ConversationComposer's sync effects on model.id and data.reasoningLevel
      // will immediately see the user's landing-page choices.
      handleUpdateSelectedConversation(withConversationChatTools(convBase, selectedChatTools));

      composerRef.current?.clear();
      composerDraft.discard();
      setHasContent(false);
      setAttachedDocs([]);
      setUIAttachments([]);
      Object.values(thumbUrlsRef.current).forEach((u) => URL.revokeObjectURL(u));
      thumbUrlsRef.current = {};
      return;
    }
    handleNewConversation(withConversationChatTools({
      ...savedContext.draft,
      prompt: buildPromptWithInstruction(DEFAULT_SYSTEM_PROMPT),
      ...(selectedModelId && availableModels[selectedModelId]
        ? { model: availableModels[selectedModelId] }
        : {}),
      // Reasoning effort has no per-request field — useChatSendService reads it
      // off `selectedConversation.data?.reasoningLevel` (:629-644) and turns it
      // into `options.reasoningLevel` / `disableReasoning`. Set it here or the
      // picker is decorative and the backend applies its own default.
      data: {
        ...savedContext.draft.data,
        reasoningLevel: selectedEffort,
        [CONVERSATION_CONNECTOR_ACTIONS_KEY]: selectedActions,
        ...(selectedWorkflowRef.current ? { [CONVERSATION_WORKFLOW_KEY]: selectedWorkflowRef.current } : {}),
      },
      ...(optimisticMessage ? { messages: [optimisticMessage] } : {}),
      temperature: DEFAULT_TEMPERATURE,
      // First-send output-token ceiling (see the same note on the branch above).
      ...(() => {
        const maxTokens = maxTokensForRequest({
          model: selectedModelId ? availableModels[selectedModelId] : undefined,
          conversationEffort: selectedEffort,
          assistantData: activeAssistant?.definition?.data,
          availableModels,
        });
        return maxTokens !== undefined ? { maxTokens } : {};
      })(),
      // MUST be passed: handleNewConversation unconditionally dispatches
      // `selectedAssistant = paramAssistant ?? DEFAULT_ASSISTANT`, so omitting it
      // silently detaches the assistant the user tagged on this composer — the
      // chip disappeared and the first message was sent as a plain chat.
      ...(activeAssistant ? { assistant: activeAssistant } : {}),
    }, selectedChatTools));
    setDraftChatTools([]);
    savedContext.clearDraft();
    composerRef.current?.clear();
    composerDraft.discard();
    setHasContent(false);
    setAttachedDocs([]);
    setUIAttachments([]);
    // Revoke all thumbnail object-URLs
    Object.values(thumbUrlsRef.current).forEach((u) => URL.revokeObjectURL(u));
    thumbUrlsRef.current = {};
  };
  const handleSend = useChatActionSendGate(selectedActions, selectedConversation?.id, () => composerRef.current?.getValue(), sendWithActions);

  // Send enabled when text OR at least one ready attachment (spec §1)
  const allUploaded = uiAttachments.every(
    (a) => a.status !== 'uploading',
  );
  const canSend = (hasContent || uiAttachments.some((a) => a.status === 'ready')) && allUploaded;
  const savedContextBlock = savedContext.getBlockReason();

  // Wire openNewUISettingsSection event (dispatched by AttachMenu connectors/skills)
  useEffect(() => {
    const handler = (e: Event) => {
      const section = (e as CustomEvent).detail?.section;
      if (section) {
        window.dispatchEvent(new CustomEvent('openSettingsSection', { detail: { section } }));
      }
    };
    window.addEventListener('openNewUISettingsSection', handler);
    return () => window.removeEventListener('openNewUISettingsSection', handler);
  }, []);

  return (
    <div
      // min-h-0 + overflow-y-auto: the pane is sized by the flex shell (i.e. the
      // space left under the announcement banner). If the composer ever can't fit
      // even after shrinking, the pane scrolls rather than clipping the toolbar.
      ref={paneRef}
      className={`relative flex-1 min-h-0 flex flex-col items-center justify-start bg-[--bg-app] overflow-x-hidden overflow-y-auto${isHalloween ? ' hw-active' : ''}${isThanksgiving ? ' tg-active' : ''}${isChristmas ? ' xm-active' : ''}`}
      style={{ fontFamily: 'Inter, sans-serif' }}
      {...dropHandlers}
    >
      {isHalloween && <HalloweenBackdrop />}
      {/* Visible opt-out — stays while the flag is on, even after the theme is turned off */}
      {halloweenFlag && <SeasonalControls config={HALLOWEEN_CONTROLS} />}
      {isThanksgiving && <ThanksgivingBackdrop />}
      {/* Visible opt-out — stays while the flag is on, even after the theme is turned off */}
      {thanksgivingFlag && <SeasonalControls config={THANKSGIVING_CONTROLS} />}
      {isChristmas && <ChristmasBackdrop />}
      {/* Visible opt-out — stays while the flag is on, even after the theme is turned off */}
      {christmasFlag && <SeasonalControls config={CHRISTMAS_CONTROLS} />}
      {/* Drop anywhere on the landing pane → attaches to the composer */}
      {isFileDragOver && (
        <FileDropOverlay
          label="Drop files to attach"
          hint="They'll be added to your first message"
        />
      )}

      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        className="sr-only"
        multiple
        accept="*"
        onChange={handleFileChange}
      />

      {/* Top spacer — resting size is the original `max(72px, 26vh)` (short
          input looks unchanged). Huge flex-shrink makes it the FIRST thing to
          give way as the composer grows, so the group slides up into the empty
          space before anything else is squeezed. 24px is the minimum top gap. */}
      <div
        aria-hidden="true"
        style={{
          // Thanksgiving's greeting is ~4x taller than the default (turkey + headline +
          // subtitle), so a fixed 26vh offset pushes the group toward the bottom edge.
          // Instead share the leftover space above/below it (see the bottom spacer),
          // keeping the same slight lift above true centre. Still shrinks first.
          // Christmas uses the same centring so its group isn't stranded in the upper third.
          flex: centerGreeting ? '1 1000 0px' : `0 1000 max(72px, 26vh)`,
          minHeight: PANE_EDGE_MARGIN,
        }}
      />

      {/* Content column — flex child that shrinks to the height left in the
          pane (i.e. after the banner). Heading collapses (JS, see fitHeading),
          then the composer card shrinks and its text area scrolls. The card's
          min-height is the floor — past that the pane itself scrolls. */}
      <div
        className="relative z-[1] w-full max-w-[760px] px-6 min-h-0 flex flex-col items-center"
        style={{ flex: '0 1 auto', paddingBottom: PANE_EDGE_MARGIN }}
      >
        {/* Greeting — fades + collapses (150ms) when the input needs the room */}
        <div
          className="grid w-full shrink-0 transition-[grid-template-rows,opacity] duration-150 ease-out motion-reduce:transition-none"
          style={{ gridTemplateRows: headingCollapsed ? '0fr' : '1fr', opacity: headingCollapsed ? 0 : 1 }}
          aria-hidden={headingCollapsed || undefined}
        >
          <div className="min-h-0 overflow-hidden">
            <div ref={headingInnerRef}>
              {isHalloween ? (
                <HalloweenGreeting />
              ) : isThanksgiving ? (
                <ThanksgivingGreeting />
              ) : isChristmas ? (
                <ChristmasGreeting />
              ) : (
                <div className="flex items-center gap-3 mb-8 justify-center">
                  <AmplifyLogo size={40} radius={6} />
                  <h1
                    className="text-[40px] text-[--text-primary] leading-none tracking-[-0.01em] text-center"
                    style={{ fontFamily: '"Newsreader", "Georgia", serif', fontWeight: 400 }}
                  >
                    How can I help?
                  </h1>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Composer box — flex column: rail | textarea | toolbar. Rail is pinned
            above the text area; only the text area scrolls; the toolbar is
            always visible. */}
        <div
          ref={cardRef}
          className="
            new-ui-composer-card
            w-full min-h-0 bg-[--bg-composer] rounded-[14px]
            border border-[--border-subtle]
            focus-within:border-[--border-composer-active]
            transition-colors duration-150
          "
          style={{
            // One inset for the card's content: top, left and right.
            padding: `${COMPOSER_INSET}px ${COMPOSER_INSET}px ${COMPOSER_INSET_BOTTOM}px`,
            display: 'flex',
            flexDirection: 'column',
            flex: '0 1 auto',
            // Floor = chrome + full-height attachment row + up to 3 text lines +
            // toolbar. The row is never squeezed, so below this the pane scrolls
            // instead of the parts overlapping. The text part is min(3 lines, the
            // text's own height), so a short draft leaves no empty space.
            minHeight:
              uiAttachments.length > 0
                ? composerCardMinHeight(attachmentRailHeight(uiAttachments), editorContentH)
                : 110,
          }}
          onClick={() => composerRef.current?.focus()}
        >
          {/* Band 1 — attachment rail (collapses to 0 when empty) */}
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

          {/* Band 2 — Rich composer */}
          <RichComposer
            ref={composerRef}
            onSend={handleSend}
            onChange={(value) => {
              composerDraft.onChange();
              if (value.trim().length > 0) markUserInteraction(); // typing stops the last-chat restore
              setHasContent(value.trim().length > 0);
              scheduleFitHeading();
            }}
            onLargePaste={handleLargePaste}
            onImagePaste={(file) => {
              // Pasted files often arrive with no name or a wrong/empty type.
              void normalizePastedFile(file).then(addFileToRail);
            }}
            placeholder={isHalloween ? HALLOWEEN_PLACEHOLDER : isThanksgiving ? THANKSGIVING_PLACEHOLDER : isChristmas ? CHRISTMAS_PLACEHOLDER : 'Ask anything…'}
            // No fixed cap: the editor grows with its content and is limited only
            // by the space left in the pane (card shrinks → this scrolls). With
            // attachments present keep up to ~3 lines of usable editing room —
            // never more than the text needs, so it adds no empty space.
            editorClassName="overflow-y-auto"
            minVisibleLines={uiAttachments.length > 0 ? 3 : undefined}
            onContentHeightChange={setEditorContentH}
            onScrolledChange={setTextScrolled}
            autoFocus
            hasExternalContent={uiAttachments.some((a) => a.status === 'ready')}
          />

          {/* Band 3 — Toolbar */}
          <div
            ref={toolbarRef}
            className="flex shrink-0 items-center justify-between mt-3"
            style={{ minHeight: 34 }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Left: ⊕ attach menu + active chips */}
            <div className="flex min-w-0 items-center gap-2">
              <AttachMenu
                savedContext={savedContext}
                isNewChat
                onAddFiles={() => fileInputRef.current?.click()}
                onAddFromLibrary={attachLibraryFiles}
                attachedLibraryIds={attachedDocs.map((d) => d.id)}
                onAddIntegrationFile={(file) => addFileToRail(file)}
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

              {/* Active toggle chips */}
              <div className="flex min-w-0 items-center gap-2 overflow-x-auto [scrollbar-width:thin]">
                <AttachMenuChips
                  savedContext={savedContext}
                  assistantName={activeAssistantName}
                  onRemoveAssistant={() => dispatch({ field: 'selectedAssistant', value: DEFAULT_ASSISTANT })}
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

            {/* Right: send button + model picker at the composer edge */}
            <div className="flex shrink-0 items-center gap-2">
              <ModelPicker
                selectedModelId={selectedModelId}
                selectedEffort={selectedEffort}
                onModelChange={(id) => {
                  statsService.trackEvent('Model Changed', { 'Source': 'landing', 'Model Id': id });
                  setSelectedModelId(id);
                }}
                onEffortChange={(effort) => {
                  statsService.trackEvent('Effort Changed', { 'Source': 'landing', 'Effort': effort });
                  setSelectedEffort(effort);
                }}
                isNewChat
                composerRef={composerRef}
                enforcedByAssistant={!!enforcedModelId}
              />

              {canSend && (
                <button
                  type="button"
                  disabled={!!savedContextBlock}
                  className="flex h-[32px] w-[32px] items-center justify-center rounded-[8px] disabled:opacity-50"
                  style={{
                    background: 'var(--accent)',
                    color: 'var(--accent-fg)',
                    cursor: 'pointer',
                  }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { const md = composerRef.current?.getValue() ?? ''; handleSend(md); }}
                  title={savedContextBlock || 'Send (Enter)'}
                  aria-label="Send message"
                >
                  <IconArrowUp size={18} strokeWidth={2.5} />
                </button>
              )}

            </div>
          </div>
        </div>
      </div>

      {/* Bottom spacer — Thanksgiving and Christmas; pairs with the top spacer to centre the group. */}
      {centerGreeting && <div aria-hidden="true" style={{ flex: '1.3 0 0px' }} />}

      {/* Attachment preview overlay */}
      {previewId && (
        <AttachmentPreview
          attachments={uiAttachments}
          initialIndex={uiAttachments.findIndex((a) => a.id === previewId)}
          originRect={previewOriginRect}
          onClose={() => { setPreviewId(null); setPreviewOriginRect(undefined); }}
        />
      )}
    </div>
  );
};

export default NewHome;
