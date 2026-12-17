/**
 * ConversationViewShell — applies new-UI styling and layout over Chat.tsx.
 *
 * Layout: the shell is position:relative; Chat fills the full space via CSS
 * (height:100% overrides Chat's JS-computed height). ConversationHeader and
 * ConversationComposer are absolute overlays on top of Chat.
 *
 * Other responsibilities:
 *   1. Wraps <Chat /> with data-new-ui="true" for CSS scoping
 *   2. Overlays ConversationHeader (hides Chat's old sticky bar via CSS)
 *   3. Renders ConversationComposer as an absolute overlay at bottom
 *   4. Handles pending-message injection from NewHome via sessionStorage
 *      — text-only: injects into #messageChatInputText + clicks #sendMessage
 *      — with docs: calls useSendService().handleSend() directly so that
 *        the already-uploaded AttachedDocuments (which carry doc.key) are
 *        included in the ChatRequest without re-uploading.
 *   5. Renders scroll-to-latest button (spec §6 / defect #7)
 *   6. Renders NewUIMessageActionsLayer (hover copy/edit/read-aloud)
 */
import React, {
  MutableRefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { IconArrowDown } from '@tabler/icons-react';
import { Chat } from '@/components/Chat/Chat';
import { ConversationHeader } from './ConversationHeader';
import { ConversationComposer } from './ConversationComposer';
import { NewUIMessageActionsLayer } from './NewUIMessageActionsLayer';
import { NewUIUserMessageMarkdownLayer } from './NewUIUserMessageMarkdownLayer';
import { NewUITranscriptAttachmentsLayer } from './NewUITranscriptAttachmentsLayer';
import { NewUITranscriptPastedTextLayer } from './NewUITranscriptPastedTextLayer';
import { NewUITranscriptPreviewLayer } from './NewUITranscriptPreviewLayer';
import { NewUISelectionReplyLayer } from './NewUISelectionReplyLayer';
import { NewUISourcesLayer } from './NewUISourcesLayer';
import { NewUIToolStepsLayer } from './NewUIToolStepsLayer';
import { NewUIStatusExitLayer, isInStatusGhost } from './NewUIStatusExitLayer';
import { observeSubtreePerFrame } from './domObserverUtils';
import { ChatStatusIndicator } from './ChatStatusIndicator';
import { NewUITruncationNoticeLayer } from './NewUITruncationNoticeLayer';
import { ArtifactPanelLayer } from './ArtifactPanelLayer';
import { ArtifactSplitterLayer } from './ArtifactSplitterLayer';
import { ArtifactInlineCardLayer } from './ArtifactInlineCardLayer';
import { DocAttachmentLayer } from '@/components/NewUI/docs/DocAttachmentLayer';
import { isDocsEditorEnabled } from '@/components/NewUI/docs/docsFlag';
import { getChatFont } from '@/components/NewUI/shared/userDisplayPrefs';
import HomeContext from '@/components/Home/home.context';
import { FileDropOverlay, useFileDropTarget } from '@/components/NewUI/shared/FileDropZone';
// Imports for the direct-send path (pending docs with S3 keys)
import { useSendService, useStreamingConversationIds, isConversationStreaming, type ChatRequest } from '@/hooks/useChatSendService';
import { newMessage, MessageType } from '@/types/chat';
import { getActivePlugins } from '@/utils/app/plugin';
import { getSettings } from '@/utils/app/settings';
import { setAssistant as setAssistantInMsg } from '@/utils/app/assistants';
import { DEFAULT_ASSISTANT } from '@/types/assistant';
import {
  isRealAssistant,
  useConversationAssistant,
} from '@/components/NewUI/shared/useConversationAssistant';
import {
  getAssistantConfiguredTools,
  mergeConfiguredTools,
  type ConfiguredToolEntry,
} from '@/components/NewUI/shared/assistantConfiguredTools';
import type { SelectedAction } from '@/components/NewUI/shared/AttachMenu';
import { getAttachedArtifacts } from '@/components/NewUI/shared/savedChatContext';
import toast from 'react-hot-toast';
import { CONVERSATION_CONNECTOR_ACTIONS_KEY, getActionBindingIssues, getConfiguredToolsForActions, getConversationConnectorActions } from '@/components/NewUI/shared/conversationConnectorActions';
import {
  nextOpenAtLatestTop,
  OPEN_AT_LATEST_MAX_FRAMES,
  OPEN_AT_LATEST_STABLE_FRAMES,
} from '@/components/NewUI/shared/openAtLatest';
import type { AttachedDocument } from '@/types/attacheddocument';
import { skillSelectionOptions, getConversationSkillSelection } from '@/components/NewUI/shared/conversationSkillSelection';
import { getConversationWorkflow, workflowMessageData } from '@/components/NewUI/shared/conversationWorkflow';

interface ConversationViewShellProps {
  stopConversationRef: MutableRefObject<boolean>;
}

/** Inject value into a React-controlled textarea via native setter trick. */
function setNativeValue(element: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value',
  )?.set;
  if (setter) {
    setter.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

/** Distance from bottom before the jump-to-latest button appears. */
const SCROLL_THRESHOLD = 200;
/** Stable React keys for the portal hosts injected into the classic status markup. */
let statusHostSeq = 0;

/**
 * Height of the ConversationHeader overlay, in px. Used to inset the shell so
 * .chatcontainer starts exactly at the header's bottom edge — keeping the
 * scrollbar track fully visible (not clipped behind the header).
 */
const HEADER_H = 52;

/**
 * Phase 41 Fix 1 / scrollbar-clip fix — where the just-sent prompt is parked,
 * measured from the TOP of .chatcontainer (the scroll container).
 *
 * Spec: ~24px below the top of the scroll area.
 *
 * Previously (before the scrollbar-clip fix) the shell had no top inset, so
 * .chatcontainer started at y=0 of the shell and the header (52px) was an
 * absolute overlay. The padding-top on .chatcontainer was 80px (= 52px header +
 * 24px spec gap + 4px mask buffer) to push content below both the header and the
 * fade ramp.
 *
 * After the fix, the shell has paddingTop:HEADER_H (52px) so .chatcontainer
 * starts at y=52 of the shell — exactly at the header's bottom edge. The
 * chatcontainer padding-top is now 28px (24px spec gap + 4px mask buffer), and
 * the mask fades to full opacity at 28px. We use 28 so that anchoring at 24
 * doesn't leave the top 4px of the bubble inside the fade ramp.
 */
const ANCHOR_TOP_OFFSET = 28;

/**
 * Slack kept between the anchored position and the very bottom of the scroller,
 * so that being parked at the anchor does not read as "at the bottom".
 *
 * Chat.tsx treats "within 30px of the bottom" as at-the-bottom (handleScroll,
 * ~L905-935) and we use the same notion to detect "the user scrolled down to
 * follow the output". If the anchor sat exactly at the scroll maximum, a 1px
 * nudge of the scrollbar would look like a request to follow. 48 > 30.
 */
const ANCHOR_BOTTOM_MARGIN = 48;

/** Chat.tsx's own at-bottom tolerance, so both agree on what "bottom" means. */
const BOTTOM_TOLERANCE = 30;

/**
 * How often, while streaming, we re-assert the scroll freeze and hand reserved
 * room back. Matches Chat.tsx's own 100ms streaming cadence.
 */
const STREAM_TICK_MS = 100;

/**
 * Scroll events dispatched within this window after our own programmatic
 * scroll are ignored, so we don't mistake our own anchor scroll for the user
 * scrolling. Instant scroll dispatches one event on the next frame; the margin
 * covers slower machines / coalesced events.
 */
const PROG_SCROLL_GRACE_MS = 250;

/**
 * Frame budget for the anchor loop (~1s at 60fps). Retrying on frames rather
 * than on a timer is what lets the freeze land before Chat.tsx's own 50ms
 * scroll-to-spacer; see `anchorNewPrompt`.
 */
const ANCHOR_MAX_FRAMES = 60;

/** User bubbles currently in the DOM — how far behind our state Chat.tsx is. */
function countUserMessages(container: HTMLElement) {
  return container.querySelectorAll('.enhanced-chat-message.user-message').length;
}

const ConversationViewShellInner: React.FC<ConversationViewShellProps> = ({
  stopConversationRef,
}) => {
  const {
    state: { messageIsStreaming, selectedConversation, featureFlags, status },
    handleUpdateConversation,
  } = useContext(HomeContext);

  /**
   * Filled in by ConversationComposer with its file intake. Dropping anywhere in
   * the chat pane (transcript included) attaches to the composer, which is where
   * the user would have to put the file anyway.
   */
  const composerAttachFilesRef = useRef<((files: File[]) => void) | null>(null);
  const composerSelectionReplyRef = useRef<
    ((text: string, sourceMessageId?: string) => void) | null
  >(null);
  const { active: isFileDragOver, dropHandlers } = useFileDropTarget({
    onFiles: (files) => composerAttachFilesRef.current?.(files),
    disabled: !featureFlags.uploadDocuments,
  });

  // ── Direct-send service (for pending docs path) ───────────────────────────
  // useSendService is the same hook Chat.tsx uses. We call it here so that
  // when NewHome attached docs (already uploaded to S3) need to travel with
  // the first message, we can include them in the ChatRequest without going
  // through ChatInput's internal documents state (which has no injection API).
  const { handleSend: sendViaService } = useSendService();
  // Keep a ref so the tryInject closure ([] deps) always calls the fresh copy.
  const sendViaServiceRef = useRef(sendViaService);
  useEffect(() => {
    sendViaServiceRef.current = sendViaService;
  }, [sendViaService]);

  // Freshest conversation for the [] -deps tryInject closure and its retries,
  // which would otherwise keep reading the mount-time value.
  const conversationRef = useRef(selectedConversation);
  conversationRef.current = selectedConversation;

  // The assistant this conversation is using — an explicit pick, else the one its
  // template/transcript names. tryInject is a [] -deps closure, so reading
  // `selectedAssistant` there returns the value from the shell's FIRST render. For a
  // "Chat with …" conversation that is still the default assistant: the hook only
  // restores the real one a render later. The first message then went out with no
  // assistantId and no tools — a plain chat. Read this ref instead.
  const { assistant: resolvedAssistant } = useConversationAssistant();
  const resolvedAssistantRef = useRef(resolvedAssistant);
  resolvedAssistantRef.current = resolvedAssistant;

  /**
   * Set when we send a message that was ALREADY in the transcript (the optimistic
   * first prompt NewHome seeds into the new conversation). The anchoring effects
   * below key on "a user message we have not anchored to yet"; without this they
   * would treat such a message as pre-existing history and never freeze
   * Chat.tsx's scroll-to-bottom-spacer, which blanks the view.
   *
   * Carries the conversation id rather than being cleared after one read, so it
   * reads the same on React StrictMode's second (dev-only) effect invocation and
   * still stops applying once the user switches to another conversation.
   */
  const optimisticSendRef = useRef<{
    messageId: string;
    conversationId: string;
  } | null>(null);

  const hasFiredRef = useRef(false);
  const [showJumpBtn, setShowJumpBtn] = useState(false);
  // DOM nodes injected into React-owned markup, each hosting a <ChatStatusIndicator> portal:
  //   loadingHosts  — one per visible PromptStatus card (source="status")
  //   awaitingHost  — the empty-turn row (source="awaiting")
  const [loadingHosts, setLoadingHosts] = useState<HTMLElement[]>([]);
  const [awaitingHost, setAwaitingHost] = useState<HTMLElement | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);

  // ── "Stopped Before Completing." indicator ───────────────────────────────
  // Tracks which message element was cut short by the user clicking Stop.
  // targetRole: 'assistant' when stopped mid-stream (a partial response exists);
  //             'user' when stopped during the sending phase (no response yet).
  // The span is injected as a sibling AFTER the target .enhanced-chat-message
  // element (not inside it) to avoid overlapping the absolutely-positioned
  // hover action row that lives in the message's reserved padding-bottom.
  // Persists across subsequent sends; cleared only when regenerated or conv changes.
  const [stoppedInfo, setStoppedInfo] = useState<{
    conversationId: string;
    /** 'assistant' | 'user' — which role's DOM list to index into */
    targetRole: 'assistant' | 'user';
    /** 0-based index into querySelectorAll('.enhanced-chat-message.[role]-message') */
    targetDomIndex: number;
    /** Total messages.length at stop time — used to detect edit/resend trimming. */
    messageCount: number;
    /** Content of the stopped message — used to detect regeneration (assistant only). */
    messageContent: string;
  } | null>(null);
  const stoppedInfoRef = useRef(stoppedInfo);
  stoppedInfoRef.current = stoppedInfo;
  const messageIsStreamingRef = useRef(messageIsStreaming);
  messageIsStreamingRef.current = messageIsStreaming;

  // ── Issue 1: "Waiting for response" pending indicator ─────────────────────
  //
  // ROOT CAUSE (verified by reading hooks/useChatSendService.ts):
  // `messageIsStreaming` is dispatched TRUE at line 295 — at SEND time, batched
  // with the `selectedConversation` update at line 289, BEFORE the API call is
  // even made. It does NOT mean "tokens are arriving".
  //
  // So the blank window is precisely: messageIsStreaming === true, but the
  // assistant message has not been appended yet (last message is still the
  // user's). During that window:
  //   - ChatLoader IS mounted (Chat.tsx renders it on `loading`), but its dot is
  //     hidden by our own Phase 43 Fix 1b CSS ([data-streaming="true"] …
  //     .motion-safe:animate-pulse motion-reduce:animate-none { visibility: hidden }).
  //   - PromptStatus has NOT mounted — it renders inside the last message's
  //     assistant-message wrapper, which doesn't exist yet, and needs status
  //     events that haven't arrived.
  // Result: nothing visible. That is the bug.
  //
  // CORRECT CONDITION: streaming has begun AND no assistant turn exists yet.
  // `lastMessage.role === 'user'` is exactly that test, and it also makes the
  // `sentThisTurn` guard from the previous attempt unnecessary:
  //   - Historical conversations ending in a user message: messageIsStreaming is
  //     false → no indicator. No false positive.
  //   - The 5 other places that dispatch messageIsStreaming true for automatic
  //     follow-up work (PromptHighlightedText, AutoArtifactBlock, AutonomousBlock,
  //     InvokeBlock) all run with an assistant message already present, so
  //     lastMessage.role is 'assistant' → no indicator.
  //
  // Handoff: the moment the assistant message is appended, lastMessage.role
  // becomes 'assistant', this attribute clears, and PromptStatus's breathing dot
  // takes over. Both use var(--accent), so the transition is seamless.
  //
  // IMPLEMENTATION: rather than injecting a new DOM node into `.chatcontainer`
  // (whose children React owns), we re-reveal the dot on the ChatLoader element
  // that Chat.tsx ALREADY mounts for exactly this window — verified:
  // `loading` is dispatched true at useChatSendService.ts:294 (send) and false at
  // :801 (HTTP response body received), and Chat.tsx renders
  // `{loading && <ChatLoader/>}` at :1741. That element is already column-aligned
  // (Phase 38/39) and its dot is already styled as an accent breathing dot
  // (Phase 27), reduced-motion gated. Our Phase 43 Fix 1b rule was the only thing
  // hiding it. So this is a one-attribute CSS unhide — no DOM injection, no
  // alignment work, nothing to keep in sync.
  const messages = selectedConversation?.messages ?? [];
  const lastMessage = messages[messages.length - 1];

  const showPendingIndicator =
    messageIsStreaming && lastMessage?.role === 'user';

  useEffect(() => {
    if (!shellRef.current) return;
    if (showPendingIndicator) {
      shellRef.current.setAttribute('data-awaiting-first-token', 'true');
    } else {
      shellRef.current.removeAttribute('data-awaiting-first-token');
    }
  }, [showPendingIndicator]);

  // ── "Thinking…" while an assistant turn exists but has no text yet ───────
  //
  // Gap this covers: the assistant message exists (so the "Sending…" indicator
  // above is off), but no PromptStatus card is visible and no answer text has
  // arrived. The main case is connector/agent runs: once the agent finishes, the
  // agent-result handler in utils/app/agent.ts clears `status` as soon as the
  // final-answer request returns its response headers, before the first token.
  // With a large tool log as input, the time to first token can be long.
  // The old UI's only loader for that window is <l-ping>, which the new UI hides.
  // Left as is, the user sees just the "Reasoning / Actions" dropdown and assumes
  // the response is finished.
  //
  // The visibility test matches PromptingStatusDisplay's own filter, so this
  // indicator only shows when PromptStatus would render nothing (no double dot).
  const hasVisibleStatus = (status ?? []).some((s) => s?.inProgress || s?.sticky);
  const lastAssistantIsEmpty =
    lastMessage?.role === 'assistant' &&
    !lastMessage?.data?.actionResult &&
    (typeof lastMessage.content !== 'string' || lastMessage.content.trim() === '');
  const showAwaitingAnswer = messageIsStreaming && lastAssistantIsEmpty && !hasVisibleStatus;

  useEffect(() => {
    const INDICATOR_CLASS = 'new-ui-awaiting-answer';
    // NewUIStatusExitLayer leaves a clone of a removed indicator behind (same class). Those are
    // not ours: adopting or removing one re-triggers the exit layer, which clones again — a
    // synchronous mutation loop that freezes the tab.
    const liveIndicators = () =>
      Array.from(document.querySelectorAll<HTMLElement>(`.${INDICATOR_CLASS}`)).filter(
        (el) => !isInStatusGhost(el),
      );
    const removeAll = () => {
      liveIndicators().forEach((el) => el.remove());
      setAwaitingHost(null);
    };

    if (!showAwaitingAnswer) {
      removeAll();
      return;
    }

    // Place it at the top of the LAST assistant message's #chatHover, which is
    // where PromptStatus sat a moment ago and where the answer text will appear.
    // The transcript DOM can be one commit behind state (§35), so this re-checks
    // the target on every mutation and moves the node if a newer turn mounted.
    const inject = () => {
      const assistants = document.querySelectorAll<HTMLElement>(
        '[data-new-ui="true"] .enhanced-chat-message.assistant-message',
      );
      const target = assistants[assistants.length - 1];
      const host = target?.querySelector<HTMLElement>('#chatHover') ?? target;
      if (!host) return;
      const existing = liveIndicators()[0];
      if (existing && existing.parentElement === host) return;
      existing?.remove();
      const el = document.createElement('div');
      el.className = INDICATOR_CLASS;
      // aria-hidden: the sr-only live region at the end of the shell announces it.
      el.setAttribute('aria-hidden', 'true');
      host.prepend(el);
      setAwaitingHost(el);
    };

    let observer: MutationObserver | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const startObserving = () => {
      const chatContainer = document.querySelector('.chatcontainer');
      if (!chatContainer) {
        retryTimer = setTimeout(startObserving, 300);
        return;
      }
      inject();
      observer = new MutationObserver(inject);
      observer.observe(chatContainer, { childList: true, subtree: true });
    };
    startObserving();

    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      observer?.disconnect();
      removeAll();
    };
  }, [showAwaitingAnswer]);

  // ── "Stopped Before Completing." — detect stop events ────────────────────
  //
  // ChatInput.tsx fires 'killChatRequest' or 'killArtifactRequest' on window
  // immediately before resetting messageIsStreaming, so both events fire while
  // streaming is still logically true. We capture the current conversation and
  // the target element:
  //   - If an assistant message exists → target the last assistant message
  //     (stopped mid-stream case)
  //   - Otherwise → target the last user message (sending-phase stop: no
  //     response was ever received)
  useEffect(() => {
    const onKill = () => {
      if (!messageIsStreamingRef.current) return;
      const conv = conversationRef.current;
      if (!conv) return;
      const msgs = conv.messages ?? [];
      if (!msgs.length) return;

      // Find the last assistant message (streaming stop)
      let targetIdx = -1;
      let targetRole: 'assistant' | 'user' = 'assistant';
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].role === 'assistant') { targetIdx = i; break; }
      }

      // Sending-phase stop: no assistant message yet → use last user message
      if (targetIdx === -1) {
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i].role === 'user') { targetIdx = i; targetRole = 'user'; break; }
        }
      }
      if (targetIdx === -1) return;

      // 0-based DOM index among elements of the same role
      let targetDomIndex = 0;
      for (let i = 0; i < targetIdx; i++) {
        if (msgs[i].role === targetRole) targetDomIndex++;
      }

      setStoppedInfo({
        conversationId: conv.id,
        targetRole,
        targetDomIndex,
        messageCount: msgs.length,
        messageContent: typeof msgs[targetIdx].content === 'string'
          ? (msgs[targetIdx].content as string)
          : '',
      });
    };

    window.addEventListener('killChatRequest', onKill);
    window.addEventListener('killArtifactRequest', onKill);
    return () => {
      window.removeEventListener('killChatRequest', onKill);
      window.removeEventListener('killArtifactRequest', onKill);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── "Stopped Before Completing." — clear when regenerated / conv changes ──
  //
  // Assistant-stop: clear when messages trimmed below stopped point (edit+resend)
  //   or when the stopped message's content changes (regenerated in place).
  // User-stop (sending phase): clear when message count changes at all — either
  //   a response arrived (count grew) or the message was edited/removed (shrank).
  useEffect(() => {
    if (!stoppedInfo) return;
    const conv = selectedConversation;
    if (!conv) { setStoppedInfo(null); return; }

    if (conv.id !== stoppedInfo.conversationId) {
      setStoppedInfo(null);
      return;
    }

    const msgs = conv.messages ?? [];

    if (stoppedInfo.targetRole === 'user') {
      // Any change in message count means either a response arrived or was removed
      if (msgs.length !== stoppedInfo.messageCount) {
        setStoppedInfo(null);
      }
      return;
    }

    // Assistant-stop
    if (msgs.length < stoppedInfo.messageCount) {
      setStoppedInfo(null);
      return;
    }
    const stoppedMsgInState = msgs[stoppedInfo.messageCount - 1];
    if (
      stoppedMsgInState &&
      typeof stoppedMsgInState.content === 'string' &&
      stoppedMsgInState.content !== stoppedInfo.messageContent
    ) {
      setStoppedInfo(null);
    }
  }, [selectedConversation?.id, selectedConversation?.messages, stoppedInfo]);

  // ── "Stopped Before Completing." — DOM injection ─────────────────────────
  //
  // When stoppedInfo is set (and not streaming), append a
  // <span class="new-ui-stopped-text" aria-hidden="true"> to the end of the
  // target assistant message element. A MutationObserver re-injects the span
  // if React re-renders removed it, and removes it when stoppedInfo is cleared
  // or streaming resumes.
  //
  // The span is appended as a last child of the .enhanced-chat-message element
  // (same pattern as .new-ui-loading-text inside PromptStatus). CSS gives it
  // display:block so it appears on its own line below the message content.
  useEffect(() => {
    const STOPPED_CLASS = 'new-ui-stopped-text';

    const removeAll = () => {
      document.querySelectorAll<HTMLElement>(`.${STOPPED_CLASS}`).forEach((el) => el.remove());
    };

    if (!stoppedInfo || messageIsStreaming) {
      removeAll();
      return;
    }

    const inject = () => {
      // If we already have a live span, nothing to do
      if (document.querySelector(`.${STOPPED_CLASS}`)) return;

      const cssRole = stoppedInfo.targetRole === 'assistant' ? 'assistant-message' : 'user-message';
      const elements = document.querySelectorAll<HTMLElement>(
        `[data-new-ui="true"] .enhanced-chat-message.${cssRole}`,
      );
      const target = elements[stoppedInfo.targetDomIndex];
      if (!target) return;

      const span = document.createElement('span');
      span.className = STOPPED_CLASS;
      span.setAttribute('aria-hidden', 'true');
      span.setAttribute('data-role', stoppedInfo.targetRole);

      if (stoppedInfo.targetRole === 'assistant') {
        // Append INSIDE #chatHover (the response content block). This is the key
        // to correct placement: NewUIMessageActionsLayer#computePosition anchors
        // the hover action row to `#chatHover.offsetHeight`, so growing that
        // element makes the action row reposition BELOW our text automatically —
        // no overlap, no hardcoded offsets to keep in sync. Its MutationObserver
        // sees the insertion and rescans (120ms debounce).
        //
        // The span carries no DOM text (CSS ::after generates it), so the copy
        // button — which reads `#chatHover.innerText` — is unaffected.
        const chatHover = target.querySelector<HTMLElement>('#chatHover');
        (chatHover ?? target).appendChild(span);
      } else {
        // Sending-phase stop: no response element exists. The user bubble is
        // display:flex/justify-end, so appending inside would place the text
        // beside the bubble. Insert as a sibling after the message instead —
        // left-aligned in the column, i.e. exactly where the assistant's
        // response would have begun.
        target.insertAdjacentElement('afterend', span);
      }
    };

    inject();

    // Observe so the span is re-injected if React reconciles and removes it
    let observer: MutationObserver | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const startObserving = () => {
      const chatContainer = document.querySelector('.chatcontainer');
      if (!chatContainer) {
        retryTimer = setTimeout(startObserving, 300);
        return;
      }
      inject();
      observer = new MutationObserver(() => {
        if (!stoppedInfoRef.current || messageIsStreamingRef.current) {
          removeAll();
          return;
        }
        inject();
      });
      observer.observe(chatContainer, { childList: true, subtree: true });
    };

    startObserving();

    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      observer?.disconnect();
      removeAll();
    };
  }, [stoppedInfo, messageIsStreaming]);

  // ── Scrollbar-clip fix: inset the shell bottom to match composer height ──
  //
  // The shell has paddingTop:HEADER_H (52px) set inline so Chat.tsx starts
  // below the header. For the bottom, we need paddingBottom to equal the
  // composer dock's actual rendered height so .chatcontainer ends above the
  // composer overlay. This is dynamic because the composer grows when the
  // attachment rail opens.
  //
  // We set the value via CSS custom property (--nui-composer-inset) rather than
  // React state, so ResizeObserver callbacks don't trigger re-renders.
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const updateInset = () => {
      const dock = shell.querySelector<HTMLElement>('.new-ui-composer-dock');
      if (dock) {
        shell.style.setProperty('--nui-composer-inset', `${dock.offsetHeight}px`);
      }
    };
    updateInset();
    const ro = new ResizeObserver(updateInset);
    const dock = shell.querySelector<HTMLElement>('.new-ui-composer-dock');
    if (dock) ro.observe(dock);
    return () => ro.disconnect();
  }, []); // shellRef.current is stable after mount

  // ── Pending-message bridge ──────────────────────────────────────────────
  //
  // Two paths:
  //
  // A) WITH an attachment — pending docs uploaded to S3 by NewHome, or a
  //    pasted-text block carried inline on the seeded message:
  //    - Read amplify_pending_docs, parse AttachedDocument[] with doc.key set
  //    - Call useSendService().handleSend() directly so the docs are included
  //      in the ChatRequest.documents field (ChatInput's internal documents
  //      state is unreachable from outside without modifying ChatInput.tsx).
  //    - Skip the #sendMessage DOM click to avoid a double send.
  //
  // B) WITHOUT any attachment (text-only send):
  //    - Use the existing textarea injection + #sendMessage click approach.
  //    - ChatInput handles everything through its own pipeline.
  //
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tryInject = () => {
      if (hasFiredRef.current) return;

      const pendingMessage =
        typeof window !== 'undefined'
          ? sessionStorage.getItem('amplify_pending_message')
          : null;

      // ── Optimistic first message (Phase 66) ────────────────────────────────
      // NewHome seeds the new conversation with the user message itself for
      // docs-with-keys sends, so Chat.tsx's first commit already paints the
      // prompt instead of the (new-UI-hidden) empty-conversation panel. When
      // that message is the one sitting in state, we send THAT message with
      // deleteCount:1 — handleSend pops the last message and re-appends this
      // one, so the transcript keeps exactly one copy and never blanks.
      const pendingMessageId =
        typeof window !== 'undefined'
          ? sessionStorage.getItem('amplify_pending_message_id')
          : null;
      const conversation = conversationRef.current;
      const messagesInState = conversation?.messages ?? [];
      const lastInState = messagesInState[messagesInState.length - 1];
      const optimistic =
        pendingMessageId &&
        lastInState?.id === pendingMessageId &&
        lastInState.role === 'user'
          ? lastInState
          : null;

      // Nothing to send yet. `optimistic` covers attachment-only sends, where
      // NewHome writes no amplify_pending_message because there is no text.
      if (!pendingMessage && !optimistic) {
        timer = setTimeout(tryInject, 150);
        return;
      }

      // The text to send. Falls back to the seeded message's own content so an
      // attachment-only send (no amplify_pending_message) still works.
      const pendingText = pendingMessage ?? optimistic?.content ?? '';

      // ── Read pending connector actions (written by NewHome, cleared below) ──
      const pendingActionsRaw = sessionStorage.getItem('amplify_pending_actions');
      let pendingActions: SelectedAction[] = [];
      if (pendingActionsRaw) {
        try {
          pendingActions = getConversationConnectorActions({
            data: { [CONVERSATION_CONNECTOR_ACTIONS_KEY]: JSON.parse(pendingActionsRaw) },
          });
        } catch { /* ignore invalid session storage */ }
      }
      // Flatten into configuredTools entries — same shape as ChatInput.addedActions
      const pendingConfiguredTools = pendingActions.length > 0
        ? getConfiguredToolsForActions(pendingActions)
        : undefined;

      // ── Read pending docs (written by NewHome, previously never consumed) ─
      const pendingDocsRaw = sessionStorage.getItem('amplify_pending_docs');
      let pendingDocs: AttachedDocument[] = [];
      if (pendingDocsRaw) {
        try { pendingDocs = JSON.parse(pendingDocsRaw); } catch { /* ignore */ }
      }
      // Only use docs that completed their S3 upload (doc.key is set by the
      // async onSetKey callback in handleFile after addFile() resolves).
      const docsWithKeys = pendingDocs.filter((d) => !!d.key);

      // Helper: clean up all pending sessionStorage keys
      const clearPending = () => {
        sessionStorage.removeItem('amplify_pending_message');
        sessionStorage.removeItem('amplify_pending_message_id');
        sessionStorage.removeItem('amplify_pending_docs');
        sessionStorage.removeItem('amplify_pending_model_id');
        // Legacy key — model and effort both travel in the
        // handleNewConversation({ model, data: { reasoningLevel } }) call now, so
        // nothing writes or reads this. Kept only to purge stale values left by
        // sessions from before that change.
        sessionStorage.removeItem('amplify_pending_effort');
        sessionStorage.removeItem('amplify_pending_actions');
      };

      // NewHome refreshes schemas before it writes this handoff. Verify the
      // bridged values before the optimistic message can reach the model.
      const [bindingIssue] = getActionBindingIssues(pendingActions);
      if (bindingIssue) {
        hasFiredRef.current = true;
        clearPending();
        toast.error(`Message not sent. ${bindingIssue}`);
        return;
      }

      // ── PATH A: a seeded message, or pending docs with S3 keys ─────────────
      //
      // `optimistic` alone is enough to require this path. A pasted-text send
      // has no S3 document — the paste travels inline on the message as
      // `content` plus `data.largeTextBlocks` — so `docsWithKeys` is empty and
      // the old condition dropped it into PATH B. PATH B re-sends only
      // `pendingText` (the typed prompt) through ChatInput, which appends a
      // *second* user message: the transcript then showed the seeded message
      // (with the paste chip) and ChatInput's plain copy stacked under it, and
      // the pasted text never reached the model at all.
      // A workflow attached on the landing page rides on the first message's data (PATH B, the old
      // input's DOM bridge, would drop it).
      const pendingWorkflow = getConversationWorkflow(conversation);
      if (conversation && (docsWithKeys.length > 0 || optimistic || pendingActions.length > 0 || !!pendingWorkflow ||
          getAttachedArtifacts(conversation).length > 0 || (conversation.contextConversations?.length ?? 0) > 0)) {
        hasFiredRef.current = true;
        clearPending();

        // Reuse the optimistic message already rendered in the transcript when
        // there is one (copied, not mutated — it belongs to home state), else
        // build a fresh one. Both carry the same shape; the only difference is
        // deleteCount below.
        let msg = optimistic
          ? { ...optimistic, data: { ...(optimistic.data ?? {}) } }
          : newMessage({
              role: 'user',
              content: pendingText,
              type: MessageType.PROMPT,
              data: {
                // Pre-populate dataSources so the useSendService fallback path
                // (message.data.dataSources) also carries the docs in case
                // request.documents is not processed for some reason.
                dataSources: docsWithKeys.map((d) => ({
                  id: d.key!.includes('://') ? d.key! : `s3://${d.key!}`,
                  type: d.type,
                  name: d.name || '',
                  metadata: d.metadata || {},
                })),
              },
            });

        // Apply the active assistant to the message (mirrors ChatInput.tsx:758).
        // `isRealAssistant`, not an id comparison: a placeholder look-alike
        // ("default" / old-UI "Standard Conversation") has an id that is not
        // DEFAULT_ASSISTANT.id, and `setAssistant` only strips the canonical
        // DEFAULT_ASSISTANT *by reference* — so passing it through would stamp a
        // phantom assistant onto the transcript permanently and send a bogus
        // `options.assistantId` the backend cannot resolve.
        const sendAssistant = isRealAssistant(resolvedAssistantRef.current)
          ? resolvedAssistantRef.current
          : DEFAULT_ASSISTANT;
        msg = setAssistantInMsg(msg, sendAssistant);
        if (pendingWorkflow) msg = { ...msg, data: { ...(msg.data ?? {}), ...workflowMessageData(pendingWorkflow) } };

        // Attach tools to the message so the backend can execute them: the assistant's
        // own (the backend never reads definition.tools, and ChatInput on PATH B is the
        // only other place that merges them in) with the chat-selected connector actions
        // layered on top. Both the optimistic copy (already seeded) and a freshly-built
        // message need this — the optimistic path replaces the seeded message
        // (deleteCount:1), so the copy here is what the backend actually receives.
        const messageConfiguredTools = mergeConfiguredTools(
          getAssistantConfiguredTools(sendAssistant),
          pendingConfiguredTools ?? (msg.configuredTools as ConfiguredToolEntry[] | undefined),
        );
        if (messageConfiguredTools) {
          msg = { ...msg, configuredTools: messageConfiguredTools };
        }

        // Build assistant options for the ChatRequest (mirrors Chat.tsx routeMessage)
        let assistantOptions: Record<string, unknown> | undefined;
        if (sendAssistant !== DEFAULT_ASSISTANT) {
          assistantOptions = {
            assistantName: sendAssistant.definition?.name,
            assistantId: sendAssistant.definition?.assistantId,
            groupId: sendAssistant.definition?.groupId,
            groupType: conversation.groupType,
            ...(sendAssistant.definition?.data?.amplifyHelper === true
              ? { amplifyHelper: true }
              : {}),
          };
        }

        // Compute active plugins (same as Chat.tsx's local plugins state init)
        const settings = typeof window !== 'undefined' ? getSettings(featureFlags) : null;
        const plugins = settings ? getActivePlugins(settings, featureFlags).filter((p) => p.id === 'mcp') : [];

        const skillOptions = skillSelectionOptions(getConversationSkillSelection(conversation));
        const request: ChatRequest = {
          message: msg,
          // deleteCount:1 pops the optimistic copy of THIS message before
          // handleSend re-appends it (useChatSendService.ts:183-189), so the
          // transcript ends up with exactly one user message — the one that has
          // been on screen since the view switched.
          deleteCount: optimistic ? 1 : 0,
          documents: docsWithKeys,
          plugins,
          conversationId: conversation.id,
          ...(assistantOptions || skillOptions ? { options: { ...(assistantOptions ?? {}), ...(skillOptions ?? {}) } } : {}),
        };

        // Record the optimistic send so the scroll-anchoring effects below know
        // this prompt still needs anchoring (they otherwise treat a message that
        // was already in state at mount as pre-existing history).
        if (optimistic) {
          optimisticSendRef.current = {
            messageId: msg.id,
            conversationId: conversation.id,
          };
        }

        // Fire the send. sendViaServiceRef always holds the freshest closure
        // (updated via the effect above) so it reads current selectedConversation.
        sendViaServiceRef.current(request, () => stopConversationRef.current === true);
        return;
      }

      // ── Safety: pendingMessageId set but optimistic not yet matched ──────────
      //
      // NewHome.handleSend sets amplify_pending_message_id before calling
      // handleNewConversation / handleUpdateSelectedConversation (the React
      // dispatch that seeds the optimistic message into state). In theory there
      // is a tiny window (<5 ms in practice; ≤150 ms in pathological cases)
      // where pendingMessageId is in sessionStorage but the conversation has
      // not yet re-rendered with the seeded message — making `optimistic` null.
      //
      // If we fell through to PATH B in this window, PATH B would click
      // ChatInput's send button and add a SECOND user message, duplicating the
      // optimistic one that is about to land in state. Retrying once more
      // instead costs at most 150 ms and lets React catch up.
      //
      // PATH B is still reached for sends that legitimately have no
      // pendingMessageId (none set ⇒ text-only send via the old bridge path,
      // which never goes through the optimistic flow). This check only delays
      // when we KNOW an optimistic message is on its way.
      if (
        pendingMessageId &&
        !optimistic &&
        docsWithKeys.length === 0 &&
        pendingActions.length === 0
      ) {
        timer = setTimeout(tryInject, 150);
        return;
      }

      // ── PATH B: no pending docs — existing DOM bridge ──────────────────────
      const textarea = document.getElementById(
        'messageChatInputText',
      ) as HTMLTextAreaElement | null;
      const sendBtn = document.getElementById('sendMessage') as HTMLButtonElement | null;

      if (textarea && sendBtn) {
        hasFiredRef.current = true;
        clearPending();

        setTimeout(() => {
          setNativeValue(textarea, pendingText);
          setTimeout(() => {
            sendBtn.click();
          }, 80);
        }, 80);
      } else {
        timer = setTimeout(tryInject, 150);
      }
    };

    tryInject();
    return () => { if (timer) clearTimeout(timer); };
  }, []);

  // ── Asterisk two-state: set data-streaming on the shell ─────────────────
  useEffect(() => {
    if (shellRef.current) {
      if (messageIsStreaming) {
        shellRef.current.setAttribute('data-streaming', 'true');
      } else {
        shellRef.current.removeAttribute('data-streaming');
      }
    }
  }, [messageIsStreaming]);

  // ══ PHASE 41 FIX 1 (rev 2) — prompt-at-top anchoring, then freeze ═════════
  //
  // Desired behaviour:
  //   1. On send, scroll so the new prompt sits ~24px below the header, with the
  //      tail of the previous answer pushed out of view.
  //   2. After that, never programmatically move the viewport again.
  //   3. Exception: if the user scrolls down to follow the output, let the
  //      output-following behaviour resume.
  //
  // ── MECHANISM: neutralise the one choke point ────────────────────────────
  // Chat.tsx (DO-NOT-CHANGE) has three programmatic scrolls, and ALL THREE go
  // through `.scrollIntoView()` on the SAME DOM node — `messagesEndRef`:
  //     scrollToBottom            ~L898   scrollIntoView({behavior:'smooth'})
  //     throttled scrollDown      ~L1036/1067  scrollIntoView(true)
  //     100ms streaming interval  ~L1090  scrollIntoView(false)
  // So we install a no-op `scrollIntoView` as an OWN PROPERTY on that single
  // node while the viewport should be frozen, and `delete` it to restore the
  // prototype method when following should resume. One lever, three scrolls.
  //
  // WHY NOT the obvious alternative — satisfying Chat.tsx's own gates by leaving
  // the scroller far from the bottom: `autoScrollEnabled` has THREE writers
  // (handleScroll ~L905, an IntersectionObserver ~L1185, handleScrollDown ~L940),
  // two of which depend on `scrollHeight` geometry that our own reserved room
  // changes. Two shipped attempts at that failed in different ways — the worst
  // being that the sentinel IS the bottom spacer (one div, `className="h-[300px]"`
  // + `ref={messagesEndRef}`, ~L1743-1746), so resizing it to make room made the
  // observer report `isIntersecting` and re-enabled the very auto-scroll we were
  // suppressing, dragging the prompt off the top of the screen every 100ms.
  // This approach is immune to all of that: the
  // scrolls are inert regardless of what `autoScrollEnabled` says, so no layout
  // measurement can undo the freeze.
  //
  // The user-facing jump-to-latest button is deliberately unaffected:
  // handleScrollDown (~L940) uses `chatContainerRef.current.scrollTo(...)`, not
  // scrollIntoView, so it keeps working while the freeze is on — and the scroll
  // it produces lands at the bottom, which is exactly our "resume following"
  // trigger below.
  //
  // ⚠ MAINTENANCE NOTE: patching a method on a DOM node is invisible to anyone
  // reading Chat.tsx. It is confined to this file, applied to exactly one node,
  // reverted by `delete` (restoring prototype lookup exactly), re-asserted on a
  // 100ms tick in case React swaps the node, and cleaned up on unmount.
  const progScrollUntilRef = useRef(0);
  const prevStreamingRef = useRef(false);
  /** The node whose scrollIntoView we have currently stubbed out, if any. */
  const frozenNodeRef = useRef<HTMLElement | null>(null);
  /** Reserved room currently applied via --new-ui-anchor-room, in px. */
  const appliedRoomRef = useRef(0);

  const getContainer = useCallback(
    () => document.querySelector('.chatcontainer') as HTMLElement | null,
    [],
  );

  /**
   * Chat.tsx's bottom spacer, which is also `messagesEndRef` and its
   * IntersectionObserver sentinel. The class is literally `h-[300px]`, so the
   * brackets need CSS escaping.
   */
  const getSentinel = useCallback(
    (container: HTMLElement) =>
      container.querySelector<HTMLElement>('.h-\\[300px\\]'),
    [],
  );

  /** Make Chat.tsx's three scrolls inert. Idempotent; safe to call every tick. */
  const freezeScroll = useCallback((sentinel: HTMLElement) => {
    if (frozenNodeRef.current === sentinel) return;
    // A different node (React remounted the tree) — release the old one first.
    if (frozenNodeRef.current) {
      delete (frozenNodeRef.current as unknown as Record<string, unknown>)
        .scrollIntoView;
      frozenNodeRef.current = null;
    }
    // Only ever shadow an inherited method. If something else already installed
    // an own property here, leave it alone rather than clobbering it.
    if (Object.prototype.hasOwnProperty.call(sentinel, 'scrollIntoView')) return;
    (sentinel as unknown as Record<string, unknown>).scrollIntoView = () => {
      /* frozen by Phase 41: the new-UI shell owns scroll position */
    };
    frozenNodeRef.current = sentinel;
  }, []);

  /** Restore the real scrollIntoView, handing scrolling back to Chat.tsx. */
  const releaseScroll = useCallback(() => {
    const node = frozenNodeRef.current;
    if (!node) return;
    // `delete` removes our own property so the Element.prototype method is found
    // again — an exact restore, with no stale function reference to keep around.
    delete (node as unknown as Record<string, unknown>).scrollIntoView;
    frozenNodeRef.current = null;
  }, []);

  /** The scrollTop that parks the newest prompt at ANCHOR_TOP_OFFSET. */
  const measureAnchorTarget = useCallback((container: HTMLElement) => {
    const msgs = container.querySelectorAll<HTMLElement>(
      '.enhanced-chat-message.user-message',
    );
    const last = msgs[msgs.length - 1];
    if (!last) return null;
    const bubble =
      (last.querySelector('#chatHover') as HTMLElement | null) ?? last;
    // getBoundingClientRect deltas absorb the container's own padding-top.
    const delta =
      bubble.getBoundingClientRect().top -
      container.getBoundingClientRect().top;
    return Math.max(0, container.scrollTop + delta - ANCHOR_TOP_OFFSET);
  }, []);

  /**
   * Apply (or clear) reserved room, as a CSS custom property on our own shell;
   * conversation-view.css turns it into margin-top on the spacer. The CSS falls
   * back to 0px, so a missing property degrades to "no anchoring", never to a
   * broken layout.
   *
   * 🛑 The room is margin ABOVE the spacer, never the spacer's height — see the
   * Phase 41a note in conversation-view.css.
   */
  const applyRoom = useCallback((room: number) => {
    const shell = shellRef.current;
    if (!shell) return;
    appliedRoomRef.current = Math.max(0, room);
    if (appliedRoomRef.current <= 0) {
      shell.removeAttribute('data-anchor-freeze');
      shell.style.removeProperty('--new-ui-anchor-room');
      return;
    }
    shell.setAttribute('data-anchor-freeze', 'true');
    shell.style.setProperty(
      '--new-ui-anchor-room',
      `${Math.round(appliedRoomRef.current)}px`,
    );
  }, []);

  /**
   * Room needed purely for REACHABILITY: `scrollTop` cannot exceed
   * `scrollHeight - clientHeight`, so parking a short prompt near the top of a
   * tall window needs roughly a viewport of content beneath it or the browser
   * clamps and the prompt lands mid-screen instead.
   *
   * Note this is much less room than the previous attempt reserved: that one
   * additionally had to push the sentinel entirely past the fold to keep
   * Chat.tsx's observer quiet. Freezing scrollIntoView directly makes the
   * observer irrelevant, so all we need is reachability plus enough slack that
   * the anchor does not read as "at the bottom".
   */
  const computeRoom = useCallback(
    (container: HTMLElement, anchorTarget: number) => {
      const natural = container.scrollHeight - appliedRoomRef.current;
      return Math.max(
        0,
        anchorTarget +
          container.clientHeight +
          ANCHOR_BOTTOM_MARGIN -
          natural,
      );
    },
    [],
  );

  /**
   * Reduce reserved room towards `desired`, never by more than is safe right now.
   * THE INVARIANT: never let scrollHeight drop below `scrollTop + clientHeight`.
   * Removing room lowers scrollHeight, and the moment that pushes the scroll
   * maximum above where the user sits, the browser clamps scrollTop and the
   * content visibly slides. So the cap is their distance to the bottom:
   *
   *     safe = max(0, (scrollHeight - clientHeight) - scrollTop)
   *
   * Measured during development: an all-or-nothing release while the user sat at
   * the bottom moved content 431px; capping at `safe` moves it 0px. It also means
   * a user parked at the bottom has the reserved blank space consumed by the
   * arriving text itself, at the rate it arrives, with nothing moving on screen.
   * Growth is refused outright so content is never pushed down mid-stream.
   */
  const reduceRoomTo = useCallback(
    (container: HTMLElement, desired: number) => {
      const room = appliedRoomRef.current;
      if (room <= 0) return;
      const target = Math.max(0, desired);
      if (target >= room) return; // never grow
      const safe = Math.max(
        0,
        container.scrollHeight - container.clientHeight - container.scrollTop,
      );
      const removal = Math.min(room - target, safe);
      if (removal > 0) applyRoom(room - removal);
    },
    [applyRoom],
  );

  /**
   * Park the newest user prompt at ANCHOR_TOP_OFFSET from the container top.
   *
   * Retries on ANIMATION FRAMES, not on a 50ms timer. Chat.tsx schedules its own
   * `messagesEndRef.scrollIntoView(true)` 50ms after a user message is added
   * (Chat.tsx ~L1065) — that scroll parks the viewport on the 300px bottom
   * spacer, i.e. shows blank. Whoever gets there first wins, so retrying every
   * ~16ms rather than every 50ms is what lets the freeze land before that
   * scroll. Same ~1s total budget (60 frames).
   *
   * ⚠ `expectedUserMessages` is not optional bookkeeping — it is what makes a
   * FOLLOW-UP send land on the right bubble. Chat.tsx does not render
   * `selectedConversation`; it mirrors it into its own `useState` in a passive
   * effect (Chat.tsx L343-346). Child effects flush before ours, but that
   * mirror is a *setState*, so its re-render has not committed by the time we
   * run — the transcript in the DOM is one commit behind our props. On the
   * first send that is harmless (zero user bubbles ⇒ `measureAnchorTarget`
   * returns null ⇒ we retry until the prompt mounts), but on a follow-up there
   * is always a STALE last user bubble to measure, so we would anchor to the
   * PREVIOUS prompt and stop. Passing the count we expect turns that silent
   * mis-measure back into a retry. Past the frame budget the gate lifts, so a
   * transcript that never grows still gets anchored rather than left frozen.
   */
  const anchorNewPrompt = useCallback((expectedUserMessages?: number) => {
    let attempts = 0;

    const run = () => {
      const container = getContainer();
      const sentinel = container ? getSentinel(container) : null;
      if (!container || !sentinel || !shellRef.current) {
        if (attempts++ < ANCHOR_MAX_FRAMES) requestAnimationFrame(run);
        return;
      }

      // 1. Freeze FIRST, so nothing can move the viewport while we measure.
      freezeScroll(sentinel);

      // 2. Measure with no room applied so `natural` height is honest.
      applyRoom(0);
      void container.scrollHeight;

      // The just-sent message may not have mounted yet — retry briefly. The
      // freeze above is already in place, so the viewport cannot drift while we
      // wait for it. Measuring a transcript that is still one prompt short
      // would anchor to the previous prompt, so treat that as "not mounted"
      // too, until the frame budget runs out.
      // `!==`, not `<`: an edit-and-resend truncates the transcript, so the
      // stale DOM can hold MORE bubbles than we expect, and measuring then
      // would anchor to a bubble that is about to be removed.
      const awaitingPrompt =
        expectedUserMessages != null &&
        attempts < ANCHOR_MAX_FRAMES &&
        countUserMessages(container) !== expectedUserMessages;
      const anchorTarget = awaitingPrompt ? null : measureAnchorTarget(container);
      if (anchorTarget === null) {
        if (attempts++ < ANCHOR_MAX_FRAMES) requestAnimationFrame(run);
        return;
      }

      // 3. Reserve reachability room, then land on the anchor.
      applyRoom(computeRoom(container, anchorTarget));
      void container.scrollHeight;

      progScrollUntilRef.current = Date.now() + PROG_SCROLL_GRACE_MS;

      // INSTANT, deliberately not `behavior:'smooth'`. Not because of a race any
      // more (the freeze removes that), but because a ~400ms animation emits a
      // stream of scroll events starting from the OLD position — which is
      // normally the bottom — and the listener below would read those as "the
      // user scrolled to the bottom, resume following" and undo the freeze.
      container.scrollTop = anchorTarget;
    };

    run();
  }, [
    getContainer,
    getSentinel,
    freezeScroll,
    applyRoom,
    measureAnchorTarget,
    computeRoom,
  ]);

  // ── Optimistic first prompt: freeze + anchor at MOUNT ─────────────────────
  //
  // For a docs-with-keys first send, the prompt is in the transcript from the
  // shell's very first commit (NewHome seeded it), so Chat.tsx's own
  // "user message was added → scrollIntoView(true) in 50ms" effect is already
  // armed before `messageIsStreaming` has flipped. That scroll aligns the 300px
  // bottom spacer to the top of the scroller — a blank screen. Waiting for the
  // streaming-driven anchor below would be a race against it, so anchor now:
  // `anchorNewPrompt` freezes the sentinel first thing, which makes that scroll
  // (and every other Chat.tsx scroll) inert.
  //
  // Runs after the pending-message bridge effect above, which is what sets
  // optimisticSendRef — effects fire in declaration order.
  useEffect(() => {
    if (!optimisticSendRef.current) return;
    anchorNewPrompt();
    // Deliberately mount-only: the send this covers happens once, in the bridge
    // effect above. The streaming-driven effect below re-anchors afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Anchor when a message is actually SENT, and hand scrolling back to Chat.tsx
  // when the response finishes.
  //
  // ⚠ "streaming started" is NOT the same as "the user sent something".
  // `messageIsStreaming` is dispatched true from five places besides the send
  // path — PromptHighlightedText (L998), AutoArtifactBlock (L207),
  // AutonomousBlock (L415/478) and InvokeBlock (L215/344) — for automatic
  // follow-up work with no new user prompt. Anchoring on those would yank the
  // viewport for something the user never asked for. So we additionally require
  // that the number of user messages has GROWN, which is the precise definition
  // of "a prompt was just sent".
  //
  // We key on the LAST USER MESSAGE'S ID rather than on a streaming transition or
  // a message count. `Message` carries a stable `id` (types/chat.ts L32), so
  // "there is a user message we have not anchored to yet, and a response is
  // streaming" is exactly the condition we want — and unlike a count comparison
  // it does not depend on whether React batches the `selectedConversation` and
  // `messageIsStreaming` dispatches into one render (useChatSendService L289-295
  // issues them back to back, but that is an implementation detail we should not
  // be coupled to). `anchorNewPrompt` also retries for up to 1s for the element
  // to mount.
  //
  // Known, deliberate: "regenerate" replaces the assistant answer without adding
  // a new user message, so it does not re-anchor — leaving the view where it is
  // is the safer default.
  const lastUserMessageId = useMemo(() => {
    const msgs = selectedConversation?.messages ?? [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') return msgs[i].id ?? `idx-${i}`;
    }
    return null;
  }, [selectedConversation?.messages]);
  /**
   * How many `.user-message` bubbles the transcript will show once Chat.tsx
   * catches up with us. `anchorNewPrompt` waits for the DOM to reach exactly
   * this count so a follow-up send cannot anchor to the previous prompt — see
   * its doc comment.
   *
   * ⚠ This must mirror Chat.tsx's render-time filter, not just count
   * `role === 'user'`: an action-result message is user-role but renders with
   * the `action-message` class instead (ChatMessage.tsx ~L471-481), so counting
   * it would make the DOM look permanently one short and stall the anchor for
   * the whole frame budget on any conversation that contains one.
   */
  const userMessageCount = useMemo(
    () =>
      (selectedConversation?.messages ?? []).reduce(
        (n, m) =>
          m.role === 'user' && !m.data?.actionResult ? n + 1 : n,
        0,
      ),
    [selectedConversation?.messages],
  );
  const anchoredMessageIdRef = useRef<string | null>(null);

  useEffect(() => {
    const wasStreaming = prevStreamingRef.current;
    prevStreamingRef.current = messageIsStreaming;

    if (
      messageIsStreaming &&
      lastUserMessageId &&
      lastUserMessageId !== anchoredMessageIdRef.current
    ) {
      anchoredMessageIdRef.current = lastUserMessageId;
      anchorNewPrompt(userMessageCount);
    } else if (!messageIsStreaming && wasStreaming) {
      // Streaming is over: there is nothing left to auto-scroll, so restore the
      // real method and give the reserved room back as far as is safe.
      releaseScroll();
      const container = getContainer();
      if (container) reduceRoomTo(container, 0);
    }
  }, [
    messageIsStreaming,
    lastUserMessageId,
    userMessageCount,
    anchorNewPrompt,
    releaseScroll,
    getContainer,
    reduceRoomTo,
  ]);

  // While streaming: re-assert the freeze (in case React swapped the sentinel
  // node) and hand reserved room back as real content arrives, so the reserved
  // blank space is transient rather than permanent.
  useEffect(() => {
    if (!messageIsStreaming) return;
    const id = setInterval(() => {
      const container = getContainer();
      if (!container) return;
      // Only re-assert while we still consider the view frozen; once the user
      // has asked to follow the output (below) frozenNodeRef is null and must
      // stay null.
      if (frozenNodeRef.current) {
        const sentinel = getSentinel(container);
        if (sentinel) freezeScroll(sentinel);
      }
      if (appliedRoomRef.current > 0) {
        const anchorTarget = measureAnchorTarget(container);
        if (anchorTarget !== null) {
          reduceRoomTo(container, computeRoom(container, anchorTarget));
        }
      }
    }, STREAM_TICK_MS);
    return () => clearInterval(id);
  }, [
    messageIsStreaming,
    getContainer,
    getSentinel,
    freezeScroll,
    measureAnchorTarget,
    computeRoom,
    reduceRoomTo,
  ]);

  // Spec exception 3: if the user scrolls to the bottom, they are asking to
  // follow the output — restore Chat.tsx's scrolling and let it take over. Any
  // other scroll (including scrolling up) leaves the freeze in place, and only
  // hands back room to the extent that is provably jump-free.
  useEffect(() => {
    let cleanupFn: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const attach = () => {
      const container = getContainer();
      if (!container) {
        retryTimer = setTimeout(attach, 200);
        return;
      }
      const onScroll = () => {
        if (Date.now() < progScrollUntilRef.current) return; // our own scroll
        const atBottom =
          container.scrollTop + container.clientHeight >=
          container.scrollHeight - BOTTOM_TOLERANCE;
        if (atBottom) releaseScroll();
        if (appliedRoomRef.current > 0) reduceRoomTo(container, 0);
      };
      container.addEventListener('scroll', onScroll, { passive: true });
      cleanupFn = () => container.removeEventListener('scroll', onScroll);
    };

    attach();
    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      if (cleanupFn) cleanupFn();
    };
  }, [getContainer, releaseScroll, reduceRoomTo]);

  // Switching conversations must not inherit a stale frozen/anchored state, and
  // must not treat the newly-opened conversation's existing last prompt as
  // something to anchor to (which would scroll the view on mere navigation).
  // Seeding anchoredMessageIdRef marks whatever is already there as "handled".
  //
  // EXCEPTION — optimistic first prompt: that message IS in state at mount, but
  // it is being sent right now, not opened as history. Seeding it here would (a)
  // release the freeze the mount-anchor effect above just installed and (b) tell
  // the streaming-driven anchor it has nothing to do, handing the viewport back
  // to Chat.tsx's scroll-to-spacer — the blank screen this all exists to avoid.
  useEffect(() => {
    if (
      optimisticSendRef.current &&
      optimisticSendRef.current.conversationId === selectedConversation?.id
    ) {
      prevStreamingRef.current = false;
      anchoredMessageIdRef.current = null;
      return;
    }
    releaseScroll();
    applyRoom(0);
    prevStreamingRef.current = false;
    anchoredMessageIdRef.current = lastUserMessageId;
    // Must run ONLY on a conversation change. `lastUserMessageId` is read as a
    // snapshot here; including it in the deps would re-seed on every new message
    // and defeat the anchor entirely.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedConversation?.id, releaseScroll, applyRoom]);

  // ── Open a conversation at its NEWEST message, not its first ───────────────
  //
  // BUG: switching chats dropped the user at the start of the conversation.
  //
  // ROOT CAUSE: home.tsx renders this shell with `key={selectedConversation.id}`
  // (~L1739), so a conversation switch REMOUNTS the shell and Chat.tsx with it.
  // Scroll position is DOM state on `.chatcontainer`, so the fresh node starts at
  // `scrollTop = 0` — message #1. Chat.tsx never corrects it: its auto-scroll
  // (~L1045) requires the message count to GROW *and* the last message to be the
  // user's, and opening history satisfies neither.
  //
  // WHY useLayoutEffect: the transcript is in the DOM in the same commit that
  // mounts us, so scrolling here happens BEFORE the browser paints — the user
  // never sees the top of the conversation flash by.
  //
  // WHY A LOOP, not one scroll: transcript height keeps growing after that first
  // paint (images decoding, code-block highlighting, KaTeX, tables). A one-shot
  // scroll would land mid-conversation as soon as anything below the fold grew.
  // The loop re-pins per frame, stops as soon as height is stable
  // (OPEN_AT_LATEST_STABLE_FRAMES) so the user isn't held at the bottom, and gives
  // up after OPEN_AT_LATEST_MAX_FRAMES.
  //
  // WHO WINS: `nextOpenAtLatestTop` returns null the moment scrollTop moves up by
  // more than the tolerance — a user scrolling up during the window keeps their
  // position. And `frozenNodeRef` (set by anchorNewPrompt) ends the pin outright,
  // because a just-sent prompt anchored below the header outranks "show the end".
  useLayoutEffect(() => {
    // No transcript to open at the end of — a brand-new conversation, or the
    // 0×0 offscreen instance home.tsx mounts before the first send.
    if (!selectedConversation?.messages?.length) return;

    // A send from NewHome is about to be injected into this very mount (or is
    // already streaming). The send-anchoring effects own the viewport for that;
    // pinning to the bottom would fight them.
    const hasPendingSend =
      typeof window !== 'undefined' &&
      (sessionStorage.getItem('amplify_pending_message') !== null ||
        sessionStorage.getItem('amplify_pending_message_id') !== null);
    if (hasPendingSend || messageIsStreaming) return;

    let raf = 0;
    let cancelled = false;
    let frames = 0;
    let stableFrames = 0;
    let lastHeight = -1;
    /** The scrollTop we left behind last frame — how we detect a user scroll. */
    let lastAppliedTop: number | null = null;

    const step = () => {
      if (cancelled) return;

      const container = getContainer();
      if (!container) {
        // Chat.tsx mounts `.chatcontainer` in this same commit, so this is only
        // a safety net; retry within the same frame budget.
        if (frames++ < OPEN_AT_LATEST_MAX_FRAMES) raf = requestAnimationFrame(step);
        return;
      }

      // anchorNewPrompt has taken over (a prompt was sent while we were pinning).
      if (frozenNodeRef.current) return;

      const target = nextOpenAtLatestTop(container, lastAppliedTop);
      if (target === null) return; // the user scrolled up — their position wins

      if (Math.round(target) !== Math.round(container.scrollTop)) {
        // Mark it as OUR scroll so the follow-the-output listener above doesn't
        // read it as the user asking to follow, and so it can't be mistaken for
        // user intent by anything else keyed on progScrollUntilRef.
        progScrollUntilRef.current = Date.now() + PROG_SCROLL_GRACE_MS;
        container.scrollTop = target;
      }
      lastAppliedTop = container.scrollTop;

      stableFrames = container.scrollHeight === lastHeight ? stableFrames + 1 : 0;
      lastHeight = container.scrollHeight;

      if (stableFrames >= OPEN_AT_LATEST_STABLE_FRAMES) return;
      if (frames++ >= OPEN_AT_LATEST_MAX_FRAMES) return;
      raf = requestAnimationFrame(step);
    };

    // First pass synchronously — pre-paint, so there is no visible jump.
    step();

    return () => {
      cancelled = true;
      if (raf) cancelAnimationFrame(raf);
    };
    // Conversation identity only. Re-running on message changes would yank the
    // viewport to the bottom mid-read every time a message arrived.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedConversation?.id, getContainer]);

  // Never leave a patched node behind on unmount.
  useEffect(() => releaseScroll, [releaseScroll]);

  // ── Chat font: set data-body-face from localStorage ──────────────────────
  // LAYOUT effect, not a passive one: conversation-view.css treats an *unset*
  // data-body-face as serif (`:not([data-body-face="sans"])`), so setting this
  // after paint flashes Newsreader for every sans user — which is now the
  // default. Writing it pre-paint makes the CSS fallback unreachable.
  useLayoutEffect(() => {
    if (!shellRef.current) return;
    // getChatFont() resolves: dedicated key → server-synced settings blob →
    // DEFAULT_CHAT_FONT ('sans'/Inter). Must stay in sync with the settings
    // modal's default, or the dropdown reports a font the transcript isn't using.
    shellRef.current.setAttribute('data-body-face', getChatFont());

    // Listen for settings-change events so the font updates without reload
    const handler = () => {
      if (!shellRef.current) return;
      shellRef.current.setAttribute('data-body-face', getChatFont());
    };
    window.addEventListener('amplifyChatFontChanged', handler);
    return () => window.removeEventListener('amplifyChatFontChanged', handler);
  }, []);

  // ── aria-live on PromptStatus container (WCAG SC 4.1.3) ──────────────────
  // PromptStatus.tsx (DO-NOT-CHANGE) renders `.rounded-xl.shadow-lg` while
  // the assistant is streaming. We cannot add `aria-live` via CSS, so this
  // DOM-effect injects it after mount and re-runs whenever streaming starts/
  // stops (same MutationObserver + DOM-ready-retry pattern as the overlay).
  // We use aria-live="polite" so screen-reader users hear updates without
  // interrupting what they're currently reading.
  useEffect(() => {
    let stopObserving: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    // Scoped to .chatcontainer: PromptStatus renders inside ChatMessage, so every
    // card this selector targets lives inside the transcript scroller.
    const applyAriaLive = (root: ParentNode) => {
      const containers = root.querySelectorAll<HTMLElement>(
        '[data-new-ui="true"] .rounded-xl.shadow-lg',
      );
      containers.forEach((el) => {
        if (!el.hasAttribute('aria-live')) {
          el.setAttribute('aria-live', 'polite');
          el.setAttribute('aria-atomic', 'false');
        }
      });
    };

    const startObserving = () => {
      const chatContainer = document.querySelector('.chatcontainer');
      if (!chatContainer) {
        retryTimer = setTimeout(startObserving, 300);
        return;
      }
      applyAriaLive(chatContainer);
      // At most one pass per animation frame, however many batches a streamed token produces.
      stopObserving = observeSubtreePerFrame(chatContainer, () => applyAriaLive(chatContainer));
    };

    startObserving();
    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      stopObserving?.();
    };
  }, []);

  // ── Phase 43 Fix 2: "Thinking…" loading text in PromptStatus container ──────
  //
  // Phase 40b hid the PromptStatus status text (.mt-0.pt-0) leaving only the
  // breathing dot. This effect injects a <span class="new-ui-loading-text"
  // aria-hidden="true"> into .mt-0.ml-3 (the step-line row) when PromptStatus
  // mounts, providing calm "Thinking…" text alongside the dot. The span is
  // aria-hidden because screen readers already receive updates via the aria-live
  // region injected by the effect above.
  //
  // CSS in conversation-view.css (Phase 43) controls the visual appearance:
  //   - display:inline so it flows after the ::before dot on the same line
  //   - ::after { content: "Thinking…" } (CSS-generated, not DOM text)
  //   - 2s opacity pulse animation, prefers-reduced-motion gated
  //
  // Lifecycle:
  //   - inject: when .rounded-xl.shadow-lg .mt-0.ml-3 appears (PromptStatus mounts)
  //   - cleanup: when .rounded-xl.shadow-lg disappears (PromptStatus unmounts)
  //   - idempotent: skips if span already present inside .mt-0.ml-3
  useEffect(() => {
    let stopObserving: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const LOADING_TEXT_CLASS = 'new-ui-loading-text';

    // The passes below take the .chatcontainer element as `root`: PromptStatus,
    // the spans injected into it and the exit layer's leaving copies all live
    // inside the transcript scroller.

    /** Inject the span into any .mt-0.ml-3 row that doesn't yet have one. */
    const injectLoadingText = (root: ParentNode) => {
      const rows = root.querySelectorAll<HTMLElement>(
        '[data-new-ui="true"] .rounded-xl.shadow-lg .mt-0.ml-3',
      );
      rows.forEach((row) => {
        // A leaving copy of a status card is scenery, never a host.
        if (isInStatusGhost(row)) return;
        // Idempotent: skip if already injected
        if (row.querySelector(`.${LOADING_TEXT_CLASS}`)) return;
        const span = document.createElement('span');
        span.className = LOADING_TEXT_CLASS;
        span.dataset.nuiHostId = String(++statusHostSeq);
        // aria-hidden: screen readers use the aria-live region on the
        // .rounded-xl.shadow-lg ancestor (injected by the effect above).
        span.setAttribute('aria-hidden', 'true');
        row.appendChild(span);
      });
    };

    /**
     * Remove spans whose PromptStatus ancestor is no longer in the DOM.
     * Runs on the frame after any mutation so orphaned spans are cleaned up promptly.
     */
    const cleanupOrphanedText = (root: ParentNode) => {
      root
        .querySelectorAll<HTMLElement>(`.${LOADING_TEXT_CLASS}`)
        .forEach((el) => {
          if (isInStatusGhost(el)) return; // a leaving copy removes itself
          if (!el.closest('[data-new-ui="true"] .rounded-xl.shadow-lg')) {
            el.remove();
          }
        });
    };

    /** Mirror the injected spans into state so each can host a portal. No-op when unchanged. */
    const syncHosts = (root: ParentNode) => {
      const next = Array.from(
        root.querySelectorAll<HTMLElement>(`.${LOADING_TEXT_CLASS}`),
      ).filter((el) => !isInStatusGhost(el));
      setLoadingHosts((prev) =>
        prev.length === next.length && prev.every((h, i) => h === next[i]) ? prev : next,
      );
    };

    const startObserving = () => {
      const chatContainer = document.querySelector('.chatcontainer');
      if (!chatContainer) {
        retryTimer = setTimeout(startObserving, 300);
        return;
      }
      // Inject immediately in case PromptStatus is already mounted
      injectLoadingText(chatContainer);
      syncHosts(chatContainer);
      // At most one pass per animation frame. The pass's own inserts and removals
      // re-trigger the observer, which only schedules the next frame; that pass
      // finds nothing left to do, so the chain ends.
      stopObserving = observeSubtreePerFrame(chatContainer, () => {
        injectLoadingText(chatContainer);
        cleanupOrphanedText(chatContainer);
        syncHosts(chatContainer);
      });
    };

    startObserving();

    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      stopObserving?.();
      // Clean up all loading text spans on unmount
      document
        .querySelectorAll<HTMLElement>(`.${LOADING_TEXT_CLASS}`)
        .forEach((el) => el.remove());
      setLoadingHosts([]);
    };
  }, []);

  // ── Scroll-to-latest button ─────────────────────────────────────────────
  const checkScrollPosition = useCallback(() => {
    const container = document.querySelector('.chatcontainer') as HTMLElement | null;
    if (!container) return;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    setShowJumpBtn(distanceFromBottom > SCROLL_THRESHOLD);
  }, []);

  useEffect(() => {
    let cleanupFn: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const attach = () => {
      const container = document.querySelector('.chatcontainer') as HTMLElement | null;
      if (!container) {
        retryTimer = setTimeout(attach, 200);
        return;
      }
      container.addEventListener('scroll', checkScrollPosition, { passive: true });
      checkScrollPosition();
      cleanupFn = () => container.removeEventListener('scroll', checkScrollPosition);
    };

    attach();
    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      if (cleanupFn) cleanupFn();
    };
  }, [checkScrollPosition]);

  const handleJumpToLatest = () => {
    const container = document.querySelector('.chatcontainer') as HTMLElement | null;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
  };

  return (
    <div
      ref={shellRef}
      data-new-ui="true"
      className="new-ui-chat-shell"
      style={{
        position: 'relative',
        flex: 1,
        minHeight: 0,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        // Inset Chat.tsx below the header so .chatcontainer's scrollbar track
        // starts exactly at the header's bottom edge (not behind it).
        // The bottom inset is managed imperatively via --nui-composer-inset
        // (set by the ResizeObserver effect above) so the scrollbar track also
        // ends above the composer, regardless of the composer's height.
        paddingTop: HEADER_H,
      }}
      {...dropHandlers}
    >
      {/* Chat fills the entire shell — CSS handles height:100% on .chatcontainer */}
      <Chat stopConversationRef={stopConversationRef} newUi />

      {/* Drop anywhere in the pane → attaches to the composer below */}
      {isFileDragOver && (
        <FileDropOverlay
          label="Drop files to attach"
          hint="They'll be added to your next message"
        />
      )}

      {/* Header overlay — hides Chat's own sticky header via CSS */}
      <ConversationHeader />

      {/* Composer overlay — position:absolute at bottom (handled inside ConversationComposer) */}
      <ConversationComposer
        attachFilesRef={composerAttachFilesRef}
        selectionReplyRef={composerSelectionReplyRef}
      />

      <NewUISelectionReplyLayer
        shellRef={shellRef}
        selectionReplyRef={composerSelectionReplyRef}
        conversationId={selectedConversation?.id}
      />

      {/* Jump-to-latest button — centered on the message column, above the composer */}
      <div
        className="new-ui-jump-wrapper"
        style={{
          position: 'absolute',
          bottom: 190,
          left: 0,
          right: 0,
          height: 0,
          overflow: 'visible',
          pointerEvents: 'none',
          zIndex: 28,
          display: 'flex',
          justifyContent: 'center',
        }}
      >
        <div
          style={{
            width: 'min(74ch, calc(100% - 48px))',
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          <button
            type="button"
            aria-label="Scroll to latest message"
            onClick={handleJumpToLatest}
            style={{
              width: 40,
              height: 40,
              borderRadius: '50%',
              background: 'var(--bg-active)',
              border: '1px solid var(--border-subtle)',
              boxShadow: '0 4px 16px rgba(0,0,0,0.35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              color: 'var(--text-primary)',
              opacity: showJumpBtn ? 1 : 0,
              pointerEvents: showJumpBtn ? 'auto' : 'none',
              transition: 'opacity 140ms ease',
            }}
          >
            <IconArrowDown size={18} />
          </button>
        </div>
      </div>

      {/* Phase 66 — accessible announcement for the pre-response window.
          The visible "Sending…" label is a <ChatStatusIndicator> inside ChatLoader, which
          is deliberately not a live region of its own; and PromptStatus's aria-live host
          (injected by the effect above) does not exist yet during this window. This polite
          live region covers the gap per wiki §9 standing rule 15. Emptying it when
          the window ends stops the message being re-announced. */}
      <span className="sr-only" aria-live="polite">
        {showPendingIndicator
          ? 'Message sent, waiting for a response'
          : showAwaitingAnswer
            ? 'Generating response'
            : ''}
      </span>

      {/* Floating action row (Copy / Edit / Read Aloud) */}
      <NewUIMessageActionsLayer />

      {/* §4/§5: Markdown rendering + collapse for user messages */}
      <NewUIUserMessageMarkdownLayer />
      <NewUITranscriptAttachmentsLayer />

      {/* Sent pasted-text blocks are not dataSources, so the layer above never
          sees them. This one renders them as shared/AttachmentCard chips in the
          same rail, replacing the classic inline LargeTextDisplay panel. */}
      <NewUITranscriptPastedTextLayer />

      {/* Routes post-send attachment previews through shared/AttachmentPreview —
          the same component the composer uses — instead of the classic modal,
          which is trapped inside .chatcontainer's mask/stacking context */}
      <NewUITranscriptPreviewLayer />

      {/* Sources disclosure — replaces ChatSourcesBlock's ExpansionComponent
          with a compact, accessible pill + flat source-card panel. */}
      <NewUISourcesLayer />

      {/* "Cut off at the length limit" / "no answer" notice + Continue under the reply */}
      <NewUITruncationNoticeLayer />

      {/* Tool-call status — replaces the classic "Calling: X with: …" box with
          compact, human-readable step rows (live from `status`, saved from
          `data.state.agentLog`) and a single aria-live announcer. */}
      <NewUIToolStepsLayer />

      {/* Fades + collapses a removed "Thinking…" row so the reply glides up instead of jumping */}
      <NewUIStatusExitLayer />

      {/* The one status indicator, rendered into the nodes injected above (the classic
          PromptStatus card's "Thinking…" and the empty-turn "Thinking…"). */}
      {loadingHosts.map((host) =>
        createPortal(
          <ChatStatusIndicator label="Thinking…" source="status" />,
          host,
          host.dataset.nuiHostId,
        ),
      )}
      {awaitingHost &&
        createPortal(<ChatStatusIndicator label="Thinking…" source="awaiting" />, awaitingHost)}

      {/* Artifact panel header overlay — injects a sticky header into #artifactsTab
          with title/version dropdown, download button, expand, and close.
          Also tracks the panel width and writes --nui-artifact-panel-w onto this
          shell div so the composer and jump button constrain to the chat column. */}
      <ArtifactPanelLayer shellRef={shellRef} />

      {/* Resizable vertical divider between the chat and artifact columns.
          Dragging sets --nui-split-left on the shell; conversation-view.css
          rule 16 converts that into grid-template-columns: <px> 1fr.
          Double-click resets to the default 50/50 split. */}
      <ArtifactSplitterLayer shellRef={shellRef} />

      {/* Fallback cards for older artifact generation markup. */}
      <ArtifactInlineCardLayer />

      {/* .docx attachments: auto-open in the doc editor on send + "Open in editor" button. */}
      {isDocsEditorEnabled(featureFlags) && <DocAttachmentLayer />}
    </div>
  );
};

/**
 * `messageIsStreaming` / `loading` in home state are global: while chat A generates, they are
 * true for whatever chat is open. Everything under this shell (Chat, ChatMessage, the composer,
 * the message-actions layer) reads them from context and would hide its action buttons / show a
 * stop button on an idle chat B. Re-provide the context with the flags scoped to the conversation
 * actually generating, so each chat only looks busy when it is.
 */
export const ConversationViewShell: React.FC<ConversationViewShellProps> = (props) => {
  const ctx = useContext(HomeContext);
  const ids = useStreamingConversationIds();
  const rawStreaming = ctx.state.messageIsStreaming;
  const streamingHere = isConversationStreaming(rawStreaming, ids, ctx.state.selectedConversation?.id);
  const value = useMemo(
    () =>
      streamingHere === !!rawStreaming
        ? ctx
        // An artifact streaming in another chat must not show this one a stop button or a "Writing…" card.
        : { ...ctx, state: { ...ctx.state, messageIsStreaming: streamingHere, artifactIsStreaming: false, loading: false } },
    [ctx, streamingHere, rawStreaming],
  );
  return (
    <HomeContext.Provider value={value}>
      <ConversationViewShellInner {...props} />
    </HomeContext.Provider>
  );
};

export default ConversationViewShell;
