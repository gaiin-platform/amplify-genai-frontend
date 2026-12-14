/**
 * NewUIShareModal — send-side share modal for the new UI.
 *
 * Triggered by: ConversationHeader "Share" button, ConversationRow "Share" menu item.
 *
 * UX:
 *   1. Recipient email chips with Amplify-user autocomplete — see
 *      `shared/EmailChipsInput`. Enter/comma/Tab confirms an address into a pill
 *      (or accepts the highlighted suggestion); Backspace removes the last chip;
 *      × removes a specific chip.
 *   2. Optional personal message, max 500 chars with char counter.
 *   3. "Share →" calls shareItems() from shareService.
 *   4. Success: replaces form body with centered ✓ + "Conversation shared", auto-closes 1.5 s.
 *   5. Error: inline error banner below the form (modal stays open).
 *
 * Dimensions: maxWidth 600 px, height min(480 px, 90dvh) — narrower than creation modals.
 * Chrome: position:fixed overlay, focus trap, Escape closes, backdrop click closes.
 * Accessibility: role="dialog" aria-modal="true" aria-labelledby="share-modal-heading"
 * Dark mode: all colours use CSS vars from globals.css.
 * Reduced motion: the only animation is the `motion-safe:animate-spin motion-reduce:animate-none` spinner, which is
 *   suppressed via `motion-reduce:animate-none`.
 *
 * Service wiring:
 *   shareItems(sharedBy, sharedWith, message, sharedData) from services/shareService.ts
 *   where sharedData = await createExport([conversation], [], [], "share", false)
 *
 * Location: components/NewUI/chat/NewUIShareModal.tsx
 */

import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { IconX, IconLoader2, IconCheck, IconChevronDown, IconChevronUp } from '@tabler/icons-react';
import HomeContext from '@/components/Home/home.context';
import { shareItems, getSentSharedItems } from '@/services/shareService';
import { createExport } from '@/utils/app/importExport';
import { useSession } from 'next-auth/react';
import { getUserIdentifier } from '@/utils/app/data';
import { isAssistant } from '@/utils/app/assistants';
import { EmailChipsInput } from '@/components/NewUI/shared/EmailChipsInput';
import { SignInRequiredNote } from '@/components/NewUI/shared/SignInRequiredNote';
import {
    looksLikeEmail,
    looksLikeRecipient,
    recipientsForDisplay,
    resolveUsernameForEmail,
} from '@/components/NewUI/shared/emailSuggestions';
import {
    recordShare,
    getSharesForSource,
    resolveShareNote,
    ShareHistoryRecord,
    ShareHistoryItemType,
} from '@/components/NewUI/shared/shareHistory';
import { invalidateSharedItemsCache } from '@/components/NewUI/shared/sharedItemClassifier';
import {
    interpretShareResult,
    noneSignedInMessage,
    partialSignedInMessage,
} from '@/components/NewUI/shared/shareOutcome';

// ── Focus-trap selector ───────────────────────────────────────────────────────
const FOCUSABLE_SEL = [
    'button:not([disabled])',
    'input:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(', ');

// ── Relative date helper (share history display) ──────────────────────────────
function historyRelativeDate(ts: number): string {
    const diffMs = Date.now() - ts;
    const diffDays = Math.floor(diffMs / 86400000);
    if (diffMs < 60000) return 'just now';
    if (diffMs < 3600000) return `${Math.floor(diffMs / 60000)}m ago`;
    if (diffDays === 0) return 'today';
    if (diffDays === 1) return 'yesterday';
    if (diffDays < 7) return `${diffDays} days ago`;
    return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Number of history entries shown before the "Show more" button appears. */
const HISTORY_VISIBLE_DEFAULT = 3;

// ── Props ─────────────────────────────────────────────────────────────────────
interface NewUIShareModalProps {
    /** Share a conversation — provide conversationId. */
    conversationId?: string;
    conversationTitle?: string;
    /**
     * Share an assistant (Prompt) — provide assistantId.
     * assistantId is `prompt.data.assistant.definition.assistantId` (the backend ID).
     * When provided, the modal title changes to "Share this assistant" and the
     * export bundle is built from the Prompt record instead of a Conversation.
     */
    assistantId?: string;
    /** Display name shown in the success message ("Assistant shared"). */
    assistantName?: string;
    /**
     * Share a prompt template — provide promptId (prompt.id).
     * When provided, the modal title changes to "Share this template" and the
     * export bundle is built from the Prompt record.
     */
    promptId?: string;
    /** Display name shown in the header and success message. */
    promptName?: string;
    onClose: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────
export const NewUIShareModal: React.FC<NewUIShareModalProps> = ({
    conversationId,
    conversationTitle,
    assistantId,
    assistantName,
    promptId,
    promptName,
    onClose,
}) => {
    const isAssistantShare = !!assistantId;
    const isPromptShare = !!promptId;
    const {
        state: { conversations, prompts, amplifyUsers, statsService },
    } = useContext(HomeContext);

    const { data: session } = useSession();
    const sharedBy = getUserIdentifier(session?.user) ?? 'Unknown';

    // ── Derived identifiers ────────────────────────────────────────────────
    const sourceId = assistantId ?? promptId ?? conversationId ?? '';
    const sourceName = assistantName ?? promptName ?? conversationTitle ?? '';
    const itemType: ShareHistoryItemType = isAssistantShare
        ? 'assistant'
        : isPromptShare
            ? 'prompt-template'
            : 'conversation';

    // ── Share history (previously shared with) ─────────────────────────────
    const [existingShares, setExistingShares] = useState<ShareHistoryRecord[]>(
        sourceId ? getSharesForSource(sharedBy, sourceId) : []  // seed from localStorage immediately
    );
    const [historyExpanded, setHistoryExpanded] = useState(false);
    const visibleHistory = historyExpanded
        ? existingShares
        : existingShares.slice(0, HISTORY_VISIBLE_DEFAULT);

    // ── Fetch backend sent shares and merge with localStorage ──────────────
    useEffect(() => {
        if (!sourceId || !sharedBy || sharedBy === 'Unknown') return;
        getSentSharedItems()
            .then(({ success, items }) => {
                if (!success) return;
                // Match only by sourceName — the name of the item being shared.
                // Do NOT fall back to contentType alone: that would show ALL
                // previously-shared items of the same type in every share modal.
                const relevant = items.filter(r => r.sourceName === sourceName);
                if (relevant.length === 0) return;
                // Convert to ShareHistoryRecord shape and merge with local records
                const local = sourceId ? getSharesForSource(sharedBy, sourceId) : [];
                const backendRecords: ShareHistoryRecord[] = relevant.map(r => ({
                    id: `backend_${r.sharedAt}`,
                    type: r.contentType as ShareHistoryItemType || itemType,
                    sourceId: sourceId,
                    sourceName: r.sourceName || sourceName,
                    // The server stores usernames (Cognito ids); show addresses.
                    sharedWith: recipientsForDisplay(r.recipients, amplifyUsers),
                    note: r.note,
                    sharedAt: r.sharedAt,
                }));
                // Merge: deduplicate by sharedAt, prefer local (has exact sourceId match)
                const combined = [...local];
                for (const br of backendRecords) {
                    if (!combined.some(lr => Math.abs(lr.sharedAt - br.sharedAt) < 2000)) {
                        combined.push(br);
                    }
                }
                combined.sort((a, b) => b.sharedAt - a.sharedAt);
                setExistingShares(combined);
            })
            .catch(() => { /* best-effort */ });
    }, [sourceId, sharedBy, amplifyUsers]);

    // ── Form state ──────────────────────────────────────────────────────────
    const [recipientInput, setRecipientInput] = useState('');
    const [recipients, setRecipients] = useState<string[]>([]);
    const [inputError, setInputError] = useState('');
    const [message, setMessage] = useState('');
    const [isSharing, setIsSharing] = useState(false);
    const [shareSuccess, setShareSuccess] = useState(false);
    const [shareError, setShareError] = useState('');
    // Addresses a partial share skipped because they've never signed in.
    const [notSignedIn, setNotSignedIn] = useState<string[]>([]);

    const panelRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    // ── Focus panel on open, then move to recipient input ─────────────────
    useEffect(() => {
        panelRef.current?.focus();
        const t = setTimeout(() => inputRef.current?.focus(), 60);
        return () => clearTimeout(t);
    }, []);

    // ── Focus trap + Escape ────────────────────────────────────────────────
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                onClose();
                return;
            }
            if (e.key === 'Tab') {
                const panel = panelRef.current;
                if (!panel) return;
                const all = Array.from(
                    panel.querySelectorAll<HTMLElement>(FOCUSABLE_SEL)
                ).filter((el) => !el.closest('[aria-hidden="true"]'));
                if (all.length === 0) return;
                const first = all[0];
                const last = all[all.length - 1];
                if (e.shiftKey) {
                    if (
                        document.activeElement === first ||
                        document.activeElement === panel
                    ) {
                        e.preventDefault();
                        last.focus();
                    }
                } else {
                    if (document.activeElement === last) {
                        e.preventDefault();
                        first.focus();
                    }
                }
            }
        };
        document.addEventListener('keydown', handleKeyDown, true);
        return () => document.removeEventListener('keydown', handleKeyDown, true);
    }, [onClose]);

    // ── Suggestion pool exclusions ─────────────────────────────────────────
    // Never suggest the person doing the sharing. `getUserIdentifier` may return
    // a username rather than an address, so exclude both forms.
    const selfIdentifiers = useMemo(
        () => [sharedBy, session?.user?.email ?? ''].filter(Boolean) as string[],
        [sharedBy, session?.user?.email],
    );

    // ── Submit ─────────────────────────────────────────────────────────────
    const handleShare = async () => {
        // Confirm any pending typed-but-not-yet-chipped input
        // Emails are case-insensitive; a System ID is not, so only addresses are lowercased.
        const typedInput = recipientInput.trim().replace(/,/g, '');
        const currentInput = looksLikeEmail(typedInput) ? typedInput.toLowerCase() : typedInput;
        let finalRecipients = recipients;

        if (currentInput) {
            if (!looksLikeRecipient(currentInput)) {
                setInputError('Please enter a valid email address or System ID');
                return;
            }
            const isDuplicate = recipients.some(
                (r) => r.toLowerCase() === currentInput.toLowerCase(),
            );
            finalRecipients = isDuplicate ? recipients : [...recipients, currentInput];
            setRecipients(finalRecipients);
            setRecipientInput('');
            setInputError('');
        }

        if (finalRecipients.length === 0) return;

        // Locate the entity to share
        let sharedData;
        if (isAssistantShare) {
            // Find the Prompt whose backend assistantId matches
            const assistantPrompt = prompts.find((p: any) => {
                const def = p.data?.assistant?.definition;
                return isAssistant(p) && def?.assistantId === assistantId;
            });
            if (!assistantPrompt) {
                setShareError('Assistant not found. Please try again.');
                return;
            }
            setIsSharing(true);
            setShareError('');
            try {
                // Deep-copy so we never mutate the original prompt in React state.
                // Strip internal-only fields before export so the recipient gets a
                // clean, independent copy — mirroring ShareAnythingModal's behaviour.
                const assistantToExport = JSON.parse(JSON.stringify(assistantPrompt));
                if (assistantToExport.data) {
                    delete assistantToExport.data.workflowTemplateId;
                    if (assistantToExport.data.emailEvents) {
                        delete assistantToExport.data.emailEvents.tag;
                    }
                }
                sharedData = await createExport([], [], [assistantToExport], 'share', false);
            } catch {
                setIsSharing(false);
                setShareError('An unexpected error occurred. Please try again.');
                return;
            }
        } else if (isPromptShare) {
            const promptToShare = prompts.find((p: any) => p.id === promptId);
            if (!promptToShare) {
                setShareError('Template not found. Please try again.');
                return;
            }
            setIsSharing(true);
            setShareError('');
            try {
                // Same strip for prompt templates — they can also carry these fields.
                const promptToExport = JSON.parse(JSON.stringify(promptToShare));
                if (promptToExport.data) {
                    delete promptToExport.data.workflowTemplateId;
                    if (promptToExport.data.emailEvents) {
                        delete promptToExport.data.emailEvents.tag;
                    }
                }
                sharedData = await createExport([], [], [promptToExport], 'share', false);
            } catch {
                setIsSharing(false);
                setShareError('An unexpected error occurred. Please try again.');
                return;
            }
        } else {
            const conversation = conversationId
                ? conversations.find((c) => c.id === conversationId)
                : undefined;
            if (!conversation) {
                setShareError('Conversation not found. Please try again.');
                return;
            }
            setIsSharing(true);
            setShareError('');
            try {
                sharedData = await createExport([conversation], [], [], 'share', false);
            } catch {
                setIsSharing(false);
                setShareError('An unexpected error occurred. Please try again.');
                return;
            }
        }

        try {

            // Convert display emails back to usernames via the amplifyUsers map
            const sharedWith = finalRecipients.map((email) =>
                resolveUsernameForEmail(email, amplifyUsers),
            );

            const result = await shareItems(
                sharedBy,
                sharedWith,
                resolveShareNote(message, itemType, sourceName),
                sharedData,
            );

            const outcome = interpretShareResult(result, finalRecipients, sharedWith);

            if (outcome.status === 'none') {
                // Nobody on the list has ever signed in — nothing was shared.
                setIsSharing(false);
                setShareError(noneSignedInMessage(outcome.notSignedIn));
                return;
            }

            if (result.success) {
                // Record the share in the local history so "Previously shared with"
                // is populated the next time this item is opened for sharing.
                // Only people it actually reached.
                recordShare(sharedBy, {
                    type: itemType,
                    sourceId,
                    sourceName,
                    sharedWith: outcome.reached,
                    note: message,
                });
                // Invalidate the classifier cache so the Shared-with-Me sections
                // in all three views re-classify on the next open.
                invalidateSharedItemsCache();

                statsService.trackEvent('Item Shared', {
                    'Item Type': itemType,
                    'Recipient Count': outcome.reached.length,
                    'Has Note': message.trim().length > 0,
                });

                setIsSharing(false);
                setShareSuccess(true);
                if (outcome.status === 'partial') {
                    // Stay open: the user must see who was skipped.
                    setNotSignedIn(outcome.notSignedIn);
                } else {
                    setTimeout(() => onClose(), 1500);
                }
            } else {
                setIsSharing(false);
                setShareError('Sharing failed. Please try again.');
            }
        } catch {
            setIsSharing(false);
            setShareError('An unexpected error occurred. Please try again.');
        }
    };

    // ── Derived state ──────────────────────────────────────────────────────
    // "Share →" is enabled when there's at least one confirmed chip OR the
    // input contains a valid email that would be confirmed on click.
    const canShare =
        recipients.length > 0 || looksLikeRecipient(recipientInput);
    const msgLen = message.length;

    // ── Styles (inline; no Tailwind class needed for new-UI layout) ────────
    const s: Record<string, React.CSSProperties> = {
        overlay: {
            position: 'fixed',
            inset: 0,
            margin: 0,
            background: 'rgba(0,0,0,0.5)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '0 16px',
            fontFamily: 'Inter, ui-sans-serif, sans-serif',
        },
        panel: {
            width: '100%',
            maxWidth: 600,
            height: 'min(480px, 90dvh)',
            background: 'var(--bg-raised)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 14,
            boxShadow:
                '0 24px 80px rgba(0,0,0,0.28), 0 4px 16px rgba(0,0,0,0.12)',
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            overflow: 'hidden',
            outline: 'none',
        },
        headerRow: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '20px 24px 16px 24px',
            flexShrink: 0,
        },
        heading: {
            fontSize: 18,
            fontWeight: 700,
            margin: 0,
            color: 'var(--text-primary)',
            lineHeight: '1.2',
        },
        closeBtn: {
            flexShrink: 0,
            width: 32,
            height: 32,
            borderRadius: 8,
            border: 'none',
            background: 'transparent',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-secondary)',
            transition: 'background 120ms ease, color 120ms ease',
            fontFamily: 'inherit',
        },
        scrollBody: {
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '4px 24px 24px',
        },
        footer: {
            flexShrink: 0,
            padding: '12px 24px 20px',
            display: 'flex',
            gap: 8,
            justifyContent: 'flex-end',
            borderTop: '1px solid var(--border-subtle)',
        },
        label: {
            display: 'block',
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--text-secondary)',
            marginBottom: 6,
            letterSpacing: '0.05em',
            textTransform: 'uppercase' as const,
        },
    };

    // ── Render ─────────────────────────────────────────────────────────────
    return (
        <div style={s.overlay} onClick={onClose} aria-label="Dialog backdrop">
            {/* Panel — stops backdrop click */}
            <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="share-modal-heading"
                tabIndex={-1}
                onClick={(e) => e.stopPropagation()}
                style={s.panel}
            >
                {/* ── Header row (wiki §9 rule 19) ─────────────────────── */}
                <div style={s.headerRow}>
                    <h2 id="share-modal-heading" style={s.heading}>
                        {isPromptShare ? `Share "${promptName || 'Template'}"` : isAssistantShare ? 'Share this assistant' : 'Share this conversation'}
                    </h2>
                    <button
                        aria-label="Close"
                        onClick={onClose}
                        style={s.closeBtn}
                        onMouseEnter={(e) => {
                            e.currentTarget.style.background = 'var(--bg-hover)';
                            e.currentTarget.style.color = 'var(--text-primary)';
                        }}
                        onMouseLeave={(e) => {
                            e.currentTarget.style.background = 'transparent';
                            e.currentTarget.style.color = 'var(--text-secondary)';
                        }}
                    >
                        <IconX size={20} stroke={2} />
                    </button>
                </div>

                {/* ── Scrollable body ────────────────────────────────────── */}
                <div style={s.scrollBody}>
                    {shareSuccess ? (
                        /* ── Success state ─────────────────────────── */
                        <div
                            style={{
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                justifyContent: 'center',
                                height: '100%',
                                gap: 14,
                                paddingTop: 8,
                            }}
                        >
                            <div
                                style={{
                                    width: 56,
                                    height: 56,
                                    borderRadius: '50%',
                                    background: 'var(--accent)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                }}
                            >
                                <IconCheck
                                    size={28}
                                    style={{ color: 'var(--accent-fg)' }}
                                />
                            </div>
                            <p
                                style={{
                                    fontSize: 16,
                                    fontWeight: 600,
                                    color: 'var(--text-primary)',
                                    margin: 0,
                                }}
                            >
                                {isPromptShare ? 'Template shared' : isAssistantShare ? 'Assistant shared' : 'Conversation shared'}
                            </p>
                            {notSignedIn.length > 0 && (
                                <>
                                    <p
                                        role="alert"
                                        style={{
                                            margin: 0,
                                            maxWidth: 420,
                                            padding: '10px 14px',
                                            borderRadius: 8,
                                            background: 'var(--warning-bg)',
                                            border: '1px solid var(--warning-border)',
                                            color: 'var(--warning-fg)',
                                            fontSize: 13,
                                            lineHeight: 1.45,
                                            textAlign: 'center',
                                        }}
                                    >
                                        {partialSignedInMessage(notSignedIn)} Once they sign in, you can share with them again.
                                    </p>
                                    <button
                                        onClick={onClose}
                                        style={{
                                            height: 36,
                                            padding: '0 20px',
                                            borderRadius: 8,
                                            border: 'none',
                                            background: 'var(--accent)',
                                            color: 'var(--accent-fg)',
                                            fontSize: 13,
                                            fontWeight: 500,
                                            cursor: 'pointer',
                                            fontFamily: 'inherit',
                                        }}
                                    >
                                        Done
                                    </button>
                                </>
                            )}
                        </div>
                    ) : (
                        /* ── Form ──────────────────────────────────────── */
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>

                            {/* ── Previously shared with (history) ────────── */}
                            {existingShares.length > 0 && (
                                <div
                                    style={{
                                        borderRadius: 8,
                                        border: '1px solid var(--border-subtle)',
                                        background: 'var(--bg-app)',
                                        overflow: 'hidden',
                                    }}
                                >
                                    {/* Section label */}
                                    <div
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            padding: '8px 12px',
                                            borderBottom: '1px solid var(--border-subtle)',
                                        }}
                                    >
                                        <span
                                            style={{
                                                fontSize: 11,
                                                fontWeight: 600,
                                                textTransform: 'uppercase' as const,
                                                letterSpacing: '0.05em',
                                                color: 'var(--text-muted)',
                                            }}
                                        >
                                            Previously shared with
                                        </span>
                                        <span
                                            style={{
                                                fontSize: 11,
                                                color: 'var(--text-muted)',
                                                backgroundColor: 'var(--bg-raised)',
                                                borderRadius: 10,
                                                padding: '1px 7px',
                                            }}
                                        >
                                            {existingShares.length}
                                        </span>
                                    </div>

                                    {/* History rows */}
                                    {visibleHistory.map((rec) => (
                                        <div
                                            key={rec.id}
                                            style={{
                                                display: 'flex',
                                                alignItems: 'flex-start',
                                                justifyContent: 'space-between',
                                                gap: 8,
                                                padding: '8px 12px',
                                                borderBottom: '1px solid var(--border-subtle)',
                                            }}
                                        >
                                            <span
                                                style={{
                                                    fontSize: 12,
                                                    color: 'var(--text-secondary)',
                                                    flex: 1,
                                                    minWidth: 0,
                                                    wordBreak: 'break-all' as const,
                                                }}
                                            >
                                                {rec.sharedWith.join(', ')}
                                            </span>
                                            <span
                                                style={{
                                                    fontSize: 12,
                                                    color: 'var(--text-muted)',
                                                    flexShrink: 0,
                                                    whiteSpace: 'nowrap' as const,
                                                }}
                                            >
                                                {historyRelativeDate(rec.sharedAt)}
                                            </span>
                                        </div>
                                    ))}

                                    {/* Expand / collapse when > HISTORY_VISIBLE_DEFAULT entries */}
                                    {existingShares.length > HISTORY_VISIBLE_DEFAULT && (
                                        <button
                                            onClick={() => setHistoryExpanded((v) => !v)}
                                            aria-label={
                                                historyExpanded
                                                    ? 'Show fewer share history entries'
                                                    : `Show all ${existingShares.length} share history entries`
                                            }
                                            style={{
                                                width: '100%',
                                                padding: '7px 12px',
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: 4,
                                                fontSize: 12,
                                                fontWeight: 500,
                                                color: 'var(--accent)',
                                                background: 'transparent',
                                                border: 'none',
                                                cursor: 'pointer',
                                                fontFamily: 'inherit',
                                            }}
                                        >
                                            {historyExpanded ? (
                                                <>
                                                    <IconChevronUp size={12} />
                                                    Show less
                                                </>
                                            ) : (
                                                <>
                                                    <IconChevronDown size={12} />
                                                    Show {existingShares.length - HISTORY_VISIBLE_DEFAULT} more
                                                </>
                                            )}
                                        </button>
                                    )}
                                </div>
                            )}

                            {/* Share with */}
                            <div>
                                <label style={s.label}>Share with</label>

                                {/* Chips + autocomplete (shared/EmailChipsInput) */}
                                <EmailChipsInput
                                    selected={recipients}
                                    onChange={setRecipients}
                                    placeholder="Search, or type an email or System ID…"
                                    placeholderWithSelection="Add another address…"
                                    fontSize={14}
                                    inputValue={recipientInput}
                                    onInputChange={(v) => {
                                        setRecipientInput(v);
                                        if (inputError) setInputError('');
                                    }}
                                    onError={setInputError}
                                    invalid={!!inputError}
                                    excludeEmails={selfIdentifiers}
                                    inputRef={inputRef}
                                    inputId="share-recipient-input"
                                    ariaLabel="Share with — email addresses or System IDs"
                                    allowSystemIds
                                    disabled={isSharing}
                                />

                                {/* Hint / error */}
                                {inputError ? (
                                    <p
                                        style={{
                                            margin: '5px 0 0',
                                            fontSize: 12,
                                            color: '#e05252',
                                        }}
                                    >
                                        {inputError}
                                    </p>
                                ) : (
                                    <p
                                        style={{
                                            margin: '5px 0 0',
                                            fontSize: 12,
                                            color: 'var(--text-muted)',
                                        }}
                                    >
                                        Pick a suggestion, or press Enter, comma, or Tab to
                                        add an address. Type @ to pick one of your System IDs.
                                    </p>
                                )}
                                <SignInRequiredNote action="share" />
                            </div>

                            {/* Personal message */}
                            <div>
                                <label style={s.label}>
                                    Personal message{' '}
                                    <span
                                        style={{
                                            fontWeight: 400,
                                            textTransform: 'none',
                                            letterSpacing: 0,
                                        }}
                                    >
                                        (optional)
                                    </span>
                                </label>
                                <textarea
                                    value={message}
                                    onChange={(e) =>
                                        setMessage(e.target.value.slice(0, 500))
                                    }
                                    placeholder="Add a note about what you're sharing…"
                                    rows={3}
                                    style={{
                                        width: '100%',
                                        padding: '10px 12px',
                                        borderRadius: 8,
                                        border: '1px solid var(--border-subtle)',
                                        background: 'var(--bg-app)',
                                        color: 'var(--text-primary)',
                                        fontSize: 14,
                                        fontFamily: 'inherit',
                                        lineHeight: 1.5,
                                        resize: 'none',
                                        outline: 'none',
                                        boxSizing: 'border-box',
                                        transition: 'border-color 120ms ease',
                                    }}
                                    onFocus={(e) => {
                                        e.currentTarget.style.borderColor =
                                            'var(--border-composer-active)';
                                    }}
                                    onBlur={(e) => {
                                        e.currentTarget.style.borderColor =
                                            'var(--border-subtle)';
                                    }}
                                />
                                <p
                                    style={{
                                        margin: '4px 0 0',
                                        fontSize: 12,
                                        color: 'var(--text-muted)',
                                        textAlign: 'right',
                                    }}
                                >
                                    {msgLen}/500
                                </p>
                            </div>

                            {/* Inline error banner */}
                            {shareError && (
                                <p
                                    style={{
                                        margin: 0,
                                        padding: '10px 14px',
                                        borderRadius: 8,
                                        background: 'rgba(224, 82, 82, 0.1)',
                                        color: '#e05252',
                                        fontSize: 13,
                                        border: '1px solid rgba(224, 82, 82, 0.25)',
                                    }}
                                >
                                    {shareError}
                                </p>
                            )}
                        </div>
                    )}
                </div>

                {/* ── Footer — hidden in success state ──────────────────── */}
                {!shareSuccess && (
                    <div style={s.footer}>
                        {/* Cancel */}
                        <button
                            onClick={onClose}
                            disabled={isSharing}
                            style={{
                                height: 36,
                                padding: '0 16px',
                                borderRadius: 8,
                                border: '1px solid var(--border-subtle)',
                                background: 'transparent',
                                color: 'var(--text-secondary)',
                                fontSize: 13,
                                fontWeight: 500,
                                cursor: isSharing ? 'default' : 'pointer',
                                fontFamily: 'inherit',
                                opacity: isSharing ? 0.5 : 1,
                                transition: 'background 120ms ease',
                            }}
                            onMouseEnter={(e) => {
                                if (!isSharing)
                                    e.currentTarget.style.background = 'var(--bg-hover)';
                            }}
                            onMouseLeave={(e) => {
                                e.currentTarget.style.background = 'transparent';
                            }}
                        >
                            Cancel
                        </button>

                        {/* Share → */}
                        <button
                            onClick={canShare && !isSharing ? handleShare : undefined}
                            disabled={!canShare || isSharing}
                            aria-label={isPromptShare ? 'Share template' : isAssistantShare ? 'Share assistant' : 'Share conversation'}
                            style={{
                                height: 36,
                                padding: '0 20px',
                                borderRadius: 8,
                                border: 'none',
                                background:
                                    !canShare || isSharing
                                        ? 'var(--bg-active)'
                                        : 'var(--accent)',
                                color:
                                    !canShare || isSharing
                                        ? 'var(--text-muted)'
                                        : 'var(--accent-fg)',
                                fontSize: 13,
                                fontWeight: 500,
                                cursor: !canShare || isSharing ? 'default' : 'pointer',
                                fontFamily: 'inherit',
                                transition: 'background 120ms ease, color 120ms ease',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 6,
                                minWidth: 90,
                                justifyContent: 'center',
                            }}
                        >
                            {isSharing ? (
                                <>
                                    {/* motion-safe:animate-spin motion-reduce:animate-none: Tailwind class; motion-reduce:animate-none suppresses it */}
                                    <IconLoader2
                                        size={14}
                                        className="motion-safe:animate-spin motion-reduce:animate-none"
                                        style={{ flexShrink: 0 }}
                                    />
                                    Sharing…
                                </>
                            ) : (
                                'Share →'
                            )}
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
};

export default NewUIShareModal;
